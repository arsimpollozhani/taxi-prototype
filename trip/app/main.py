import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime

import httpx
from fastapi import FastAPI, HTTPException, status
from sqlalchemy import select

from .cities import CityValidationError, validate_ride_city
from .config import settings
from .db import (
    Passenger,
    Ride,
    Session,
    create_tables,
    database_is_up,
    engine,
    seed_passengers,
)
from .fleet_client import FleetUnavailable, dispatch_ride, release_taxi
from .schemas import RideCreate, RideOut

logger = logging.getLogger(__name__)

DEMO_PASSENGERS = [
    {"id": "p-skopje-1", "name": "Ana", "city": "Skopje"},
    {"id": "p-ohrid-1", "name": "Boris", "city": "Ohrid"},
]


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    await create_tables()
    await seed_passengers(DEMO_PASSENGERS)
    client = httpx.AsyncClient(
        base_url=settings.fleet_url,
        timeout=httpx.Timeout(
            settings.fleet_timeout_seconds,
            connect=settings.fleet_connect_timeout_seconds,
        ),
    )
    app.state.fleet = client
    try:
        yield
    finally:
        await client.aclose()
        await engine.dispose()


app = FastAPI(title="Trip prototype", lifespan=lifespan)


@app.get("/health")
async def health() -> dict[str, str]:
    try:
        await database_is_up()
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="database unavailable",
        ) from exc
    return {"status": "ok"}


@app.post(
    "/rides", response_model=RideOut, status_code=status.HTTP_201_CREATED
)
async def create_ride(payload: RideCreate) -> RideOut:
    async with Session() as session:
        passenger = await session.get(Passenger, payload.passenger_id)
    if passenger is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Passenger not found"
        )

    try:
        validate_ride_city(
            payload.city,
            payload.pickup_lat,
            payload.pickup_lon,
            payload.dropoff_lat,
            payload.dropoff_lon,
        )
    except CityValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc

    ride_id = uuid.uuid4()
    try:
        result = await dispatch_ride(
            app.state.fleet,
            settings,
            {
                "ride_id": str(ride_id),
                "city": payload.city.value,
                "pickup_lat": payload.pickup_lat,
                "pickup_lon": payload.pickup_lon,
                "dropoff_lat": payload.dropoff_lat,
                "dropoff_lon": payload.dropoff_lon,
            },
        )
    except FleetUnavailable as exc:
        logger.warning("Dispatch failed for ride %s: %s", ride_id, exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Fleet service unavailable",
        ) from exc

    now = datetime.now(UTC)
    assigned = result.status == "ASSIGNED"
    ride = Ride(
        id=ride_id,
        passenger_id=payload.passenger_id,
        city=payload.city.value,
        pickup_lat=payload.pickup_lat,
        pickup_lon=payload.pickup_lon,
        dropoff_lat=payload.dropoff_lat,
        dropoff_lon=payload.dropoff_lon,
        status="assigned" if assigned else "no_driver",
        taxi_id=result.taxi_id if assigned else None,
        pickup_eta_seconds=result.pickup_eta_seconds if assigned else None,
        trip_duration_seconds=result.trip_duration_seconds if assigned else None,
        route=result.route if assigned else None,
        rejected_attempts=[attempt.model_dump() for attempt in result.rejected_attempts],
        created_at=now,
        updated_at=now,
    )
    async with Session() as session:
        session.add(ride)
        await session.commit()
    return RideOut.model_validate(ride)


@app.get("/rides/{ride_id}", response_model=RideOut)
async def get_ride(ride_id: uuid.UUID) -> RideOut:
    async with Session() as session:
        ride = await session.get(Ride, ride_id)
    if ride is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Ride not found"
        )
    return RideOut.model_validate(ride)


@app.get("/passengers/{passenger_id}/rides", response_model=list[RideOut])
async def passenger_rides(passenger_id: str) -> list[RideOut]:
    async with Session() as session:
        passenger = await session.get(Passenger, passenger_id)
        if passenger is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Passenger not found"
            )
        result = await session.execute(
            select(Ride)
            .where(Ride.passenger_id == passenger_id)
            .order_by(Ride.created_at.desc(), Ride.id.desc())
        )
        rides = result.scalars().all()
    return [RideOut.model_validate(ride) for ride in rides]


@app.post("/rides/{ride_id}/cancel", response_model=RideOut)
async def cancel_ride(ride_id: uuid.UUID) -> RideOut:
    async with Session() as session:
        ride = await session.get(Ride, ride_id)
        if ride is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Ride not found"
            )
        taxi_id = ride.taxi_id

    if taxi_id is not None:
        try:
            await release_taxi(app.state.fleet, taxi_id, ride_id)
        except FleetUnavailable as exc:
            logger.warning(
                "Could not release taxi %s for ride %s: %s", taxi_id, ride_id, exc
            )

    async with Session() as session:
        ride = await session.get(Ride, ride_id)
        if ride is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Ride not found"
            )
        if ride.status != "cancelled":
            ride.status = "cancelled"
            ride.updated_at = datetime.now(UTC)
            await session.commit()
    return RideOut.model_validate(ride)
