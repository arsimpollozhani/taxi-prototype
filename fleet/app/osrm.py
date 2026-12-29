from typing import Any

import httpx


class RoutingError(RuntimeError):
    pass


def _coordinate_path(points: list[tuple[float, float]]) -> str:
    # Fleet stores lat/lon; OSRM expects lon,lat.
    return ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in points)


async def table_durations(
    client: httpx.AsyncClient,
    pickup: tuple[float, float],
    taxis: list[tuple[float, float]],
) -> list[float | None]:
    """Return pickup -> taxi durations in seconds from a single /table call."""
    path = _coordinate_path([pickup, *taxis])
    try:
        response = await client.get(
            f"/table/v1/driving/{path}",
            params={"sources": "0", "annotations": "duration"},
        )
        response.raise_for_status()
        payload = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise RoutingError("OSRM /table request failed") from exc

    if payload.get("code") != "Ok":
        raise RoutingError(f"OSRM /table returned {payload.get('code')}")
    durations = payload.get("durations")
    if not isinstance(durations, list) or not durations or not isinstance(durations[0], list):
        raise RoutingError("OSRM /table response has no durations")
    row = durations[0][1:]
    if len(row) != len(taxis):
        raise RoutingError("OSRM /table returned an unexpected duration matrix")
    return [None if value is None else float(value) for value in row]


async def route_geojson(
    client: httpx.AsyncClient,
    taxi_id: str,
    taxi_position: tuple[float, float],
    pickup: tuple[float, float],
    dropoff: tuple[float, float],
) -> tuple[dict[str, Any], float, float]:
    """Return a GeoJSON Feature plus pickup ETA and trip duration in seconds."""
    path = _coordinate_path([taxi_position, pickup, dropoff])
    try:
        response = await client.get(
            f"/route/v1/driving/{path}",
            params={
                "overview": "full",
                "geometries": "geojson",
                "steps": "false",
                "alternatives": "false",
            },
        )
        response.raise_for_status()
        payload = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise RoutingError("OSRM /route request failed") from exc

    routes = payload.get("routes")
    if payload.get("code") != "Ok" or not isinstance(routes, list) or not routes:
        raise RoutingError(f"OSRM /route returned {payload.get('code')}")
    route = routes[0]
    geometry = route.get("geometry")
    if not isinstance(geometry, dict) or geometry.get("type") != "LineString":
        raise RoutingError("OSRM /route returned no LineString geometry")
    legs = route.get("legs")
    if not isinstance(legs, list) or len(legs) != 2:
        raise RoutingError("OSRM /route returned an unexpected number of legs")

    feature = {
        "type": "Feature",
        "geometry": geometry,
        "properties": {
            "taxi_id": taxi_id,
            "distance_meters": route.get("distance"),
            "duration_seconds": route.get("duration"),
        },
    }
    return feature, float(legs[0]["duration"]), float(legs[1]["duration"])
