from typing import Any

import httpx


class RoutingError(RuntimeError):
    pass


def _coordinate_path(points: list[tuple[float, float]]) -> str:
    # Fleet stores lat/lon; OSRM expects lon,lat.
    return ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in points)


async def snap_point(
    client: httpx.AsyncClient, lat: float, lon: float
) -> tuple[float, float]:
    """Snap a lat/lon point to the nearest road. Returns (lat, lon)."""
    try:
        response = await client.get(
            f"/nearest/v1/driving/{lon:.6f},{lat:.6f}",
            params={"number": "1"},
        )
        response.raise_for_status()
        payload = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise RoutingError("OSRM /nearest request failed") from exc

    waypoints = payload.get("waypoints")
    if (
        payload.get("code") != "Ok"
        or not isinstance(waypoints, list)
        or not waypoints
    ):
        raise RoutingError(f"OSRM /nearest returned {payload.get('code')}")
    location = waypoints[0].get("location")
    if (
        not isinstance(location, list)
        or len(location) < 2
        or not all(isinstance(value, (int, float)) for value in location[:2])
    ):
        raise RoutingError("OSRM /nearest returned no location")
    return float(location[1]), float(location[0])


async def route_coordinates(
    client: httpx.AsyncClient,
    points: list[tuple[float, float]],
) -> list[tuple[float, float]]:
    """Fetch a full route through lat/lon points.

    Returns the OSRM GeoJSON LineString coordinates as [lon, lat] tuples.
    """
    path = _coordinate_path(points)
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
    geometry = routes[0].get("geometry")
    if not isinstance(geometry, dict) or geometry.get("type") != "LineString":
        raise RoutingError("OSRM /route returned no LineString geometry")
    coordinates = geometry.get("coordinates")
    if not isinstance(coordinates, list) or len(coordinates) < 2:
        raise RoutingError("OSRM /route returned an empty LineString")
    result: list[tuple[float, float]] = []
    for coordinate in coordinates:
        if (
            not isinstance(coordinate, list)
            or len(coordinate) < 2
            or not all(isinstance(value, (int, float)) for value in coordinate[:2])
        ):
            raise RoutingError("OSRM /route returned invalid coordinates")
        result.append((float(coordinate[0]), float(coordinate[1])))
    return result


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


async def _route_leg(
    client: httpx.AsyncClient,
    points: list[tuple[float, float]],
) -> tuple[dict[str, Any], float, float]:
    """Fetch one road leg and return (LineString geometry, distance, duration)."""
    path = _coordinate_path(points)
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
    coordinates = geometry.get("coordinates")
    if not isinstance(coordinates, list) or len(coordinates) < 2:
        raise RoutingError("OSRM /route returned an empty LineString")
    return (
        geometry,
        float(route.get("distance", 0.0)),
        float(route.get("duration", 0.0)),
    )


async def route_preview_geojson(
    client: httpx.AsyncClient,
    pickup: tuple[float, float],
    dropoff: tuple[float, float],
) -> dict[str, Any]:
    """Return a GeoJSON Feature for the direct pickup -> dropoff route."""
    snapped_pickup = await snap_point(client, pickup[0], pickup[1])
    snapped_dropoff = await snap_point(client, dropoff[0], dropoff[1])
    geometry, distance, duration = await _route_leg(
        client, [snapped_pickup, snapped_dropoff]
    )
    return {
        "type": "Feature",
        "geometry": geometry,
        "properties": {
            "distance_meters": distance,
            "duration_seconds": duration,
        },
    }


async def route_geojson(
    client: httpx.AsyncClient,
    taxi_id: str,
    taxi_position: tuple[float, float],
    pickup: tuple[float, float],
    dropoff: tuple[float, float],
) -> tuple[dict[str, Any], float, float]:
    """Return a GeoJSON Feature plus pickup ETA and trip duration in seconds.

    The feature keeps the full LineString in ``geometry`` and exposes separate
    pickup (taxi -> pickup) and trip (pickup -> dropoff) LineStrings in
    ``properties`` so the UI can colour each leg independently.
    """
    pickup_geometry, pickup_distance, pickup_duration = await _route_leg(
        client, [taxi_position, pickup]
    )
    trip_geometry, trip_distance, trip_duration = await _route_leg(
        client, [pickup, dropoff]
    )
    pickup_coordinates = pickup_geometry["coordinates"]
    trip_coordinates = trip_geometry["coordinates"]

    feature = {
        "type": "Feature",
        "geometry": {
            "type": "LineString",
            "coordinates": [*pickup_coordinates, *trip_coordinates[1:]],
        },
        "properties": {
            "taxi_id": taxi_id,
            "distance_meters": pickup_distance + trip_distance,
            "duration_seconds": pickup_duration + trip_duration,
            "pickup_geometry": pickup_geometry,
            "trip_geometry": trip_geometry,
        },
    }
    return feature, pickup_duration, trip_duration
