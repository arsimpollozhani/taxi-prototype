import asyncio
import logging
import random
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
from sqlalchemy import and_, func, or_, select, update

from .config import settings
from .db import Session, Taxi
from .geo import haversine_m
from .osrm import route_geojson, snap_point, table_durations
from .schemas import DispatchRequest, DispatchResponse, RejectedAttempt

logger = logging.getLogger(__name__)


def _available():
    return or_(
        Taxi.status == "free",
        and_(Taxi.status == "reserved", Taxi.reserved_until <= func.now()),
    )


async def _available_shortlist(
    req: DispatchRequest,
) -> list[tuple[str, float, float]]:
    async with Session() as session:
        result = await session.execute(
            select(Taxi.id, Taxi.lat, Taxi.lon).where(
                Taxi.city == req.city.value,
                _available(),
            )
        )
        rows = result.all()

    rows.sort(
        key=lambda row: haversine_m(
            req.pickup_lat, req.pickup_lon, row.lat, row.lon
        )
    )
    return [(row.id, row.lat, row.lon) for row in rows[: settings.max_shortlist]]


async def _try_reserve(
    taxi_id: str, city: str, ride_id: UUID
) -> tuple[float, float] | None:
    candidate = (
        select(Taxi.id)
        .where(Taxi.id == taxi_id, Taxi.city == city, _available())
        .with_for_update(skip_locked=True)
        .scalar_subquery()
    )
    stmt = (
        update(Taxi)
        .where(Taxi.id == candidate)
        .values(
            status="reserved",
            reserved_ride_id=ride_id,
            reserved_until=datetime.now(UTC)
            + timedelta(seconds=settings.lease_seconds),
        )
        .returning(Taxi.lat, Taxi.lon)
    )
    async with Session() as session:
        result = await session.execute(stmt)
        row = result.one_or_none()
        await session.commit()
    if row is None:
        return None
    return float(row.lat), float(row.lon)


async def release_taxi(
    taxi_id: str, ride_id: UUID | None = None
) -> tuple[bool, str]:
    """Release a reservation. Returns (released, effective_status)."""
    async with Session() as session:
        taxi = await session.get(Taxi, taxi_id)
        if taxi is None:
            return False, "not_found"

        conditions = [Taxi.id == taxi_id, Taxi.status == "reserved"]
        if ride_id is not None:
            conditions.append(Taxi.reserved_ride_id == ride_id)
        result = await session.execute(
            update(Taxi)
            .where(*conditions)
            .values(status="free", reserved_ride_id=None, reserved_until=None)
            .returning(Taxi.id)
        )
        released = result.scalar_one_or_none() is not None
        await session.commit()

        if released:
            return True, "free"

        await session.refresh(taxi)
        now = datetime.now(UTC)
        if (
            taxi.status == "free"
            or taxi.reserved_until is None
            or taxi.reserved_until <= now
        ):
            return False, "free"
        return False, "reserved"


async def _release_quietly(taxi_id: str, ride_id: UUID) -> None:
    try:
        await release_taxi(taxi_id, ride_id)
    except Exception:
        logger.exception("Failed to release taxi %s after dispatch error", taxi_id)


async def _run_dispatch(
    req: DispatchRequest,
    client: httpx.AsyncClient,
    rejected: list[RejectedAttempt],
) -> DispatchResponse:
    deadline = asyncio.get_running_loop().time() + settings.dispatch_deadline_seconds
    pickup = await snap_point(client, req.pickup_lat, req.pickup_lon)
    dropoff = await snap_point(client, req.dropoff_lat, req.dropoff_lon)

    shortlist = await _available_shortlist(req)
    if not shortlist:
        return DispatchResponse(status="NO_DRIVER", rejected_attempts=rejected)

    durations = await table_durations(
        client, pickup, [(lat, lon) for _, lat, lon in shortlist]
    )

    candidates: list[tuple[float, str]] = []
    for (taxi_id, _, _), duration in zip(shortlist, durations, strict=True):
        if duration is None:
            rejected.append(RejectedAttempt(taxi_id=taxi_id, reason="unreachable"))
        else:
            candidates.append((duration, taxi_id))
    candidates.sort(key=lambda item: item[0])

    for _, taxi_id in candidates:
        if asyncio.get_running_loop().time() >= deadline:
            rejected.append(RejectedAttempt(taxi_id=taxi_id, reason="deadline"))
            break

        taxi_position = await _try_reserve(taxi_id, req.city.value, req.ride_id)
        if taxi_position is None:
            rejected.append(RejectedAttempt(taxi_id=taxi_id, reason="unavailable"))
            continue

        # Simulated driver response after the lease has been taken.
        await asyncio.sleep(random.uniform(0.02, 0.06))
        roll = random.random()
        if roll < settings.reject_rate:
            await release_taxi(taxi_id, req.ride_id)
            rejected.append(RejectedAttempt(taxi_id=taxi_id, reason="rejected"))
            continue
        if roll < settings.reject_rate + settings.timeout_rate:
            await asyncio.sleep(0.05)
            await release_taxi(taxi_id, req.ride_id)
            rejected.append(RejectedAttempt(taxi_id=taxi_id, reason="timeout"))
            continue

        try:
            feature, pickup_eta, trip_duration = await route_geojson(
                client, taxi_id, taxi_position, pickup, dropoff
            )
        except BaseException:
            await asyncio.shield(_release_quietly(taxi_id, req.ride_id))
            raise

        return DispatchResponse(
            status="ASSIGNED",
            taxi_id=taxi_id,
            rejected_attempts=rejected,
            pickup_eta_seconds=round(pickup_eta, 1),
            trip_duration_seconds=round(trip_duration, 1),
            route=feature,
        )

    return DispatchResponse(status="NO_DRIVER", rejected_attempts=rejected)


async def dispatch(
    req: DispatchRequest, client: httpx.AsyncClient
) -> DispatchResponse:
    rejected: list[RejectedAttempt] = []
    try:
        async with asyncio.timeout(settings.dispatch_deadline_seconds):
            return await _run_dispatch(req, client, rejected)
    except TimeoutError:
        logger.warning("Dispatch for ride %s hit the internal deadline", req.ride_id)
        return DispatchResponse(status="NO_DRIVER", rejected_attempts=rejected)
