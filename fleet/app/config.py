import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str
    osrm_url: str
    max_shortlist: int
    reject_rate: float
    timeout_rate: float
    dispatch_deadline_seconds: float
    lease_seconds: int


def load_settings() -> Settings:
    settings = Settings(
        database_url=os.getenv(
            "DATABASE_URL",
            "postgresql+asyncpg://fleet_app:fleet_pass@localhost:5432/fleet_db",
        ),
        osrm_url=os.getenv("OSRM_URL", "http://localhost:5000").rstrip("/"),
        max_shortlist=int(os.getenv("FLEET_MAX_SHORTLIST", "5")),
        reject_rate=float(os.getenv("FLEET_REJECT_RATE", "0.10")),
        timeout_rate=float(os.getenv("FLEET_TIMEOUT_RATE", "0.05")),
        dispatch_deadline_seconds=float(
            os.getenv("FLEET_DISPATCH_DEADLINE_SECONDS", "8")
        ),
        lease_seconds=int(os.getenv("FLEET_LEASE_SECONDS", "900")),
    )
    if settings.max_shortlist < 1:
        raise ValueError("FLEET_MAX_SHORTLIST must be at least 1")
    if not 0.0 <= settings.reject_rate <= 1.0:
        raise ValueError("FLEET_REJECT_RATE must be between 0 and 1")
    if not 0.0 <= settings.timeout_rate <= 1.0:
        raise ValueError("FLEET_TIMEOUT_RATE must be between 0 and 1")
    if settings.reject_rate + settings.timeout_rate > 1.0:
        raise ValueError("FLEET_REJECT_RATE + FLEET_TIMEOUT_RATE must not exceed 1")
    if settings.dispatch_deadline_seconds <= 0:
        raise ValueError("FLEET_DISPATCH_DEADLINE_SECONDS must be positive")
    if settings.lease_seconds <= 0:
        raise ValueError("FLEET_LEASE_SECONDS must be positive")
    return settings


settings = load_settings()
