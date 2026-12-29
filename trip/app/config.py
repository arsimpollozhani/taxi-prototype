import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str
    fleet_url: str
    fleet_timeout_seconds: float
    fleet_dispatch_deadline_seconds: float
    fleet_connect_timeout_seconds: float


def load_settings() -> Settings:
    settings = Settings(
        database_url=os.getenv(
            "DATABASE_URL",
            "postgresql+asyncpg://trip_app:trip_pass@localhost:5432/trip_db",
        ),
        fleet_url=os.getenv("FLEET_URL", "http://localhost:8000").rstrip("/"),
        fleet_timeout_seconds=float(os.getenv("TRIP_FLEET_TIMEOUT_SECONDS", "12")),
        fleet_dispatch_deadline_seconds=float(
            os.getenv("FLEET_DISPATCH_DEADLINE_SECONDS", "8")
        ),
        fleet_connect_timeout_seconds=float(
            os.getenv("TRIP_FLEET_CONNECT_TIMEOUT_SECONDS", "2")
        ),
    )
    if (
        settings.fleet_timeout_seconds
        <= settings.fleet_dispatch_deadline_seconds
    ):
        raise ValueError(
            "TRIP_FLEET_TIMEOUT_SECONDS must be strictly greater than "
            "FLEET_DISPATCH_DEADLINE_SECONDS"
        )
    if settings.fleet_connect_timeout_seconds <= 0:
        raise ValueError("TRIP_FLEET_CONNECT_TIMEOUT_SECONDS must be positive")
    return settings


settings = load_settings()
