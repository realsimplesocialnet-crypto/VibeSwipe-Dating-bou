import type { GetDiscoverProfilesParams } from "@workspace/api-client-react";
import type { GeoOption } from "./geo-data";

export type DiscoveryFilters = {
  ageMin: number;
  ageMax: number;
  gender: string | undefined;
  country: GeoOption | null;
  state: GeoOption | null;
  city: string;
  includePassed: boolean;
};

export function validDiscoveryAges(min: number, max: number): boolean {
  return Number.isInteger(min) && Number.isInteger(max) && min >= 18 && max <= 120 && min <= max;
}

export const DISCOVERY_AGE_MIN = 18;
export const DISCOVERY_AGE_MAX = 120;
export const DISCOVERY_DISTANCE_MAX = 500;

export function relaxedDiscoveryFilters(filters: DiscoveryFilters): DiscoveryFilters {
  return {
    ...filters,
    ageMin: Math.max(DISCOVERY_AGE_MIN, filters.ageMin - 10),
    ageMax: Math.min(DISCOVERY_AGE_MAX, filters.ageMax + 10),
    country: null,
    state: null,
    city: "",
    includePassed: false,
  };
}

export function discoveryFiltersAreWider(before: DiscoveryFilters, after: DiscoveryFilters): boolean {
  return after.ageMin < before.ageMin
    || after.ageMax > before.ageMax
    || Boolean(before.country || before.state || before.city.trim());
}

export type SavedDiscoveryPreferences = {
  ageMin: number;
  ageMax: number;
  gender: string;
  distanceKm: number;
  discoveryLocation?: {
    scope: "city" | "state" | "country" | "radius";
    country: string | null;
    state: string | null;
    city: string | null;
    radiusKm: number | null;
  };
};

function widerDistance(kilometers: number): number {
  return Math.min(DISCOVERY_DISTANCE_MAX, Math.max(kilometers + 40, Math.ceil(kilometers * 1.5)));
}

/** Widen saved age and distance. Returns null when they are already as wide as the product allows. */
export function relaxedDiscoveryPreferences(preferences: SavedDiscoveryPreferences): SavedDiscoveryPreferences | null {
  const ageMin = Math.max(DISCOVERY_AGE_MIN, preferences.ageMin - 10);
  const ageMax = Math.min(DISCOVERY_AGE_MAX, preferences.ageMax + 10);
  const distanceKm = widerDistance(preferences.distanceKm);
  const location = preferences.discoveryLocation;
  let discoveryLocation = location;
  if (location?.scope === "city" && location.state) {
    discoveryLocation = { ...location, scope: "state", city: null, radiusKm: null };
  } else if (location?.scope === "state") {
    discoveryLocation = { ...location, scope: "country", state: null, city: null, radiusKm: null };
  } else if (location?.scope === "radius") {
    const radiusKm = widerDistance(location.radiusKm ?? preferences.distanceKm);
    discoveryLocation = { ...location, radiusKm };
  }
  const unchanged = ageMin === preferences.ageMin
    && ageMax === preferences.ageMax
    && distanceKm === preferences.distanceKm
    && JSON.stringify(discoveryLocation ?? null) === JSON.stringify(location ?? null);
  if (unchanged) return null;
  return { ...preferences, ageMin, ageMax, distanceKm, ...(discoveryLocation ? { discoveryLocation } : {}) };
}

export function clearDiscoveryLocation(filters: DiscoveryFilters): DiscoveryFilters {
  return {
    ...filters,
    country: null,
    state: null,
    city: "",
    includePassed: false,
  };
}

export function discoveryFilterParams(filters: DiscoveryFilters | null): GetDiscoverProfilesParams {
  // An untouched feed uses the member's saved preferences on the server.
  if (!filters) return {};
  return {
    ageMin: filters.ageMin,
    ageMax: filters.ageMax,
    ...(filters.gender ? { gender: filters.gender } : {}),
    ...(filters.country ? {
      country: filters.country.name,
      ...(filters.state ? { state: filters.state.name } : {}),
      ...(filters.city.trim() ? { city: filters.city.trim() } : {}),
      ...(filters.includePassed ? { includePassed: "true" as const } : {}),
    } : {}),
  };
}
