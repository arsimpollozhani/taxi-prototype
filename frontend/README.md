# Frontend

React + TypeScript + Vite frontend served by Nginx in Docker. It includes Mantine UI components, TanStack Query, and MapLibre GL JS.

## Features

### Map and taxis

- Uses OpenFreeMap Liberty as the primary map style.
- Falls back to VersaTiles if the primary style fails before loading.
- Draws all taxis from one GeoJSON source and circle layer.
- Taxi positions animate smoothly between one-second polls.
- Assigned taxis use the reserved color; free taxis use the blue color.

### Pickup and destination selection

- First map click sets the pickup point.
- Second map click sets the destination point.
- Pickup and destination markers appear on the map.
- Clear points resets both markers and clears the preview route.
- If an active ride exists, its pickup and destination are shown when the user has not selected new points.

### Route preview

After both pickup and destination are selected, the frontend calls:

```text
POST /api/fleet/route-preview
```

The returned OSRM LineString is drawn as a dashed blue preview route with a white casing. The preview is cleared when points are cleared, when the city changes, or after a ride is successfully requested.

### Active ride rendering

- Polls ride data and fleet positions every second.
- Draws the active route using two legs:
  - pickup leg: orange `#f08c00`
  - trip leg: purple `#7048e8`
- Route source enables `lineMetrics: true`.
- The animation loop projects the moving taxi onto the route and computes route progress.
- `line-gradient` paint values use `["line-progress"]` with progress clamped to `0.001–0.999`.
- The traveled part of the route is transparent behind the taxi.
- The route and destination marker remain visible until the taxi reaches the end of the OSRM route and stops at the destination.
- On route clear or new route assignment, route gradients are reset cleanly.

### Status page

The status page is available at:

**http://localhost:3000/status**

It refreshes every 2 seconds and shows:

- Frontend, Trip, Fleet, and OSRM availability.
- Taxi totals, free count, and reserved count for Skopje and Ohrid.
- Ride record counts by status for the seeded demo passengers.
- Last response time.

The status page is implemented in `src/StatusPage.tsx` and selected by path in `src/main.tsx`.

## API proxy

Nginx proxies browser requests to internal services:

| Browser path | Upstream |
| --- | --- |
| `/api/trip/*` | `http://trip:8000/*` |
| `/api/fleet/*` | `http://fleet:8000/*` |
| `/status` | `index.html` via SPA fallback |

## Source layout

```text
src/
  api.ts          API client, types, health calls, route preview call
  App.tsx         Main map/ride UI, polling, ride mutations, preview query
  MapView.tsx     MapLibre setup, layers, taxi animation, route wiping
  StatusPage.tsx  Simple service status and telemetry page
  main.tsx        React entry point and /status path selection
  styles.css      Map and marker styling
```

## Local development

Inside Docker Compose, the frontend is built and served at port 3000.

For local Vite development, the Vite config proxies:

- `/api/trip` to `http://localhost:8000`
- `/api/fleet` to `http://localhost:8001`

Commands:

```bash
cd frontend
npm ci
npm run dev
npm run build
```

`npm run build` runs `tsc --noEmit` and then Vite production build.
