from enum import StrEnum
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class City(StrEnum):
    SKOPJE = "Skopje"
    OHRID = "Ohrid"


class TaxiOut(BaseModel):
    id: str
    city: City
    lat: float
    lon: float
    status: Literal["free", "reserved"]


class DispatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ride_id: UUID
    city: City
    pickup_lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    pickup_lon: float = Field(ge=-180, le=180, allow_inf_nan=False)
    dropoff_lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    dropoff_lon: float = Field(ge=-180, le=180, allow_inf_nan=False)


class RejectedAttempt(BaseModel):
    taxi_id: str
    reason: Literal[
        "rejected", "timeout", "unavailable", "unreachable", "route_failed", "deadline"
    ]


class DispatchResponse(BaseModel):
    status: Literal["ASSIGNED", "NO_DRIVER"]
    taxi_id: str | None = None
    rejected_attempts: list[RejectedAttempt]
    pickup_eta_seconds: float | None = None
    trip_duration_seconds: float | None = None
    route: dict[str, Any] | None = None


class RoutePreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pickup_lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    pickup_lon: float = Field(ge=-180, le=180, allow_inf_nan=False)
    dropoff_lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    dropoff_lon: float = Field(ge=-180, le=180, allow_inf_nan=False)


class ReleaseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ride_id: UUID | None = None


class ReleaseResponse(BaseModel):
    taxi_id: str
    released: bool
    status: Literal["free", "reserved", "not_found"]
