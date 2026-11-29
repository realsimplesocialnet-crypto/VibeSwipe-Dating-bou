import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  discoveryFiltersAreWider,
  relaxedDiscoveryFilters,
  relaxedDiscoveryPreferences,
  type DiscoveryFilters,
} from "../src/lib/discovery-filters.ts";

const filters: DiscoveryFilters = {
  ageMin: 25,
  ageMax: 35,
  gender: "Everyone",
  country: { code: "NG", name: "Nigeria" },
  state: { code: "LA", name: "Lagos" },
  city: "Ikeja",
  includePassed: true,
};

describe("widen search", () => {
  test("relaxes age and drops a tight location", () => {
    const relaxed = relaxedDiscoveryFilters(filters);
    assert.equal(relaxed.ageMin, 18);
    assert.equal(relaxed.ageMax, 45);
    assert.equal(relaxed.country, null);
    assert.equal(relaxed.city, "");
    assert.equal(discoveryFiltersAreWider(filters, relaxed), true);
    assert.equal(discoveryFiltersAreWider(relaxed, relaxedDiscoveryFilters(relaxed)), true);
  });

  test("opens filters when age and distance are already as wide as they can be", () => {
    const widest = relaxedDiscoveryPreferences({
      ageMin: 18,
      ageMax: 120,
      gender: "Everyone",
      distanceKm: 500,
      discoveryLocation: {
        scope: "country",
        country: "Nigeria",
        state: null,
        city: null,
        radiusKm: null,
      },
    });
    assert.equal(widest, null);
    const city = relaxedDiscoveryPreferences({
      ageMin: 22,
      ageMax: 35,
      gender: "Everyone",
      distanceKm: 50,
      discoveryLocation: {
        scope: "city",
        country: "Nigeria",
        state: "Lagos",
        city: "Ikeja",
        radiusKm: null,
      },
    });
    assert.equal(city?.discoveryLocation?.scope, "state");
    assert.equal(city?.discoveryLocation?.city, null);
    assert.ok((city?.distanceKm ?? 0) > 50);
    assert.ok((city?.ageMax ?? 0) > 35);
  });
});
