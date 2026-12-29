from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass

import httpx

from .geo import haversine_m
from .osrm import route_coordinates, snap_point
from .schemas import City

# Closed loops inside each city; these waypoints are snapped and routed by OSRM
# at startup, and vehicles advance only along the returned LineString geometry.
CITY_ROUTES: dict[City, list[tuple[float, float]]] = {
    City.SKOPJE: [
        (42.0045, 21.3920),
        (42.0055, 21.4100),
        (42.0020, 21.4250),
        (42.0000, 21.4380),
        (41.9985, 21.4520),
        (41.9950, 21.4650),
        (41.9900, 21.4550),
        (41.9920, 21.4380),
        (41.9935, 21.4200),
        (41.9970, 21.4050),
        (42.0010, 21.3950),
    ],
    City.OHRID: [
        (41.1170, 20.8020),
        (41.1190, 20.8120),
        (41.1230, 20.8250),
        (41.1250, 20.8350),
        (41.1180, 20.8380),
        (41.1120, 20.8250),
        (41.1130, 20.8120),
    ],
}

TAXI_COUNTS: dict[City, int] = {City.SKOPJE: 15, City.OHRID: 10}
ASSIGNED_SPEED_MPS = 15.0


class Route:
    """A route stored as GeoJSON [lon, lat] LineString coordinates."""

    def __init__(self, coordinates: Sequence[Sequence[float]]) -> None:
        if len(coordinates) < 2:
            raise ValueError("A route requires at least two LineString coordinates")
        self.coordinates: list[tuple[float, float]] = [
            (float(coordinate[0]), float(coordinate[1])) for coordinate in coordinates
        ]
        self.cumulative = [0.0]
        for (lon1, lat1), (lon2, lat2) in zip(
            self.coordinates, self.coordinates[1:], strict=False
        ):
            segment = haversine_m(lat1, lon1, lat2, lon2)
            self.cumulative.append(self.cumulative[-1] + segment)
        self.length = self.cumulative[-1]
        if self.length <= 0:
            raise ValueError("A route must have positive length")

    def point_at(self, distance: float) -> tuple[float, float]:
        """Return (lat, lon) at the given distance along the polyline."""
        distance %= self.length
        index = min(
            bisect_right(self.cumulative, distance) - 1,
            len(self.coordinates) - 2,
        )
        segment_start = self.cumulative[index]
        segment_length = self.cumulative[index + 1] - segment_start
        ratio = (
            0.0 if segment_length == 0 else (distance - segment_start) / segment_length
        )
        start_lon, start_lat = self.coordinates[index]
        end_lon, end_lat = self.coordinates[index + 1]
        return (
            start_lat + (end_lat - start_lat) * ratio,
            start_lon + (end_lon - start_lon) * ratio,
        )

    def nearest_progress(self, lat: float, lon: float) -> float:
        """Return the progress along the route closest to the given point."""
        best_index = 0
        best_distance = float("inf")
        for index, (coord_lon, coord_lat) in enumerate(self.coordinates):
            distance = haversine_m(lat, lon, coord_lat, coord_lon)
            if distance < best_distance:
                best_distance = distance
                best_index = index
        return self.cumulative[best_index]


@dataclass
class TaxiState:
    id: str
    city: City
    route: Route
    progress: float
    speed_mps: float
    lat: float
    lon: float
    assigned_route: Route | None = None
    assigned_progress: float = 0.0


class FleetSimulation:
    def __init__(self, routes: dict[City, Route]) -> None:
        self.completed_assigned: list[str] = []
        self.taxis: list[TaxiState] = []
        for city, count in TAXI_COUNTS.items():
            route = routes[city]
            for index in range(count):
                progress = route.length * index / count
                lat, lon = route.point_at(progress)
                self.taxis.append(
                    TaxiState(
                        id=f"{city.value.lower()}-{index + 1:02d}",
                        city=city,
                        route=route,
                        progress=progress,
                        speed_mps=7.0 + (index % 5) * 0.7,
                        lat=lat,
                        lon=lon,
                    )
                )

    @classmethod
    async def create(cls, client: httpx.AsyncClient) -> "FleetSimulation":
        routes: dict[City, Route] = {}
        for city, waypoints in CITY_ROUTES.items():
            snapped = [
                await snap_point(client, lat, lon) for lat, lon in waypoints
            ]
            coordinates = await route_coordinates(
                client, [*snapped, snapped[0]]
            )
            routes[city] = Route(coordinates)
        return cls(routes)

    def _find_taxi(self, taxi_id: str) -> TaxiState | None:
        return next((taxi for taxi in self.taxis if taxi.id == taxi_id), None)

    def assign_ride(
        self, taxi_id: str, coordinates: Sequence[Sequence[float]]
    ) -> None:
        taxi = self._find_taxi(taxi_id)
        if taxi is None:
            return
        assigned_route = Route(coordinates)
        taxi.assigned_route = assigned_route
        taxi.assigned_progress = 0.0
        taxi.lat, taxi.lon = assigned_route.point_at(0.0)

    def clear_assigned_ride(self, taxi_id: str) -> None:
        taxi = self._find_taxi(taxi_id)
        if taxi is None:
            return
        taxi.assigned_route = None
        taxi.assigned_progress = 0.0
        taxi.progress = taxi.route.nearest_progress(taxi.lat, taxi.lon)

    def take_completed(self) -> list[str]:
        completed = self.completed_assigned
        self.completed_assigned = []
        return completed

    def advance(self, seconds: float) -> list[tuple[str, str, float, float]]:
        states: list[tuple[str, str, float, float]] = []
        for taxi in self.taxis:
            if taxi.assigned_route is not None:
                route = taxi.assigned_route
                taxi.assigned_progress += ASSIGNED_SPEED_MPS * seconds
                if taxi.assigned_progress >= route.length:
                    end_lon, end_lat = route.coordinates[-1]
                    taxi.lat, taxi.lon = end_lat, end_lon
                    taxi.assigned_route = None
                    taxi.assigned_progress = 0.0
                    taxi.progress = taxi.route.nearest_progress(taxi.lat, taxi.lon)
                    self.completed_assigned.append(taxi.id)
                else:
                    taxi.lat, taxi.lon = route.point_at(taxi.assigned_progress)
            else:
                taxi.progress = (
                    taxi.progress + taxi.speed_mps * seconds
                ) % taxi.route.length
                taxi.lat, taxi.lon = taxi.route.point_at(taxi.progress)
            states.append((taxi.id, taxi.city.value, taxi.lat, taxi.lon))
        return states
