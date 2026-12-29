import uuid
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    String,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from .config import settings


class Base(DeclarativeBase):
    pass


class Passenger(Base):
    __tablename__ = "passengers"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    city: Mapped[str] = mapped_column(String(16), nullable=False)


class Ride(Base):
    __tablename__ = "rides"
    __table_args__ = (
        CheckConstraint(
            "city IN ('Skopje', 'Ohrid')", name="ck_rides_city"
        ),
        CheckConstraint(
            "status IN ('assigned', 'no_driver', 'cancelled')",
            name="ck_rides_status",
        ),
        Index("ix_rides_passenger_created", "passenger_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    passenger_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("passengers.id", ondelete="RESTRICT"), nullable=False
    )
    city: Mapped[str] = mapped_column(String(16), nullable=False)
    pickup_lat: Mapped[float] = mapped_column(Float, nullable=False)
    pickup_lon: Mapped[float] = mapped_column(Float, nullable=False)
    dropoff_lat: Mapped[float] = mapped_column(Float, nullable=False)
    dropoff_lon: Mapped[float] = mapped_column(Float, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    taxi_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    pickup_eta_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    trip_duration_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    route: Mapped[dict[str, Any] | None] = mapped_column(
        JSONB(none_as_null=True), nullable=True
    )
    rejected_attempts: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, default=list
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


engine = create_async_engine(settings.database_url, pool_pre_ping=True)
Session = async_sessionmaker(engine, expire_on_commit=False)


async def create_tables() -> None:
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


async def seed_passengers(rows: Sequence[dict[str, object]]) -> None:
    stmt = pg_insert(Passenger).values(list(rows)).on_conflict_do_nothing(
        index_elements=[Passenger.id]
    )
    async with Session() as session:
        await session.execute(stmt)
        await session.commit()


async def database_is_up() -> bool:
    async with Session() as session:
        await session.execute(func.now())
    return True
