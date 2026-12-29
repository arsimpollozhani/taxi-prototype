import { MantineProvider } from "@mantine/core";
import "@mantine/core/styles.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { StatusPage } from "./StatusPage";
import "./styles.css";

const path = window.location.pathname.replace(/\/+$/, "");
const isStatusPage = path === "/status";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MantineProvider>
      <QueryClientProvider client={queryClient}>
        {isStatusPage ? <StatusPage /> : <App />}
      </QueryClientProvider>
    </MantineProvider>
  </StrictMode>,
);
