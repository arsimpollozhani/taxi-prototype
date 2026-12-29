import {
  Map as MapLibreMap,
  Marker,
  setWorkerUrl,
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
  taxis,
  onMapClick,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const clickRef = useRef(onMapClick);
  clickRef.current = onMapClick;
  const latestData = useRef({ pickup, destination, route, taxis });
  latestData.current = { pickup, destination, route, taxis };
  const previousCity = useRef(city);
  const taxiAnimations = useRef(new Map<string, TaxiAnimation>());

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
      });
      map.addLayer({
        id: "route-casing",
        type: "line",
        source: "route",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#ffffff", "line-width": 8 },
      });
      map.addLayer({
        id: "route-pickup-line",
        type: "line",
        source: "route",
        filter: ["==", ["get", "segment"], "pickup"],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#f08c00", "line-width": 5 },
      });
      map.addLayer({
        id: "route-trip-line",
        type: "line",
        source: "route",
        filter: ["==", ["get", "segment"], "trip"],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#7048e8", "line-width": 5 },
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
    setSourceData(map, "route", routeData(route));
  }, [route]);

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
