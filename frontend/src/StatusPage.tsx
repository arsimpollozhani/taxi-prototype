import {
  Badge,
  Button,
  Container,
  Grid,
  Group,
  Paper,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import {
  CITIES,
  getFleetHealth,
  getOsrmHealth,
  getRides,
  getTaxis,
  getTripHealth,
  type City,
  type RideStatus,
  type Taxi,
} from "./api";

const DEMO_PASSENGER_IDS = ["p-skopje-1", "p-ohrid-1"];
const RIDE_STATUSES: RideStatus[] = ["assigned", "no_driver", "cancelled"];
const STATUS_COLORS: Record<RideStatus, string> = {
  assigned: "green",
  no_driver: "orange",
  cancelled: "gray",
};

function healthColor(
  isLoading: boolean,
  isError: boolean,
): "green" | "red" | "gray" {
  if (isLoading) {
    return "gray";
  }
  return isError ? "red" : "green";
}

function healthLabel(isLoading: boolean, isError: boolean): string {
  if (isLoading) {
    return "checking…";
  }
  return isError ? "unavailable" : "online";
}

export function StatusPage() {
  const tripHealth = useQuery({
    queryKey: ["status", "trip"],
    queryFn: getTripHealth,
    refetchInterval: 2000,
    retry: false,
  });
  const fleetHealth = useQuery({
    queryKey: ["status", "fleet"],
    queryFn: getFleetHealth,
    refetchInterval: 2000,
    retry: false,
  });
  const osrmHealth = useQuery({
    queryKey: ["status", "osrm"],
    queryFn: getOsrmHealth,
    refetchInterval: 2000,
    retry: false,
  });
  const taxisQuery = useQuery({
    queryKey: ["status", "taxis"],
    queryFn: async (): Promise<Record<City, Taxi[]>> => {
      const [skopje, ohrid] = await Promise.all([
        getTaxis("Skopje"),
        getTaxis("Ohrid"),
      ]);
      return { Skopje: skopje, Ohrid: ohrid };
    },
    refetchInterval: 2000,
    retry: false,
  });
  const ridesQuery = useQuery({
    queryKey: ["status", "rides"],
    queryFn: async () => {
      const rideLists = await Promise.all(
        DEMO_PASSENGER_IDS.map((passengerId) => getRides(passengerId)),
      );
      return rideLists.flat();
    },
    refetchInterval: 2000,
    retry: false,
  });

  const services = [
    { name: "Frontend", isLoading: false, isError: false },
    {
      name: "Trip",
      isLoading: tripHealth.isLoading,
      isError: tripHealth.isError,
    },
    {
      name: "Fleet",
      isLoading: fleetHealth.isLoading,
      isError: fleetHealth.isError,
    },
    {
      name: "OSRM",
      isLoading: osrmHealth.isLoading,
      isError: osrmHealth.isError,
    },
  ];

  const rideCounts = RIDE_STATUSES.map((status) => ({
    status,
    count:
      ridesQuery.data?.filter((ride) => ride.status === status).length ?? 0,
  }));
  const updatedAt = Math.max(
    tripHealth.dataUpdatedAt,
    fleetHealth.dataUpdatedAt,
    osrmHealth.dataUpdatedAt,
    taxisQuery.dataUpdatedAt,
    ridesQuery.dataUpdatedAt,
  );

  return (
    <Container size="lg" py="md">
      <Stack gap="md">
        <Group justify="space-between" align="center">
          <Title order={2}>Taxi prototype status</Title>
          <Button component="a" href="/" variant="default">
            Back to map
          </Button>
        </Group>

        <Text size="sm" c="dimmed">
          Auto-refreshes every 2 seconds
          {updatedAt > 0
            ? ` · last response ${new Date(updatedAt).toLocaleTimeString()}`
            : ""}
        </Text>

        <Grid gap="md">
          {services.map((service) => (
            <Grid.Col key={service.name} span={{ base: 6, sm: 3 }}>
              <Paper withBorder p="md" radius="md">
                <Text size="xs" c="dimmed" tt="uppercase" fw={600}>
                  {service.name}
                </Text>
                <Badge
                  mt={6}
                  color={healthColor(service.isLoading, service.isError)}
                  variant="light"
                >
                  {healthLabel(service.isLoading, service.isError)}
                </Badge>
              </Paper>
            </Grid.Col>
          ))}
        </Grid>

        <Grid gap="md">
          <Grid.Col span={{ base: 12, md: 6 }}>
            <Paper withBorder p="md" radius="md">
              <Text fw={600} mb="sm">
                Fleet telemetry
              </Text>
              {taxisQuery.isError ? (
                <Text size="sm" c="red">
                  Fleet data unavailable.
                </Text>
              ) : (
                <Table striped withRowBorders={false}>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>City</Table.Th>
                      <Table.Th>Taxis</Table.Th>
                      <Table.Th>Free</Table.Th>
                      <Table.Th>Reserved</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {CITIES.map((city) => {
                      const taxis = taxisQuery.data?.[city] ?? [];
                      return (
                        <Table.Tr key={city}>
                          <Table.Td>{city}</Table.Td>
                          <Table.Td>{taxis.length}</Table.Td>
                          <Table.Td>
                            {taxis.filter((taxi) => taxi.status === "free")
                              .length}
                          </Table.Td>
                          <Table.Td>
                            {taxis.filter((taxi) => taxi.status === "reserved")
                              .length}
                          </Table.Td>
                        </Table.Tr>
                      );
                    })}
                  </Table.Tbody>
                </Table>
              )}
            </Paper>
          </Grid.Col>

          <Grid.Col span={{ base: 12, md: 6 }}>
            <Paper withBorder p="md" radius="md">
              <Text fw={600} mb="sm">
                Ride telemetry
              </Text>
              {ridesQuery.isError ? (
                <Text size="sm" c="red">
                  Trip data unavailable.
                </Text>
              ) : (
                <Stack gap="sm">
                  <Group gap="sm">
                    {rideCounts.map((item) => (
                      <Badge
                        key={item.status}
                        color={STATUS_COLORS[item.status]}
                        variant="light"
                      >
                        {item.status}: {item.count}
                      </Badge>
                    ))}
                  </Group>
                  <Text size="xs" c="dimmed">
                    Counts use the two seeded demo passengers (
                    {DEMO_PASSENGER_IDS.join(", ")}).
                  </Text>
                </Stack>
              )}
            </Paper>
          </Grid.Col>
        </Grid>
      </Stack>
    </Container>
  );
}
