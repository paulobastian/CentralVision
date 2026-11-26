import { useQuery } from "@tanstack/react-query";
import { api } from "./client";
import type { Camera, CameraGroup, Driver, EventItem, Health, User } from "./types";

export const keys = {
  cameras: ["cameras"] as const,
  groups: ["groups"] as const,
  drivers: ["drivers"] as const,
  users: ["users"] as const,
  events: (filters: object) => ["events", filters] as const,
  eventsSummary: ["events", "summary"] as const,
  health: ["health"] as const,
};

export const useCameras = () =>
  useQuery({ queryKey: keys.cameras, queryFn: () => api.get<Camera[]>("/api/cameras"), refetchInterval: 60_000, staleTime: 10_000 });

export const useGroups = () => useQuery({ queryKey: keys.groups, queryFn: () => api.get<CameraGroup[]>("/api/groups"), staleTime: 60_000 });

export const useDrivers = () => useQuery({ queryKey: keys.drivers, queryFn: () => api.get<Driver[]>("/api/cameras/drivers"), staleTime: Infinity });

export const useUsers = (enabled = true) => useQuery({ queryKey: keys.users, queryFn: () => api.get<User[]>("/api/users"), enabled });

export type EventFilters = { cameraId?: string; type?: string; severity?: string; acknowledged?: string; from?: string; to?: string; limit?: number; offset?: number };

export const useEvents = (filters: EventFilters) =>
  useQuery({
    queryKey: keys.events(filters),
    queryFn: () => api.get<{ total: number; items: EventItem[] }>("/api/events", filters),
    placeholderData: (prev) => prev,
  });

export const useEventsSummary = () =>
  useQuery({
    queryKey: keys.eventsSummary,
    queryFn: () => api.get<{ unacknowledged: number; byType: { type: string; severity: string; total: number }[] }>("/api/events/summary"),
    refetchInterval: 60_000,
  });

export const useHealth = () => useQuery({ queryKey: keys.health, queryFn: () => api.get<Health>("/api/health"), refetchInterval: 30_000 });
