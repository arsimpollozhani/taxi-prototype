# AGENTS.md — Taxi Service Local Prototype

This file guides AI coding agents working in this **throwaway local scratch directory** (e.g., `~/taxi-prototype/`). It is **not** the submitted FINKI GitLab repository.

## Hard Rules

- **Git:** Commit to git for every feature / component you add.
- **Stay minimal:** Build only what the current prompt asks for. Do not add extra services, abstractions, auth walls, or documentation files unless requested.
- **No paid/API-key dependencies:** Use **OpenFreeMap** (primary) and **VersaTiles** (backup) for map tiles. Do NOT use MapTiler, Mapbox, Google Maps, or self-hosted PMTiles.
- **Excluded stack (do NOT add):** Redis, PostGIS, WebSockets, Celery, Kafka, RabbitMQ, Zustand, SQLite, Playwright/Cypress, or a separate simulation worker container.

## Locked Architecture (5 Containers)

1. **`frontend`** — Nginx serving React + TypeScript + Vite + Mantine + MapLibre GL JS + TanStack Query.
   - Polls active ride & fleet positions every `1s` (`refetchInterval: 1000`).
   - Renders taxis via a single MapLibre GeoJSON source/layer updated via a ref outside React state (never 300–500 DOM markers).
   - Stores only the passenger ID in `localStorage` (no login wall).
   - Shows a clear HTTP 503 banner when Fleet is stopped while keeping ride history usable.
2. **`trip`** — Python 3.12 + FastAPI + Pydantic v2 + SQLAlchemy 2.0 + async `httpx`.
   - Owns `trip_db` exclusively (passengers, rides with `city`, ride events/history).
   - Never queries `fleet_db` directly; calls Fleet over internal REST (`POST /dispatch`, `POST /taxis/{id}/release`).
3. **`fleet`** — Python 3.12 + FastAPI + Pydantic v2 + SQLAlchemy 2.0 + async `httpx`.
   - Owns `fleet_db` exclusively (taxis, latest locations, reservations).
   - Never queries `trip_db` directly.
   - Updates taxi positions in memory every `1s` and flushes with **1 batched DB upsert/sec**.
4. **`osrm`** — Self-hosted OSRM container serving North Macedonia OSM road data (`/table` and `/route`).
   - Must include automated setup so `docker compose up` downloads/builds road data on a clean run if missing.
5. **`postgres`** — Single `postgres:16-alpine` container with two logically isolated databases (`trip_db`, `fleet_db`) and separate credentials.

- DOCUMENT EVERYTHING THAT YOU DO IN READMES.

## Core Engineering Invariants

- **Non-blocking async:** Always use `async` handlers with `httpx.AsyncClient`. Never use synchronous `requests` inside `async def` routes or simulation loops.
- **Timeout rule:** Trip's HTTP timeout to Fleet (`POST /dispatch`) must be **strictly longer** than Fleet's entire bounded driver retry loop.
- **Same-city only:** Store `city` on every ride and reject inter-city pickup/destination pairs with HTTP `400`.
- **Atomic dispatch:** Shortlist top 5–10 free taxis in the same city with Haversine → one OSRM `/table` ETA call → reserve atomically in `fleet_db` using `SELECT FOR UPDATE SKIP LOCKED` + lease expiry → bounded reject/timeout retry loop → OSRM `/route` GeoJSON for the winner.
- **Idempotency & degradation:** `POST /rides/{id}/cancel` and `POST /taxis/{id}/release` must be idempotent. When `fleet` is stopped, `GET /passengers/{id}/rides` must still return `200`, and `POST /rides` must return HTTP `503`.
- **Heatmap (if added later):** Display-only aggregation via `GET /demand/heatmap`. Do NOT add demand hints that reposition idle taxis.
- **Type discipline:** Use strict Pydantic v2 schemas and explicit Python type hints; standardize coordinates (`[lon, lat]` for GeoJSON/OSRM/MapLibre vs `lat`/`lon` DB fields) and document them clearly.

## Code & Output Conventions

- Keep each service self-contained in its own folder (`trip/`, `fleet/`, `frontend/`, `osrm/`).
- Expose `GET /health` on both `trip` and `fleet`.
- After each change, output the exact Docker Compose and `curl` / script commands needed to verify it locally.
