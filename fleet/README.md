# Fleet Service

FastAPI service that owns taxis, reservations, live positions, dispatch, and OSRM routing access for the prototype.

## Responsibilities

- Own `fleet_db` with taxis and latest positions.
- Seed taxis per city in memory and in PostgreSQL.
- Move taxis every second in memory and flush positions with one batched upsert per second.
- Shortlist available same-city taxis by Haversine distance.
- Use OSRM `/table` for pickup ETA and `/route` for road geometry.
- Reserve taxis atomically with `SELECT FOR UPDATE SKIP LOCKED` and a reservation lease.
- Run bounded reject/timeout retries during dispatch.
- Simulate assigned rides along OSRM road geometry.
- Release finished taxis and assign a new random road loop from their current destination.

## Fleet simulation

Taxi counts:

- Skopje: 15 taxis
- Ohrid: 10 taxis

Each taxi follows a precomputed city road loop while idle. Assigned taxis follow a ride-specific pickup leg and trip leg:

1. Drive the pickup leg to the pickup point.
2. Wait 2 seconds at pickup.
3. Drive the trip leg to the destination.
4. Wait 2 seconds at the destination.
5. Release the taxi and route a new closed road loop starting from the destination.

The destination wait keeps the taxi stopped at the destination before release. Routing a new closed loop from the taxi's current position prevents the taxi from jumping to a distant point on the original city loop.

## Dispatch algorithm

```mermaid
flowchart TD
    A[Receive POST /dispatch] --> B[Snap pickup and dropoff with OSRM nearest]
    B --> C[Shortlist up to 5 available same-city taxis]
    C --> D[Call OSRM table for ETA]
    D --> E[Sort candidates by ETA]
    E --> F{Reserve candidate with FOR UPDATE SKIP LOCKED}
    F -->|Unavailable| E
    F -->|Reserved| G[Simulated driver response]
    G -->|Reject or timeout| H[Release reservation]
    H --> I{Retry before deadline}
    I -->|Yes| E
    I -->|No| J[Return NO_DRIVER]
    G -->|Accept| K[Call OSRM route for pickup and trip legs]
    K --> L[Return ASSIGNED with route GeoJSON]
```

## Endpoints

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` | Checks database connectivity |
| GET | `/osrm/health` | Checks OSRM reachability |
| GET | `/taxis?city=Skopje` | Lists taxis and effective status for a city |
| POST | `/route-preview` | Returns pickup-to-destination GeoJSON route |
| POST | `/dispatch` | Dispatches a taxi and returns route, ETA, and duration |
| POST | `/taxis/{taxi_id}/release` | Releases a taxi reservation idempotently |

### Route preview

`POST /route-preview` accepts:

```json
{
  "pickup_lat": 42.0,
  "pickup_lon": 21.43,
  "dropoff_lat": 41.995,
  "dropoff_lon": 21.45
}
```

It snaps both points with OSRM and returns a GeoJSON Feature LineString with `distance_meters` and `duration_seconds` properties.

## Data model

### `taxis`

- `id`: string primary key
- `city`: `Skopje` or `Ohrid`
- `lat`, `lon`
- `status`: `free` or `reserved`
- `reserved_ride_id`
- `reserved_until`
- `updated_at`

The `/taxis` endpoint computes effective status: a reservation is `reserved` only while `reserved_until` is still in the future; otherwise it is reported as `free`.

## Configuration

| Variable | Default |
| --- | --- |
| `DATABASE_URL` | `postgresql+asyncpg://fleet_app:fleet_pass@localhost:5432/fleet_db` |
| `OSRM_URL` | `http://localhost:5000` |
| `FLEET_MAX_SHORTLIST` | `5` |
| `FLEET_REJECT_RATE` | `0.10` |
| `FLEET_TIMEOUT_RATE` | `0.05` |
| `FLEET_DISPATCH_DEADLINE_SECONDS` | `8` |
| `FLEET_LEASE_SECONDS` | `900` |

## Source layout

```text
app/
  main.py        FastAPI app, lifespan, simulation loop, routes
  schemas.py     Pydantic request and response models
  db.py          SQLAlchemy models, batched position upsert, seeding
  dispatch.py    Atomic reservation, dispatch retries, release
  osrm.py        OSRM nearest, route, table, route preview helpers
  simulation.py  Taxi routes, assigned phases, idle road loops
  geo.py         Haversine distance helper
  config.py      Environment settings
```

## Run and verify

Started by Docker Compose as the `fleet` service on host port `8001`.

```bash
curl -s http://localhost:8001/health
curl -s http://localhost:8001/osrm/health
curl -s "http://localhost:8001/taxis?city=Skopje"
curl -s -X POST http://localhost:8001/route-preview \
  -H 'Content-Type: application/json' \
  -d '{"pickup_lat":42.0,"pickup_lon":21.43,"dropoff_lat":41.995,"dropoff_lon":21.45}'
```
