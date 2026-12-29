# OSRM Service

Self-hosted OSRM routing service for North Macedonia, used by Fleet for snapping points, computing ETA tables, and generating road routes.

## Startup behavior

The container entrypoint is `setup.sh`. On first start, if `/data/.osrm-ready` does not exist, it:

1. Downloads `https://download.geofabrik.de/europe/macedonia-latest.osm.pbf`.
2. Runs `osrm-extract -p /opt/car.lua`.
3. Runs `osrm-partition`.
4. Runs `osrm-customize`.
5. Writes `/data/.osrm-ready`.
6. Starts `osrm-routed --algorithm mld`.

The graph is stored in the Docker volume `osrm_data`, so later restarts skip the download and preprocessing steps.

## Startup flow

```mermaid
flowchart TD
    A[Container starts] --> B{/data/.osrm-ready exists?}
    B -->|No| C[Download macedonia-latest.osm.pbf]
    C --> D[osrm-extract]
    D --> E[osrm-partition]
    E --> F[osrm-customize]
    F --> G[Write ready marker]
    G --> H[Start osrm-routed mld]
    B -->|Yes| H
```

## Endpoints used by Fleet

| Endpoint | Usage |
| --- | --- |
| `/nearest/v1/driving/{lon},{lat}` | Snap pickup, dropoff, and taxi loop waypoints to roads |
| `/route/v1/driving/{lon};{lat};...` | Build pickup leg, trip leg, route preview, and idle loops |
| `/table/v1/driving/{lon};{lat};...` | Compute pickup ETA from one pickup to shortlisted taxis |

Coordinates in OSRM URLs are `lon,lat`. Internal Fleet simulation uses `lat,lon`, and GeoJSON uses `[lon, lat]`.

## Health check

Docker Compose checks:

```bash
curl -fsS 'http://localhost:5000/nearest/v1/driving/21.43,42.00'
```

The Fleet service exposes an OSRM health proxy:

```bash
curl -s http://localhost:8001/osrm/health
```

## First-run time

Preprocessing North Macedonia can take several minutes depending on CPU speed. The Compose health check allows up to 10 minutes on first startup. Progress is visible in:

```bash
docker compose logs -f osrm
```

## Reset the graph

Remove the OSRM volume and rebuild:

```bash
docker compose down -v
docker compose up --build
```
