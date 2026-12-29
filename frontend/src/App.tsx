import {
  Alert,
  Badge,
  Button,
  Container,
  Grid,
  Group,
  Paper,
  ScrollArea,
  SegmentedControl,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  CITIES,
  createRide,
  errorMessage,
  getPassengerId,
  getRides,
  getRoutePreview,
  getTaxis,
  type City,
  type LngLat,
  type Ride,
  type RideStatus,
  type Taxi,
} from "./api";
import { MapView } from "./MapView";

const NO_TAXIS: Taxi[] = [];

const STATUS_COLORS: Record<RideStatus, "green" | "orange" | "gray"> = {
  assigned: "green",
  no_driver: "orange",
  cancelled: "gray",
};

interface RideRequest {
  city: City;
  pickup: LngLat;
  destination: LngLat;
}

function metersBetween(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const earthRadius = 6_371_000;
  const deltaLat = toRadians(lat2 - lat1);
  const deltaLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(deltaLon / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.sqrt(a));
}

function formatDuration(seconds: number | null): string {
  if (seconds === null) {
    return "—";
  }
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return minutes > 0 ? `${minutes}m ${remainder}s` : `${remainder}s`;
}

function statusHint(
  pickup: LngLat | null,
  destination: LngLat | null,
): string {
  if (pickup === null) {
    return "Click the map to set the pickup point.";
  }
  if (destination === null) {
    return "Click the map again to set the destination.";
  }
  return "Pickup and destination selected. Request the ride, or clear the points to start over.";
}

export function App() {
  const queryClient = useQueryClient();
  const passengerId = useMemo(() => getPassengerId(), []);
  const [city, setCity] = useState<City>("Skopje");
  const [pickup, setPickup] = useState<LngLat | null>(null);
  const [destination, setDestination] = useState<LngLat | null>(null);
  const [submittedRide, setSubmittedRide] = useState<Ride | null>(null);
  const [alertDismissed, setAlertDismissed] = useState(false);
  const [taxiUnavailable, setTaxiUnavailable] = useState(false);
  const [arrivedRideIds, setArrivedRideIds] = useState<Set<string>>(
    () => new Set(),
  );
  const lastActiveTaxiPosition = useRef<{
    taxiId: string;
    lat: number;
    lon: number;
  } | null>(null);

  const ridesQuery = useQuery({
    queryKey: ["rides", passengerId],
    queryFn: () => getRides(passengerId),
    refetchInterval: 1000,
    retry: 1,
  });

  const taxisQuery = useQuery({
    queryKey: ["taxis", city],
    queryFn: () => getTaxis(city),
    refetchInterval: 1000,
    retry: false,
  });

  const previewRouteQuery = useQuery({
    queryKey: ["route-preview", city, pickup, destination],
    queryFn: () => {
      if (!pickup || !destination) {
        throw new Error("Pickup and destination are required");
      }
      return getRoutePreview(pickup, destination);
    },
    enabled: pickup !== null && destination !== null,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const rideMutation = useMutation({
    mutationFn: (request: RideRequest) =>
      createRide(
        passengerId,
        request.city,
        request.pickup,
        request.destination,
      ),
    onMutate: () => {
      setAlertDismissed(false);
    },
    onSuccess: (ride) => {
      setSubmittedRide(ride);
      setPickup(null);
      setDestination(null);
      void queryClient.invalidateQueries({ queryKey: ["rides", passengerId] });
    },
  });

  const resetRideMutation = rideMutation.reset;

  const rides = useMemo(() => {
    const fetched = ridesQuery.data ?? [];
    if (!submittedRide || fetched.some((ride) => ride.id === submittedRide.id)) {
      return fetched;
    }
    return [submittedRide, ...fetched].sort(
      (left, right) =>
        Date.parse(right.created_at) - Date.parse(left.created_at),
    );
  }, [ridesQuery.data, submittedRide]);

  const activeRide = rides.find((ride) => ride.status === "assigned") ?? null;
  const activeRideTaxi =
    activeRide?.city === city && activeRide.taxi_id
      ? taxisQuery.data?.find((taxi) => taxi.id === activeRide.taxi_id)
      : undefined;
  const activeRideArrived = activeRide
    ? arrivedRideIds.has(activeRide.id) ||
      (activeRideTaxi?.status === "free" &&
        Date.now() - Date.parse(activeRide.updated_at) > 5_000)
    : false;
  const visibleRoute =
    activeRide?.city === city &&
    !activeRideArrived &&
    activeRide.route?.geometry.type === "LineString"
      ? activeRide.route
      : null;
  const previewRoute =
    pickup &&
    destination &&
    previewRouteQuery.data?.geometry.type === "LineString"
      ? previewRouteQuery.data
      : null;
  const displayPickup: LngLat | null =
    pickup ??
    (activeRide?.city === city && !activeRideArrived
      ? [activeRide.pickup_lon, activeRide.pickup_lat]
      : null);
  const displayDestination: LngLat | null =
    destination ??
    (activeRide?.city === city && !activeRideArrived
      ? [activeRide.dropoff_lon, activeRide.dropoff_lat]
      : null);

  useEffect(() => {
    if (!activeRide || activeRide.city !== city) {
      lastActiveTaxiPosition.current = null;
      return;
    }
    if (!activeRideTaxi || arrivedRideIds.has(activeRide.id)) {
      return;
    }

    const routeEnd =
      activeRide.route?.properties.trip_geometry?.coordinates.at(-1) ??
      activeRide.route?.geometry.coordinates.at(-1);
    const destinationLat = routeEnd?.[1] ?? activeRide.dropoff_lat;
    const destinationLon = routeEnd?.[0] ?? activeRide.dropoff_lon;
    const distanceToEnd = metersBetween(
      activeRideTaxi.lat,
      activeRideTaxi.lon,
      destinationLat,
      destinationLon,
    );

    const previous = lastActiveTaxiPosition.current;
    const stationary =
      previous !== null &&
      previous.taxiId === activeRideTaxi.id &&
      metersBetween(
        previous.lat,
        previous.lon,
        activeRideTaxi.lat,
        activeRideTaxi.lon,
      ) <= 1;
    lastActiveTaxiPosition.current = {
      taxiId: activeRideTaxi.id,
      lat: activeRideTaxi.lat,
      lon: activeRideTaxi.lon,
    };

    const stoppedAtDestination = distanceToEnd <= 5 && stationary;
    const releasedAtDestination =
      activeRideTaxi.status === "free" && distanceToEnd <= 35;

    if (stoppedAtDestination || releasedAtDestination) {
      setArrivedRideIds((previousArrived) => {
        if (previousArrived.has(activeRide.id)) {
          return previousArrived;
        }
        const next = new Set(previousArrived);
        next.add(activeRide.id);
        return next;
      });
    }
  }, [activeRide, activeRideTaxi, arrivedRideIds, city]);

  const fleetReturned503 =
    rideMutation.error instanceof ApiError && rideMutation.error.status === 503;
  const fleetDown = fleetReturned503 || taxiUnavailable;
  const showFleetAlert = fleetDown && !alertDismissed;
  const requestError =
    rideMutation.error && !fleetReturned503
      ? errorMessage(rideMutation.error)
      : null;

  useEffect(() => {
    if (!fleetDown) {
      setAlertDismissed(false);
    }
  }, [fleetDown]);

  useEffect(() => {
    if (taxisQuery.isError) {
      // Keep the banner steady while the next poll is in flight.
      setTaxiUnavailable(true);
    } else if (taxisQuery.isSuccess && taxiUnavailable) {
      setTaxiUnavailable(false);
      // Clear the earlier POST 503 once Fleet is visibly polling again.
      resetRideMutation();
    }
  }, [
    taxisQuery.isError,
    taxisQuery.isSuccess,
    taxiUnavailable,
    resetRideMutation,
  ]);

  function handleCityChange(value: string) {
    if (!CITIES.includes(value as City)) {
      return;
    }
    setCity(value as City);
    setPickup(null);
    setDestination(null);
    rideMutation.reset();
  }

  function handleMapClick(point: LngLat) {
    if (pickup === null) {
      setPickup(point);
    } else if (destination === null) {
      setDestination(point);
    }
  }

  function clearPoints() {
    setPickup(null);
    setDestination(null);
  }

  function requestRide() {
    if (pickup === null || destination === null) {
      return;
    }
    rideMutation.mutate({ city, pickup, destination });
  }

  return (
    <Container size="xl" py="md">
      <Stack gap="md">
        <Title order={2}>Taxi prototype</Title>

        <Group align="center" gap="sm" wrap="wrap">
          <SegmentedControl
            value={city}
            onChange={handleCityChange}
            data={[...CITIES]}
            disabled={rideMutation.isPending}
            aria-label="City"
          />
          <Button
            variant="default"
            onClick={clearPoints}
            disabled={pickup === null && destination === null}
          >
            Clear points
          </Button>
          <Button
            onClick={requestRide}
            disabled={pickup === null || destination === null}
            loading={rideMutation.isPending}
          >
            Request Ride
          </Button>
          <Button component="a" href="/status" variant="subtle">
            Status
          </Button>
        </Group>

        <Text size="sm" c="dimmed">
          {statusHint(pickup, destination)}
        </Text>

        {showFleetAlert && (
          <Alert
            color="red"
            title="Fleet stopped"
            withCloseButton
            onClose={() => setAlertDismissed(true)}
          >
            {fleetReturned503
              ? "Trip returned HTTP 503 because the Fleet service is unavailable. "
              : "The Fleet service is unavailable. "}
            Ride requests are paused, but your ride history below is still
            available.
          </Alert>
        )}

        {requestError !== null && (
          <Alert color="red" title="Ride request failed">
            {requestError}
          </Alert>
        )}

        {ridesQuery.isError && (
          <Alert color="yellow" title="Ride history refresh failed">
            {errorMessage(ridesQuery.error)}
          </Alert>
        )}

        <Grid gap="md">
          <Grid.Col span={{ base: 12, lg: 8 }}>
            <Paper withBorder radius="md" style={{ overflow: "hidden" }}>
              <MapView
                city={city}
                pickup={displayPickup}
                destination={displayDestination}
                route={visibleRoute}
                previewRoute={previewRoute}
                taxis={taxisQuery.data ?? NO_TAXIS}
                onMapClick={handleMapClick}
              />
            </Paper>
          </Grid.Col>

          <Grid.Col span={{ base: 12, lg: 4 }}>
            <Stack gap="md">
              <Paper withBorder p="sm" radius="md">
                <Text fw={600} mb={4}>
                  Active ride
                </Text>
                {activeRide ? (
                  <>
                    <Text size="sm">
                      {activeRide.city} · taxi {activeRide.taxi_id ?? "—"}
                    </Text>
                    <Text size="sm">
                      Pickup ETA {formatDuration(activeRide.pickup_eta_seconds)}
                      {" · "}
                      Trip {formatDuration(activeRide.trip_duration_seconds)}
                    </Text>
                    {activeRide.city !== city && (
                      <Text size="xs" c="dimmed" mt={4}>
                        Select {activeRide.city} to show this ride on the map.
                      </Text>
                    )}
                  </>
                ) : (
                  <Text size="sm" c="dimmed">
                    No active ride.
                  </Text>
                )}
              </Paper>

              <Paper withBorder p="sm" radius="md">
                <Text fw={600} mb="xs">
                  Ride history
                </Text>
                {ridesQuery.isLoading ? (
                  <Text size="sm" c="dimmed">
                    Loading…
                  </Text>
                ) : rides.length === 0 ? (
                  <Text size="sm" c="dimmed">
                    No rides yet.
                  </Text>
                ) : (
                  <ScrollArea.Autosize mah={340} type="auto">
                    <Stack gap="xs">
                      {rides.map((ride) => (
                        <Paper key={ride.id} withBorder p="xs" radius="sm">
                          <Group justify="space-between" gap="xs">
                            <Text size="sm" fw={500}>
                              {ride.city}
                            </Text>
                            <Badge
                              size="sm"
                              variant="light"
                              color={STATUS_COLORS[ride.status]}
                            >
                              {ride.status}
                            </Badge>
                          </Group>
                          <Text size="xs" c="dimmed">
                            {new Date(ride.created_at).toLocaleString()}
                            {ride.taxi_id ? ` · ${ride.taxi_id}` : ""}
                          </Text>
                          {ride.status === "assigned" && (
                            <Text size="xs">
                              Pickup ETA{" "}
                              {formatDuration(ride.pickup_eta_seconds)} · Trip{" "}
                              {formatDuration(ride.trip_duration_seconds)}
                            </Text>
                          )}
                        </Paper>
                      ))}
                    </Stack>
                  </ScrollArea.Autosize>
                )}
              </Paper>
            </Stack>
          </Grid.Col>
        </Grid>
      </Stack>
    </Container>
  );
}
