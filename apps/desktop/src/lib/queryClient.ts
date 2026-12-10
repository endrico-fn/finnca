import { QueryClient } from "@tanstack/react-query";

/** Shared TanStack Query client tuned for local Tauri IPC commands. */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
    mutations: {
      retry: false,
    },
  },
});
