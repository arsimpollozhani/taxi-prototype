from bisect import bisect_right
from dataclasses import dataclass

from .geo import haversine_m
from .schemas import City

# Simple closed loops inside each city; positions are simulated, not routed by OSRM.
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


class Route:
    def __init__(self, points: list[tuple[float, float]]) -> None:
        self.points = points + [points[0]]
        self.cumulative = [0.0]
        for start, end in zip(self.points, self.points[1:], strict=False):
            segment = haversine_m(start[0], start[1], end[0], end[1])
            self.cumulative.append(self.cumulative[-1] + segment)
        self.length = self.cumulative[-1]

    def point_at(self, distance: float) -> tuple[float, float]:
        distance %= self.length
        index = min(bisect_right(self.cumulative, distance) - 1, len(self.points) - 2)
        segment_start = self.cumulative[index]
        segment_length = self.cumulative[index + 1] - segment_start
        ratio = 0.0 if segment_length == 0 else (distance - segment_start) / segment_length
        start = self.points[index]
        end = self.points[index + 1]
        return (
            start[0] + (end[0] - start[0]) * ratio,
            start[1] + (end[1] - start[1]) * ratio,
        )


@dataclass
class TaxiState:
    id: str
    city: City
    route: Route
    progress: float
    speed_mps: float
    lat: float
    lon: float


class FleetSimulation:
    def __init__(self) -> None:
        self.taxis: list[TaxiState] = []
        for city, count in TAXI_COUNTS.items():
            route = Route(CITY_ROUTES[city])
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

    def advance(self, seconds: float) -> list[tuple[str, str, float, float]]:
        states: list[tuple[str, str, float, float]] = []
        for taxi in self.taxis:
            taxi.progress = (taxi.progress + taxi.speed_mps * seconds) % taxi.route.length
            taxi.lat, taxi.lon = taxi.route.point_at(taxi.progress)
            states.append((taxi.id, taxi.city.value, taxi.lat, taxi.lon))
        return states
