import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

from sqlalchemy import CheckConstraint, DateTime, Float, Index, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from .config import settings


class Base(DeclarativeBase):
    pass


class Taxi(Base):
    __tablename__ = "taxis"
    __table_args__ = (
        CheckConstraint("status IN ('free', 'reserved')", name="ck_taxis_status"),
        Index("ix_taxis_city_status", "city", "status"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    city: Mapped[str] = mapped_column(String(16), nullable=False)
    lat: Mapped[float] = mapped_column(Float, nullable=False)
    lon: Mapped[float] = mapped_column(Float, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="free")
    reserved_ride_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), nullable=True
    )
    reserved_until: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )


engine = create_async_engine(settings.database_url, pool_pre_ping=True)
Session = async_sessionmaker(engine, expire_on_commit=False)


async def create_tables() -> None:
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


async def seed_taxis(rows: Sequence[dict[str, object]]) -> None:
    stmt = pg_insert(Taxi).values(list(rows)).on_conflict_do_nothing(
        index_elements=[Taxi.id]
    )
    async with Session() as session:
        await session.execute(stmt)
        await session.commit()


async def upsert_positions(states: Sequence[tuple[str, str, float, float]]) -> None:
    now = datetime.now(UTC)
    rows = [
        {
            "id": taxi_id,
            "city": city,
            "lat": lat,
            "lon": lon,
            "status": "free",
            "updated_at": now,
        }
        for taxi_id, city, lat, lon in states
    ]
    stmt = pg_insert(Taxi).values(rows)
    stmt = stmt.on_conflict_do_update(
        index_elements=[Taxi.id],
        set_={
            "lat": stmt.excluded.lat,
            "lon": stmt.excluded.lon,
            "updated_at": stmt.excluded.updated_at,
        },
    )
    async with Session() as session:
        await session.execute(stmt)
        await session.commit()


async def database_is_up() -> bool:
    async with Session() as session:
        await session.execute(func.now())
    return True
