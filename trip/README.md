# Trip Service

FastAPI service that owns passenger and ride data in `trip_db` and coordinates ride dispatch with Fleet.

## Responsibilities

- Validate ride requests against Skopje and Ohrid city bounds.
- Reject inter-city rides and unknown cities with HTTP 400.
- Persist passengers and rides in PostgreSQL.
- Request taxi dispatch from Fleet over internal REST.
- Release a taxi when a ride is cancelled.
- Return ride history even when Fleet is unavailable.
- Return HTTP 503 for new ride requests when Fleet is unavailable.

## Data model

### `passengers`

- `id`: string primary key
- `name`
- `city`

Seeded demo passengers:

- `p-skopje-1` in Skopje
- `p-ohrid-1` in Ohrid

### `rides`

- `id`: UUID primary key
- `passenger_id`: foreign key to `passengers.id`
- `city`: `Skopje` or `Ohrid`
- pickup and dropoff latitude/longitude
- `status`: `assigned`, `no_driver`, or `cancelled`
- `taxi_id`
- `pickup_eta_seconds`
- `trip_duration_seconds`
- `route`: JSONB GeoJSON Feature with pickup and trip geometries
- `rejected_attempts`: JSONB list of rejected dispatch attempts
- `created_at`, `updated_at`

## Endpoints

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` | Checks database connectivity |
| POST | `/rides` | Creates a ride and dispatches a taxi |
| GET | `/rides/{ride_id}` | Returns one ride |
| GET | `/passengers/{passenger_id}/rides` | Returns ride history, newest first |
| POST | `/rides/{ride_id}/cancel` | Cancels a ride idempotently and releases the taxi |

## Dispatch flow

```mermaid
sequenceDiagram
    participant F as Frontend
    participant T as Trip
    participant Fl as Fleet
    participant DB as trip_db

    F->>T: POST /rides
    T->>DB: Load passenger
    T->>T: Validate city bounds
    T->>Fl: POST /dispatch
    alt Fleet returns ASSIGNED
        Fl-->>T: taxi_id, route, ETA, duration
        T->>DB: Insert ride status assigned
        T-->>F: 201 Ride
    else Fleet returns NO_DRIVER
        Fl-->>T: rejected attempts
        T->>DB: Insert ride status no_driver
        T-->>F: 201 Ride
    else Fleet unavailable or times out
        T-->>F: 503 Fleet unavailable
    end
```

## Fleet timeout rule

`TRIP_FLEET_TIMEOUT_SECONDS` must be strictly greater than `FLEET_DISPATCH_DEADLINE_SECONDS`. This ensures Fleet can finish its own bounded retry loop before Trip times out the request.

Defaults:

- Trip timeout: `12s`
- Fleet dispatch deadline: `8s`
- Fleet connect timeout: `2s`

## Cancellation and degradation

`POST /rides/{ride_id}/cancel` is idempotent. It calls Fleet release for the assigned taxi, then sets the ride status to `cancelled` if it was not already cancelled.

If Fleet is down:

- Ride history endpoints still return HTTP 200.
- New ride creation returns HTTP 503 with a clear error detail.
- Cancellation still marks the ride cancelled if Fleet release fails.

## Configuration

| Variable | Default |
| --- | --- |
| `DATABASE_URL` | `postgresql+asyncpg://trip_app:trip_pass@localhost:5432/trip_db` |
| `FLEET_URL` | `http://localhost:8000` |
| `TRIP_FLEET_TIMEOUT_SECONDS` | `12` |
| `TRIP_FLEET_CONNECT_TIMEOUT_SECONDS` | `2` |
| `FLEET_DISPATCH_DEADLINE_SECONDS` | `8` |

## Source layout

```text
app/
  main.py        FastAPI app, lifespan, routes
  schemas.py     Pydantic request and response models
  cities.py      Skopje/Ohrid bounds validation
  fleet_client.py Async Fleet HTTP client
  db.py          SQLAlchemy engine, models, seeding
  config.py      Environment settings
```

## Run and verify

Started by Docker Compose as the `trip` service on host port `8000`.

```bash
curl -s http://localhost:8000/health
curl -s http://localhost:8000/passengers/p-skopje-1/rides
```

List rides:

```bash
curl -s http://localhost:8000/passengers/p-skopje-1/rides
```
