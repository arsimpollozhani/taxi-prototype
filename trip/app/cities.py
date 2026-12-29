from .schemas import City

# (min_lat, max_lat, min_lon, max_lon) around each city for this local prototype.
CITY_BOUNDS: dict[City, tuple[float, float, float, float]] = {
    City.SKOPJE: (41.90, 42.10, 21.30, 21.60),
    City.OHRID: (40.98, 41.25, 20.65, 20.95),
}


class CityValidationError(ValueError):
    pass


def city_for_point(lat: float, lon: float) -> City | None:
    for city, (min_lat, max_lat, min_lon, max_lon) in CITY_BOUNDS.items():
        if min_lat <= lat <= max_lat and min_lon <= lon <= max_lon:
            return city
    return None


def validate_ride_city(
    claimed_city: City,
    pickup_lat: float,
    pickup_lon: float,
    dropoff_lat: float,
    dropoff_lon: float,
) -> None:
    pickup_city = city_for_point(pickup_lat, pickup_lon)
    dropoff_city = city_for_point(dropoff_lat, dropoff_lon)

    if pickup_city is None or dropoff_city is None:
        raise CityValidationError(
            "Pickup and drop-off must both be inside Skopje or Ohrid"
        )
    if pickup_city != dropoff_city:
        raise CityValidationError(
            f"Inter-city rides are not supported "
            f"({pickup_city.value} to {dropoff_city.value})"
        )
    if pickup_city != claimed_city:
        raise CityValidationError(
            f"Pickup and drop-off are in {pickup_city.value}, "
            f"not {claimed_city.value}"
        )
