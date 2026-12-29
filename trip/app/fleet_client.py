import asyncio
from urllib.parse import quote
from uuid import UUID

import httpx
from pydantic import ValidationError

from .config import Settings
from .schemas import FleetDispatchResult


class FleetUnavailable(RuntimeError):
    pass


async def dispatch_ride(
    client: httpx.AsyncClient, settings: Settings, payload: dict[str, object]
) -> FleetDispatchResult:
    try:
        async with asyncio.timeout(settings.fleet_timeout_seconds):
            response = await client.post("/dispatch", json=payload)
    except (httpx.HTTPError, TimeoutError) as exc:
        raise FleetUnavailable("Fleet request failed") from exc

    if response.status_code != 200:
        raise FleetUnavailable(f"Fleet returned HTTP {response.status_code}")
    try:
        return FleetDispatchResult.model_validate(response.json())
    except (ValueError, ValidationError) as exc:
        raise FleetUnavailable("Fleet returned an invalid response") from exc


async def release_taxi(
    client: httpx.AsyncClient, taxi_id: str, ride_id: UUID
) -> None:
    try:
        async with asyncio.timeout(3.0):
            response = await client.post(
                f"/taxis/{quote(taxi_id, safe='')}/release",
                json={"ride_id": str(ride_id)},
            )
    except (httpx.HTTPError, TimeoutError) as exc:
        raise FleetUnavailable("Fleet release request failed") from exc

    if response.status_code not in (200, 404):
        raise FleetUnavailable(f"Fleet release returned HTTP {response.status_code}")
