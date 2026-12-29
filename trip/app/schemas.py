from datetime import datetime
from enum import StrEnum
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator


class City(StrEnum):
    SKOPJE = "Skopje"
    OHRID = "Ohrid"


class RideCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    passenger_id: str = Field(min_length=1, max_length=64)
    city: City
    pickup_lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    pickup_lon: float = Field(ge=-180, le=180, allow_inf_nan=False)
    dropoff_lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    dropoff_lon: float = Field(ge=-180, le=180, allow_inf_nan=False)


class RejectedAttempt(BaseModel):
    taxi_id: str
    reason: str


class FleetDispatchResult(BaseModel):
    status: Literal["ASSIGNED", "NO_DRIVER"]
    taxi_id: str | None = None
    rejected_attempts: list[RejectedAttempt] = Field(default_factory=list)
    pickup_eta_seconds: float | None = None
    trip_duration_seconds: float | None = None
    route: dict[str, Any] | None = None

    @model_validator(mode="after")
    def assigned_has_taxi_and_route(self) -> "FleetDispatchResult":
        if self.status == "ASSIGNED" and (
            self.taxi_id is None or self.route is None
        ):
            raise ValueError("ASSIGNED response must include taxi_id and route")
        return self


class RideOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    passenger_id: str
    city: City
    pickup_lat: float
    pickup_lon: float
    dropoff_lat: float
    dropoff_lon: float
    status: Literal["assigned", "no_driver", "cancelled"]
    taxi_id: str | None
    pickup_eta_seconds: float | None
    trip_duration_seconds: float | None
    route: dict[str, Any] | None
    rejected_attempts: list[RejectedAttempt]
    created_at: datetime
    updated_at: datetime
