import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime
from typing import Annotated, Any

import httpx
from fastapi import FastAPI, HTTPException, Query, status
from sqlalchemy import and_, case, func, select

from .config import settings
from .db import (
    Session,
    Taxi,
    create_tables,
    database_is_up,
    engine,
    seed_taxis,
    upsert_positions,
)
from .dispatch import dispatch, release_taxi
from .osrm import RoutingError, route_preview_geojson
from .schemas import (
    City,
    DispatchRequest,
    DispatchResponse,
    ReleaseRequest,
    ReleaseResponse,
    RoutePreviewRequest,
    TaxiOut,
)
from .simulation import FleetSimulation

logger = logging.getLogger(__name__)


async def _simulation_loop(
    sim: FleetSimulation, osrm_client: httpx.AsyncClient
) -> None:
    loop = asyncio.get_running_loop()
    last_tick = loop.time()
    next_tick = last_tick + 1.0
    while True:
        await asyncio.sleep(max(0.0, next_tick - loop.time()))
        now = loop.time()
        elapsed = now - last_tick
        last_tick = now
        try:
            await upsert_positions(sim.advance(elapsed))
            for taxi_id in sim.take_completed():
                try:
                    await release_taxi(taxi_id)
                except Exception:
                    logger.exception("Failed to release taxi %s after trip", taxi_id)
                try:
                    await sim.resume_idle_route(taxi_id, osrm_client)
                except Exception:
                    logger.exception("Failed to route idle taxi %s after trip", taxi_id)
        except Exception:
            logger.exception("Position upsert failed; keeping in-memory simulation")
        next_tick += 1.0
        if next_tick < loop.time():
            next_tick = loop.time() + 1.0


async def _create_simulation(client: httpx.AsyncClient) -> FleetSimulation:
    while True:
        try:
            return await FleetSimulation.create(client)
        except RoutingError:
            logger.warning("OSRM not ready for fleet routes; retrying in 2s")
            await asyncio.sleep(2.0)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    await create_tables()
    client = httpx.AsyncClient(
        base_url=settings.osrm_url,
        timeout=httpx.Timeout(5.0, connect=2.0),
    )
    app.state.osrm = client
    sim = await _create_simulation(client)
    app.state.sim = sim
    now = datetime.now(UTC)
    await seed_taxis(
        [
            {
                "id": taxi.id,
                "city": taxi.city.value,
                "lat": taxi.lat,
                "lon": taxi.lon,
                "status": "free",
                "reserved_ride_id": None,
                "reserved_until": None,
                "updated_at": now,
            }
            for taxi in sim.taxis
        ]
    )
    simulation_task = asyncio.create_task(_simulation_loop(sim, client))
    try:
        yield
    finally:
        simulation_task.cancel()
        with suppress(asyncio.CancelledError):
            await simulation_task
        await client.aclose()
        await engine.dispose()


app = FastAPI(title="Fleet prototype", lifespan=lifespan)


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


@app.get("/taxis", response_model=list[TaxiOut])
async def list_taxis(city: Annotated[City, Query()]) -> list[TaxiOut]:
    effective_status = case(
        (
            and_(Taxi.status == "reserved", Taxi.reserved_until > func.now()),
            "reserved",
        ),
        else_="free",
    )
    async with Session() as session:
        result = await session.execute(
            select(
                Taxi.id,
                Taxi.city,
                Taxi.lat,
                Taxi.lon,
                effective_status.label("status"),
            )
            .where(Taxi.city == city.value)
            .order_by(Taxi.id)
        )
        rows = result.all()
    return [
        TaxiOut(id=row.id, city=row.city, lat=row.lat, lon=row.lon, status=row.status)
        for row in rows
    ]


@app.get("/osrm/health")
async def osrm_health() -> dict[str, str]:
    try:
        response = await app.state.osrm.get("/nearest/v1/driving/21.43,42.0")
        response.raise_for_status()
        payload = response.json()
        if payload.get("code") != "Ok":
            raise RuntimeError("OSRM returned a non-OK response")
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="routing service unavailable",
        ) from exc
    return {"status": "ok"}


@app.post("/route-preview")
async def route_preview(payload: RoutePreviewRequest) -> dict[str, Any]:
    try:
        return await route_preview_geojson(
            app.state.osrm,
            (payload.pickup_lat, payload.pickup_lon),
            (payload.dropoff_lat, payload.dropoff_lon),
        )
    except RoutingError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Routing service unavailable",
        ) from exc


@app.post("/dispatch", response_model=DispatchResponse)
async def dispatch_ride(payload: DispatchRequest) -> DispatchResponse:
    try:
        response = await dispatch(payload, app.state.osrm)
        if response.status == "ASSIGNED" and response.taxi_id and response.route:
            properties = response.route.get("properties")
            pickup_geometry = (
                properties.get("pickup_geometry")
                if isinstance(properties, dict)
                else None
            )
            trip_geometry = (
                properties.get("trip_geometry")
                if isinstance(properties, dict)
                else None
            )
            pickup_coordinates = (
                pickup_geometry.get("coordinates")
                if isinstance(pickup_geometry, dict)
                else None
            )
            trip_coordinates = (
                trip_geometry.get("coordinates")
                if isinstance(trip_geometry, dict)
                else None
            )
            if not (
                isinstance(pickup_coordinates, list)
                and len(pickup_coordinates) >= 2
                and isinstance(trip_coordinates, list)
                and len(trip_coordinates) >= 2
            ):
                geometry = response.route.get("geometry")
                coordinates = (
                    geometry.get("coordinates")
                    if isinstance(geometry, dict)
                    else None
                )
                if isinstance(coordinates, list) and len(coordinates) >= 2:
                    pickup_coordinates = coordinates
                    trip_coordinates = [coordinates[-1], coordinates[-1]]
            if (
                isinstance(pickup_coordinates, list)
                and isinstance(trip_coordinates, list)
            ):
                app.state.sim.assign_ride(
                    response.taxi_id, pickup_coordinates, trip_coordinates
                )
        return response
    except RoutingError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Routing service unavailable",
        ) from exc


@app.post("/taxis/{taxi_id}/release", response_model=ReleaseResponse)
async def release(
    taxi_id: str, payload: ReleaseRequest | None = None
) -> ReleaseResponse:
    released, effective_status = await release_taxi(
        taxi_id, payload.ride_id if payload else None
    )
    if effective_status == "not_found":
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Taxi not found"
        )
    if effective_status == "free":
        app.state.sim.clear_assigned_ride(taxi_id)
    return ReleaseResponse(
        taxi_id=taxi_id,
        released=released,
        status="free" if effective_status == "free" else "reserved",
    )
