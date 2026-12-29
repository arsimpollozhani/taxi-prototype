import {
  Map as MapLibreMap,
  setWorkerUrl,
  type GeoJSONSource,
  type MapMouseEvent,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { useEffect, useRef } from "react";
import type { Feature, FeatureCollection, GeoJSON, Point } from "geojson";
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

function tripPointData(
  pickup: LngLat | null,
  destination: LngLat | null,
): FeatureCollection<Point> {
  const features: Feature<Point>[] = [];
  if (pickup) {
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: pickup },
      properties: { kind: "pickup" },
    });
  }
  if (destination) {
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: destination },
      properties: { kind: "destination" },
    });
  }
  return { type: "FeatureCollection", features };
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
        data:
          data.route ??
          ({ type: "FeatureCollection", features: [] } satisfies FeatureCollection),
      });
      map.addLayer({
        id: "route-casing",
        type: "line",
        source: "route",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#ffffff", "line-width": 8 },
      });
      map.addLayer({
        id: "route-line",
        type: "line",
        source: "route",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#1971c2", "line-width": 5 },
      });

      map.addSource("trip-points", {
        type: "geojson",
        data: tripPointData(data.pickup, data.destination),
      });
      map.addLayer({
        id: "trip-points",
        type: "circle",
        source: "trip-points",
        paint: {
          "circle-radius": 8,
          "circle-color": [
            "match",
            ["get", "kind"],
            "pickup",
            "#2f9e44",
            "#e03131",
          ],
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff",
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
    const map = mapRef.current;
    if (!map) {
      return;
    }
    setSourceData(map, "taxis", taxiData(taxis));
  }, [taxis]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    setSourceData(
      map,
      "trip-points",
      tripPointData(pickup, destination),
    );
  }, [pickup, destination]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    setSourceData(
      map,
      "route",
      route ??
        ({ type: "FeatureCollection", features: [] } satisfies FeatureCollection),
    );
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
