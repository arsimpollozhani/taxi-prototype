# Taxi Service Local Prototype

A local, Docker Compose based taxi dispatch prototype for **Skopje** and **Ohrid, North Macedonia**. It includes a map frontend, a trip service, a fleet simulator, self-hosted OSRM routing, and PostgreSQL.

## Quick start

From the repository root:

```bash
docker compose up --build
```

The first run downloads the North Macedonia OSM extract and builds the OSRM graph under the `osrm_data` volume. This can take several minutes. Later starts reuse the prepared graph and are much faster.

Open the app:

- Map and ride UI: **http://localhost:3000**
- Status and telemetry page: **http://localhost:3000/status**

Service ports exposed on the host:

| Service | URL | Purpose |
| --- | --- | --- |
| Frontend | http://localhost:3000 | Web UI, API proxy, status page |
| Trip API | http://localhost:8000 | Rides, passengers, ride history |
| Fleet API | http://localhost:8001 | Taxis, dispatch, route preview |
| OSRM | http://localhost:5000 | Road routing and tables |
| PostgreSQL | internal only | `trip_db` and `fleet_db` |

## Architecture

```mermaid
flowchart LR
    Browser[Browser] --> Frontend[Frontend Nginx + React]
    Frontend -->|/api/trip| Trip[Trip FastAPI]
    Frontend -->|/api/fleet| Fleet[Fleet FastAPI]
    Frontend -->|Map tiles| Tiles[OpenFreeMap / VersaTiles]
    Trip -->|dispatch and release| Fleet
    Fleet -->|route, nearest, table| OSRM[OSRM]
    Trip --> TripDB[(trip_db)]
    Fleet --> FleetDB[(fleet_db)]
    Postgres[PostgreSQL] --- TripDB
    Postgres --- FleetDB
```

## Services

Detailed service documentation:

- [Frontend](frontend/README.md)
- [Trip service](trip/README.md)
- [Fleet service](fleet/README.md)
- [OSRM](osrm/README.md)

### Frontend

Stack: React, TypeScript, Vite, Mantine, MapLibre GL JS, TanStack Query.

Responsibilities:

- Renders the city map with OpenFreeMap as the primary style and VersaTiles as fallback.
- Draws taxis as one GeoJSON source and layer, updated from the animation loop instead of DOM markers.
- Lets the user select a pickup and destination.
- Draws a dashed preview route from pickup to destination before requesting a ride.
- Requests rides from the Trip service.
- Polls active ride data and fleet positions every second.
- Draws the active ride route with separate pickup and trip colors.
- Wipes the traveled part of the active route behind the moving taxi using MapLibre `lineMetrics` and `line-gradient`.
- Keeps the route visible until the taxi reaches the destination and stops.
- Serves the status page at `/status`.

### Trip service

Stack: Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2.0, asyncpg, httpx.

Responsibilities:

- Owns `trip_db` with passengers and ride records.
- Validates same-city rides against Skopje and Ohrid bounds.
- Calls Fleet `POST /dispatch` to request a taxi.
- Stores the returned taxi, ETA, trip duration, route, and rejected attempts.
- Proxies ride cancellation to Fleet release.
- Keeps ride history available with HTTP 200 when Fleet is stopped.
- Returns HTTP 503 when a new ride cannot be dispatched because Fleet is unavailable.

### Fleet service

Stack: Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2.0, asyncpg, httpx.

Responsibilities:

- Owns `fleet_db` with taxis, latest positions, reservations, and lease expiry.
- Runs an in-memory simulation updated every second and flushed with one batched DB upsert per second.
- Shortlists available same-city taxis by Haversine distance.
- Uses one OSRM `/table` call for pickup ETAs.
- Atomically reserves a taxi with `SELECT FOR UPDATE SKIP LOCKED` and lease expiry.
- Applies bounded reject/timeout retries during dispatch.
- Builds route GeoJSON with pickup and trip legs from OSRM.
- Moves assigned taxis along the pickup leg, pauses at pickup, moves along the trip leg, pauses at the destination, then releases the taxi.
- Gives a finished taxi a new random closed road loop from its destination so it continues driving on roads instead of jumping across buildings.
- Provides a direct pickup-to-destination route preview endpoint for the frontend.

### OSRM

Stack: OSRM backend image with MLD algorithm.

Responsibilities:

- Downloads the North Macedonia PBF extract on first run.
- Runs `osrm-extract`, `osrm-partition`, and `osrm-customize`.
- Serves `/nearest`, `/route`, and `/table`.
- Stores its graph in the `osrm_data` volume.

### PostgreSQL

- One PostgreSQL 16 container with two isolated databases and separate roles.
- `trip_db` is owned by `trip_app`.
- `fleet_db` is owned by `fleet_app`.
- Initialized by `postgres/init-databases.sh` on first volume creation.

## Ride flow

```mermaid
sequenceDiagram
    participant U as User
    participant F as Frontend
    participant T as Trip
    participant Fl as Fleet
    participant O as OSRM

    U->>F: Click pickup and destination
    F->>Fl: POST /route-preview
    Fl->>O: nearest + route
    O-->>Fl: pickup-to-destination LineString
    Fl-->>F: Preview route GeoJSON
    F-->>U: Show dashed preview route

    U->>F: Request Ride
    F->>T: POST /rides
    T->>Fl: POST /dispatch
    Fl->>O: /table and /route
    O-->>Fl: ETA, duration, route legs
    Fl-->>T: ASSIGNED with taxi and route
    T-->>F: Ride with route
    F-->>U: Show active route and animate taxi

    loop Every second
        F->>T: GET /passengers/{id}/rides
        F->>Fl: GET /taxis?city=...
    end

    Fl->>Fl: Pickup, wait, trip, wait at destination
    Fl->>Fl: Assign random road loop
    F-->>U: Clear route after taxi stops at destination
```

## Status and telemetry page

After `docker compose up --build`, open:

**http://localhost:3000/status**

The page refreshes every 2 seconds and shows:

- Frontend, Trip, Fleet, and OSRM online/unavailable status.
- Fleet telemetry per city: total taxis, free taxis, reserved taxis.
- Ride telemetry for the seeded demo passengers: counts for `assigned`, `no_driver`, and `cancelled`.
- The time of the latest successful response.

The status page uses the same frontend API proxy:

| Status page data | Proxied endpoint |
| --- | --- |
| Trip health | `GET /api/trip/health` |
| Fleet health | `GET /api/fleet/health` |
| OSRM health | `GET /api/fleet/osrm/health` |
| Taxis | `GET /api/fleet/taxis?city=Skopje` and `Ohrid` |
| Rides | `GET /api/trip/passengers/p-skopje-1/rides` and `p-ohrid-1` |

## Checking service status

Compose container status:

```bash
docker compose ps
```

Follow all logs:

```bash
docker compose logs -f
```

Follow one service:

```bash
docker compose logs -f fleet
docker compose logs -f trip
docker compose logs -f frontend
docker compose logs -f osrm
```

Health checks:

```bash
curl -s http://localhost:8000/health
curl -s http://localhost:8001/health
curl -s http://localhost:8001/osrm/health
curl -s http://localhost:3000/api/trip/health
curl -s http://localhost:3000/api/fleet/health
```

Useful API checks:

```bash
curl -s "http://localhost:8001/taxis?city=Skopje"
curl -s http://localhost:8000/passengers/p-skopje-1/rides
curl -s -X POST http://localhost:3000/api/fleet/route-preview \
  -H 'Content-Type: application/json' \
  -d '{"pickup_lat":42.0,"pickup_lon":21.43,"dropoff_lat":41.995,"dropoff_lon":21.45}'
```

## Common operations

Stop containers while keeping data:

```bash
docker compose down
```

Stop containers and delete PostgreSQL and OSRM data:

```bash
docker compose down -v
```

Rebuild after code changes:

```bash
docker compose up -d --build
```

## Environment variables

Defaults are suitable for local use. Override them in the shell or a `.env` file if needed.

| Variable | Default | Used by |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | `postgres_admin` | PostgreSQL |
| `TRIP_DB_PASSWORD` | `trip_pass` | PostgreSQL, Trip |
| `FLEET_DB_PASSWORD` | `fleet_pass` | PostgreSQL, Fleet |
| `FLEET_MAX_SHORTLIST` | `5` | Fleet |
| `FLEET_REJECT_RATE` | `0.10` | Fleet |
| `FLEET_TIMEOUT_RATE` | `0.05` | Fleet |
| `FLEET_DISPATCH_DEADLINE_SECONDS` | `8` | Fleet, Trip |
| `FLEET_LEASE_SECONDS` | `900` | Fleet |
| `TRIP_FLEET_TIMEOUT_SECONDS` | `12` | Trip |

Trip's Fleet HTTP timeout must stay strictly greater than Fleet's dispatch deadline.
