import {
  Map as MapLibreMap,
  Marker,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
  type MapMouseEvent,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { useEffect, useRef } from "react";
import type {
  Feature,
  FeatureCollection,
  GeoJSON,
  LineString,
  Point,
} from "geojson";
import {
  CITY_BOUNDS,
  type City,
  type LngLat,
  type RouteFeature,
  type Taxi,
} from "./api";

const OPENFREEMAP_STYLE = "https://tiles.openfreemap.org/styles/liberty";
const VERSATILES_STYLE =
  "https://tiles.versatiles.org/assets/styles/colorful/style.json";

// MapLibre 6 loads its worker next to the module by default, which Vite's
// bundled output does not preserve. Point it at Vite's emitted worker asset.
setWorkerUrl(maplibreWorkerUrl);

interface MapViewProps {
  city: City;
  pickup: LngLat | null;
  destination: LngLat | null;
  route: RouteFeature | null;
  previewRoute: Feature<LineString> | null;
  taxis: Taxi[];
  onMapClick: (point: LngLat) => void;
}

function taxiData(taxis: Taxi[]): FeatureCollection<Point> {
  return {
    type: "FeatureCollection",
    features: taxis.map(
      (taxi): Feature<Point> => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [taxi.lon, taxi.lat] },
        properties: { status: taxi.status },
      }),
    ),
  };
}

interface TaxiAnimation {
  id: string;
  startLon: number;
  startLat: number;
  currentLon: number;
  currentLat: number;
  targetLon: number;
  targetLat: number;
  status: Taxi["status"];
  startTime: number;
  duration: number;
}

function animatedTaxiData(
  animations: Map<string, TaxiAnimation>,
): FeatureCollection<Point> {
  const features: Feature<Point>[] = [];
  for (const animation of animations.values()) {
    features.push({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [animation.currentLon, animation.currentLat],
      },
      properties: { status: animation.status },
    });
  }
  return { type: "FeatureCollection", features };
}

type RouteSegmentProperty = { segment: "pickup" | "trip" };

interface RouteLayerStyle {
  id: string;
  segment: "pickup" | "trip";
  color: string;
  width: number;
}

const ROUTE_LAYERS: readonly RouteLayerStyle[] = [
  {
    id: "route-pickup-casing",
    segment: "pickup",
    color: "#ffffff",
    width: 8,
  },
  { id: "route-trip-casing", segment: "trip", color: "#ffffff", width: 8 },
  { id: "route-pickup-line", segment: "pickup", color: "#f08c00", width: 5 },
  { id: "route-trip-line", segment: "trip", color: "#7048e8", width: 5 },
];

function routeData(
  route: RouteFeature | null,
): FeatureCollection<LineString, RouteSegmentProperty> {
  if (!route) {
    return { type: "FeatureCollection", features: [] };
  }
  const features: Feature<LineString, RouteSegmentProperty>[] = [];
  if (route.properties.pickup_geometry) {
    features.push({
      type: "Feature",
      geometry: route.properties.pickup_geometry,
      properties: { segment: "pickup" },
    });
  }
  if (route.properties.trip_geometry) {
    features.push({
      type: "Feature",
      geometry: route.properties.trip_geometry,
      properties: { segment: "trip" },
    });
  }
  if (features.length === 0) {
    features.push({
      type: "Feature",
      geometry: route.geometry,
      properties: { segment: "trip" },
    });
  }
  return { type: "FeatureCollection", features };
}

function previewRouteData(
  route: Feature<LineString> | null,
): FeatureCollection<LineString> {
  if (!route) {
    return { type: "FeatureCollection", features: [] };
  }
  return { type: "FeatureCollection", features: [route] };
}

function routeSignature(route: RouteFeature | null): string {
  if (!route) {
    return "none";
  }
  const coordinates = route.geometry.coordinates;
  let hash = 2166136261;
  for (const coordinate of coordinates) {
    for (const value of coordinate) {
      hash ^= Math.round(value * 1e7);
      hash = Math.imul(hash, 16777619);
    }
  }
  const pickupLength = route.properties.pickup_geometry?.coordinates.length ?? 0;
  return `${route.properties.taxi_id}:${coordinates.length}:${pickupLength}:${hash >>> 0}`;
}

const EARTH_RADIUS_METERS = 6_371_000;

function coordinateDistanceMeters(
  from: readonly number[],
  to: readonly number[],
): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const deltaLat = toRadians(to[1] - from[1]);
  const deltaLon = toRadians(to[0] - from[0]);
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(toRadians(from[1])) *
      Math.cos(toRadians(to[1])) *
      Math.sin(deltaLon / 2) ** 2;
  return (
    2 *
    EARTH_RADIUS_METERS *
    Math.asin(Math.sqrt(Math.min(1, Math.max(0, a))))
  );
}

function lineLengthMeters(coordinates: readonly (readonly number[])[]): number {
  let length = 0;
  for (let index = 1; index < coordinates.length; index += 1) {
    length += coordinateDistanceMeters(coordinates[index - 1], coordinates[index]);
  }
  return length;
}

function projectOntoLine(
  lon: number,
  lat: number,
  coordinates: readonly (readonly number[])[],
): { distanceTraveled: number; totalDistance: number } {
  if (coordinates.length < 2) {
    return { distanceTraveled: 0, totalDistance: 0 };
  }

  let totalDistance = 0;
  let bestDistanceSq = Number.POSITIVE_INFINITY;
  let bestDistanceAlong = 0;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const metersPerDegreeLat = 111_320;
  const metersPerDegreeLon = metersPerDegreeLat * cosLat;

  for (let index = 1; index < coordinates.length; index += 1) {
    const from = coordinates[index - 1];
    const to = coordinates[index];
    const segmentLength = coordinateDistanceMeters(from, to);
    const fromX = (from[0] - lon) * metersPerDegreeLon;
    const fromY = (from[1] - lat) * metersPerDegreeLat;
    const toX = (to[0] - lon) * metersPerDegreeLon;
    const toY = (to[1] - lat) * metersPerDegreeLat;
    const deltaX = toX - fromX;
    const deltaY = toY - fromY;
    const segmentLengthSq = deltaX * deltaX + deltaY * deltaY;
    const ratio =
      segmentLengthSq > 0
        ? Math.min(
            1,
            Math.max(
              0,
              -(fromX * deltaX + fromY * deltaY) / segmentLengthSq,
            ),
          )
        : 0;
    const closestX = fromX + deltaX * ratio;
    const closestY = fromY + deltaY * ratio;
    const distanceSq = closestX * closestX + closestY * closestY;

    if (distanceSq < bestDistanceSq) {
      bestDistanceSq = distanceSq;
      bestDistanceAlong =
        totalDistance + segmentLength * ratio;
    }
    totalDistance += segmentLength;
  }

  return { distanceTraveled: bestDistanceAlong, totalDistance };
}

function clampRouteProgress(progress: number): number {
  return Math.min(0.999, Math.max(0.001, progress));
}

function transparentColor(hexColor: string): string {
  const normalized = hexColor.replace("#", "");
  const r = Number.parseInt(normalized.slice(0, 2), 16);
  const g = Number.parseInt(normalized.slice(2, 4), 16);
  const b = Number.parseInt(normalized.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, 0)`;
}

function lineGradientExpression(
  color: string,
  progress: number,
): ExpressionSpecification {
  const transparent = transparentColor(color);
  const fadeEnd = progress - 0.001;
  if (fadeEnd > 0) {
    return [
      "interpolate",
      ["linear"],
      ["line-progress"],
      0,
      transparent,
      fadeEnd,
      transparent,
      progress,
      color,
      1,
      color,
    ] as ExpressionSpecification;
  }
  return [
    "interpolate",
    ["linear"],
    ["line-progress"],
    0,
    transparent,
    progress,
    color,
    1,
    color,
  ] as ExpressionSpecification;
}

interface RouteProgressState {
  maxDistanceTraveled: number;
  appliedPickup: number | null;
  appliedTrip: number | null;
}

function resetRouteProgressState(state: RouteProgressState): void {
  state.maxDistanceTraveled = 0;
  state.appliedPickup = null;
  state.appliedTrip = null;
}

function resetRouteGradients(map: MapLibreMap): void {
  for (const layer of ROUTE_LAYERS) {
    if (map.getLayer(layer.id)) {
      map.setPaintProperty(layer.id, "line-gradient", undefined);
    }
  }
}

function setSegmentGradient(
  map: MapLibreMap,
  segment: "pickup" | "trip",
  progress: number,
  state: RouteProgressState,
): void {
  const previous =
    segment === "pickup" ? state.appliedPickup : state.appliedTrip;
  if (previous !== null && Math.abs(previous - progress) < 1e-4) {
    return;
  }
  if (segment === "pickup") {
    state.appliedPickup = progress;
  } else {
    state.appliedTrip = progress;
  }
  for (const layer of ROUTE_LAYERS) {
    if (layer.segment !== segment) {
      continue;
    }
    if (!map.getLayer(layer.id)) {
      continue;
    }
    map.setPaintProperty(
      layer.id,
      "line-gradient",
      lineGradientExpression(layer.color, progress),
    );
  }
}

function updateRouteGradient(
  map: MapLibreMap,
  route: RouteFeature,
  lon: number,
  lat: number,
  state: RouteProgressState,
): void {
  const combined = projectOntoLine(
    lon,
    lat,
    route.geometry.coordinates,
  );
  if (combined.totalDistance <= 0) {
    return;
  }

  const distanceTraveled = Math.max(
    state.maxDistanceTraveled,
    combined.distanceTraveled,
  );
  state.maxDistanceTraveled = distanceTraveled;

  const pickupGeometry = route.properties.pickup_geometry;
  const tripGeometry = route.properties.trip_geometry;

  if (pickupGeometry && tripGeometry) {
    const pickupDistance = lineLengthMeters(pickupGeometry.coordinates);
    const tripDistance = Math.max(
      combined.totalDistance - pickupDistance,
      0,
    );
    const pickupProgress =
      pickupDistance > 0
        ? distanceTraveled <= pickupDistance
          ? distanceTraveled / pickupDistance
          : 1
        : 0;
    const tripProgress =
      tripDistance > 0 && distanceTraveled > pickupDistance
        ? (distanceTraveled - pickupDistance) / tripDistance
        : 0;
    setSegmentGradient(
      map,
      "pickup",
      clampRouteProgress(pickupProgress),
      state,
    );
    setSegmentGradient(map, "trip", clampRouteProgress(tripProgress), state);
    return;
  }

  const progress = clampRouteProgress(
    distanceTraveled / combined.totalDistance,
  );
  if (pickupGeometry) {
    setSegmentGradient(map, "pickup", progress, state);
  } else {
    setSegmentGradient(map, "trip", progress, state);
  }
}

function createTripMarkerElement(
  kind: "pickup" | "destination",
  label: string,
): HTMLDivElement {
  const element = document.createElement("div");
  element.className = `trip-marker trip-marker--${kind}`;
  const labelElement = document.createElement("span");
  labelElement.className = "trip-marker__label";
  labelElement.textContent = label;
  const pin = document.createElement("span");
  pin.className = "trip-marker__pin";
  pin.textContent = kind === "pickup" ? "A" : "B";
  element.append(labelElement, pin);
  return element;
}

function setSourceData(map: MapLibreMap, id: string, data: GeoJSON): void {
  const source = map.getSource(id);
  if (source) {
    (source as GeoJSONSource).setData(data);
  }
}

export function MapView({
  city,
  pickup,
  destination,
  route,
  previewRoute,
  taxis,
  onMapClick,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const clickRef = useRef(onMapClick);
  clickRef.current = onMapClick;
  const latestData = useRef({ pickup, destination, route, previewRoute, taxis });
  latestData.current = { pickup, destination, route, previewRoute, taxis };
  const previousCity = useRef(city);
  const taxiAnimations = useRef(new Map<string, TaxiAnimation>());
  const routeKeyRef = useRef(routeSignature(route));
  const routeProgress = useRef<RouteProgressState>({
    maxDistanceTraveled: 0,
    appliedPickup: null,
    appliedTrip: null,
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    let styleReady = false;
    let fallbackAttempted = false;
    const map = new MapLibreMap({
      container,
      style: OPENFREEMAP_STYLE,
      bounds: CITY_BOUNDS[city],
      fitBoundsOptions: { padding: 24 },
      attributionControl: { compact: true },
    });
    mapRef.current = map;

    const addDataLayers = () => {
      const data = latestData.current;

      map.addSource("route", {
        type: "geojson",
        data: routeData(data.route),
        lineMetrics: true,
      });
      resetRouteProgressState(routeProgress.current);
      for (const layer of ROUTE_LAYERS) {
        map.addLayer({
          id: layer.id,
          type: "line",
          source: "route",
          filter: ["==", ["get", "segment"], layer.segment],
          layout: { "line-join": "round", "line-cap": "round" },
          paint: { "line-color": layer.color, "line-width": layer.width },
        });
      }

      map.addSource("route-preview", {
        type: "geojson",
        data: previewRouteData(data.previewRoute),
      });
      map.addLayer({
        id: "route-preview-casing",
        type: "line",
        source: "route-preview",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#ffffff", "line-width": 7 },
      });
      map.addLayer({
        id: "route-preview-line",
        type: "line",
        source: "route-preview",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#1971c2",
          "line-width": 4,
          "line-dasharray": [2, 1],
        },
      });

      map.addSource("taxis", {
        type: "geojson",
        data: taxiData(data.taxis),
      });
      map.addLayer({
        id: "taxis",
        type: "circle",
        source: "taxis",
        paint: {
          "circle-radius": 6,
          "circle-color": [
            "match",
            ["get", "status"],
            "reserved",
            "#f08c00",
            "#1971c2",
          ],
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#ffffff",
        },
      });
    };

    map.on("style.load", () => {
      styleReady = true;
      addDataLayers();
    });

    map.on("error", () => {
      if (!styleReady && !fallbackAttempted) {
        fallbackAttempted = true;
        map.setStyle(VERSATILES_STYLE);
      }
    });

    map.on("load", () => {
      map.getCanvas().style.cursor = "crosshair";
    });

    map.on("click", (event: MapMouseEvent) => {
      clickRef.current([event.lngLat.lng, event.lngLat.lat]);
    });

    return () => {
      map.remove();
      if (mapRef.current === map) {
        mapRef.current = null;
      }
    };
    // The map is created once; city changes move the existing camera below.
  }, []);

  useEffect(() => {
    let frame = 0;
    const tick = (now: number) => {
      const map = mapRef.current;
      if (map && taxiAnimations.current.size > 0) {
        let changed = false;
        for (const animation of taxiAnimations.current.values()) {
          const ratio = Math.min(
            1,
            Math.max(0, (now - animation.startTime) / animation.duration),
          );
          const nextLon =
            animation.startLon +
            (animation.targetLon - animation.startLon) * ratio;
          const nextLat =
            animation.startLat +
            (animation.targetLat - animation.startLat) * ratio;
          if (
            nextLon !== animation.currentLon ||
            nextLat !== animation.currentLat
          ) {
            changed = true;
            animation.currentLon = nextLon;
            animation.currentLat = nextLat;
          }
        }
        if (changed) {
          setSourceData(
            map,
            "taxis",
            animatedTaxiData(taxiAnimations.current),
          );
        }
      }
      if (map) {
        const activeRoute = latestData.current.route;
        const activeTaxi = activeRoute
          ? taxiAnimations.current.get(activeRoute.properties.taxi_id)
          : undefined;
        if (activeRoute && activeTaxi) {
          updateRouteGradient(
            map,
            activeRoute,
            activeTaxi.currentLon,
            activeTaxi.currentLat,
            routeProgress.current,
          );
        }
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    const now = performance.now();
    const animations = taxiAnimations.current;
    const activeIds = new Set(taxis.map((taxi) => taxi.id));
    for (const id of animations.keys()) {
      if (!activeIds.has(id)) {
        animations.delete(id);
      }
    }
    for (const taxi of taxis) {
      const existing = animations.get(taxi.id);
      if (existing) {
        animations.set(taxi.id, {
          ...existing,
          startLon: existing.currentLon,
          startLat: existing.currentLat,
          targetLon: taxi.lon,
          targetLat: taxi.lat,
          status: taxi.status,
          startTime: now,
          duration: 1000,
        });
      } else {
        animations.set(taxi.id, {
          id: taxi.id,
          startLon: taxi.lon,
          startLat: taxi.lat,
          currentLon: taxi.lon,
          currentLat: taxi.lat,
          targetLon: taxi.lon,
          targetLat: taxi.lat,
          status: taxi.status,
          startTime: now,
          duration: 1000,
        });
      }
    }
    setSourceData(map, "taxis", animatedTaxiData(animations));
  }, [taxis]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    const markers: Marker[] = [];
    if (pickup) {
      markers.push(
        new Marker({
          element: createTripMarkerElement("pickup", "Pickup"),
          anchor: "bottom",
        })
          .setLngLat(pickup)
          .addTo(map),
      );
    }
    if (destination) {
      markers.push(
        new Marker({
          element: createTripMarkerElement("destination", "Destination"),
          anchor: "bottom",
        })
          .setLngLat(destination)
          .addTo(map),
      );
    }
    return () => {
      for (const marker of markers) {
        marker.remove();
      }
    };
  }, [pickup, destination]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    const signature = routeSignature(route);
    if (signature !== routeKeyRef.current) {
      routeKeyRef.current = signature;
      resetRouteProgressState(routeProgress.current);
      resetRouteGradients(map);
    }
    setSourceData(map, "route", routeData(route));
  }, [route]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    setSourceData(map, "route-preview", previewRouteData(previewRoute));
  }, [previewRoute]);

  useEffect(() => {
    if (previousCity.current === city) {
      return;
    }
    previousCity.current = city;
    mapRef.current?.fitBounds(CITY_BOUNDS[city], {
      padding: 24,
      duration: 600,
    });
  }, [city]);

  return <div ref={containerRef} className="map" />;
}
