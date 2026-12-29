import type { Feature, LineString } from "geojson";

export const CITIES = ["Skopje", "Ohrid"] as const;
export type City = (typeof CITIES)[number];

export type LngLat = [number, number];

// Same bounds the Trip service uses to validate that a ride stays within one city.
export const CITY_BOUNDS: Record<
  City,
  [[number, number], [number, number]]
> = {
  Skopje: [
    [21.3, 41.9],
    [21.6, 42.1],
  ],
  Ohrid: [
    [20.65, 40.98],
    [20.95, 41.25],
  ],
};

const PASSENGER_STORAGE_KEY = "taxi.passengerId";
const HARDCODED_PASSENGER_ID = "p-skopje-1";

export function getPassengerId(): string {
  const stored = window.localStorage.getItem(PASSENGER_STORAGE_KEY);
  if (stored) {
    return stored;
  }
  window.localStorage.setItem(PASSENGER_STORAGE_KEY, HARDCODED_PASSENGER_ID);
  return HARDCODED_PASSENGER_ID;
}

export type RideStatus = "assigned" | "no_driver" | "cancelled";

export interface RejectedAttempt {
  taxi_id: string;
  reason: string;
}

export interface RouteProperties {
  taxi_id: string;
  distance_meters: number | null;
  duration_seconds: number | null;
  pickup_geometry?: LineString;
  trip_geometry?: LineString;
}

export type RouteFeature = Feature<LineString, RouteProperties>;

export interface Ride {
  id: string;
  passenger_id: string;
  city: City;
  pickup_lat: number;
  pickup_lon: number;
  dropoff_lat: number;
  dropoff_lon: number;
  status: RideStatus;
  taxi_id: string | null;
  pickup_eta_seconds: number | null;
  trip_duration_seconds: number | null;
  route: RouteFeature | null;
  rejected_attempts: RejectedAttempt[];
  created_at: string;
  updated_at: string;
}

export interface Taxi {
  id: string;
  city: City;
  lat: number;
  lon: number;
  status: "free" | "reserved";
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = "ApiError";
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function errorDetail(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  if (isRecord(body) && typeof body.detail === "string") {
    return body.detail;
  }
  if (isRecord(body) && Array.isArray(body.detail)) {
    const messages = body.detail
      .map((item) =>
        isRecord(item) && typeof item.msg === "string" ? item.msg : "",
      )
      .filter(Boolean);
    if (messages.length > 0) {
      return messages.join("; ");
    }
  }
  return `Request failed with HTTP ${response.status}`;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new ApiError(response.status, await errorDetail(response));
  }
  return (await response.json()) as T;
}

export interface HealthStatus {
  status: string;
}

export function getRides(passengerId: string): Promise<Ride[]> {
  return request<Ride[]>(
    `/api/trip/passengers/${encodeURIComponent(passengerId)}/rides`,
  );
}

export function getTripHealth(): Promise<HealthStatus> {
  return request<HealthStatus>("/api/trip/health");
}

export function getFleetHealth(): Promise<HealthStatus> {
  return request<HealthStatus>("/api/fleet/health");
}

export function getOsrmHealth(): Promise<HealthStatus> {
  return request<HealthStatus>("/api/fleet/osrm/health");
}

export function getTaxis(city: City): Promise<Taxi[]> {
  const query = new URLSearchParams({ city });
  return request<Taxi[]>(`/api/fleet/taxis?${query.toString()}`);
}

export function createRide(
  passengerId: string,
  city: City,
  pickup: LngLat,
  destination: LngLat,
): Promise<Ride> {
  return request<Ride>("/api/trip/rides", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      passenger_id: passengerId,
      city,
      pickup_lat: pickup[1],
      pickup_lon: pickup[0],
      dropoff_lat: destination[1],
      dropoff_lon: destination[0],
    }),
  });
}

export function getRoutePreview(
  pickup: LngLat,
  destination: LngLat,
): Promise<Feature<LineString>> {
  return request<Feature<LineString>>("/api/fleet/route-preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pickup_lat: pickup[1],
      pickup_lon: pickup[0],
      dropoff_lat: destination[1],
      dropoff_lon: destination[0],
    }),
  });
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return "Unexpected error";
}
