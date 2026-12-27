import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type PriceUnit = 'PER_ITEM' | 'PER_PERSON' | 'PER_TICKET' | 'PER_VISIT' | 'PER_NIGHT';
export type PriceStatus = 'UNKNOWN' | 'FREE' | 'VERIFIED';

export interface GoldenGeoUnit {
  geographic_unit_id: string;
  unit_type: 'COUNTRY' | 'PROVINCE' | 'WARD';
  parent_id?: string;
  code: string;
  name_vi: string;
  name_en: string;
  aliases?: string[];
  status: string;
}

export interface GoldenSameNamePlace {
  place_id: string;
  name_vi: string;
  province_id: string;
  province_name: string;
  address: string;
}

export interface GoldenDestination {
  destination_id: string;
  name_vi: string;
  covers_entire_province: boolean;
  geographic_unit_ids: string[];
}

export interface GoldenPricingEntry {
  case_id?: string;
  kind?: string;
  place_id?: string;
  offering_id?: string;
  item_type?: string;
  name_vi?: string;
  status?: string;
  is_primary?: boolean;
  price_min: number | null;
  price_max: number | null;
  currency: string;
  price_unit: PriceUnit | null;
  price_status: PriceStatus;
  price_source_url: string | null;
  price_source_note: string | null;
  price_verified_at: string | null;
}

export interface GoldenFestivalCase {
  case_id: string;
  offering_id: string;
  schedule_id: string;
  place_id: string;
  item_type: 'EVENT';
  name_vi: string;
  destination_ids: string[];
  starts_at: string;
  ends_at: string;
  status: string;
  verification_status: 'CONFIRMED' | 'NEEDS_VERIFICATION';
  source_url: string;
  verified_at: string;
  expected_overlap_an_giang_leg: boolean;
}

export interface Plan02GoldenFixture {
  schema_version: number;
  description: string;
  rules: {
    parity_rule: string;
    geo: Record<string, unknown>;
    pricing: {
      currency: string;
      units: PriceUnit[];
      statuses: PriceStatus[];
      source_and_verified_at_required_for: PriceStatus[];
      source_fields: string[];
      primary_offering_rule: string;
      filter_mode: string;
      filter_formula: string;
    };
    festivals: Record<string, unknown>;
    migrations: {
      catalog: string[];
      intelligence: string[];
      trip: string[];
      identity: string[];
    };
  };
  geo: {
    country: GoldenGeoUnit;
    provinces: GoldenGeoUnit[];
    hanoi_sample_wards: GoldenGeoUnit[];
    hcm_wards: GoldenGeoUnit[];
    hcm_all_unit_ids: string[];
    boundary_id_sets: Record<string, string[]>;
    same_name_places: GoldenSameNamePlace[];
    destinations: GoldenDestination[];
    destination_aliases: { destination_id: string; alias: string }[];
    place_in_two_destinations: {
      place_id: string;
      name_vi: string;
      geographic_unit_id: string;
      destination_ids: string[];
    };
  };
  pricing: {
    cases: GoldenPricingEntry[];
    multi_offering_place: {
      place_id: string;
      name_vi: string;
      offerings: GoldenPricingEntry[];
      cross_join_probe: {
        price_unit: PriceUnit;
        min_price: number;
        max_price: number;
        expected_match: boolean;
      };
    };
  };
  trip_and_festivals: {
    trip: {
      trip_id: string;
      name: string;
      start_date: string;
      end_date: string;
      timezone: string;
      legs: {
        leg_id: string;
        destination_id: string;
        destination_name: string;
        start_date: string;
        end_date: string;
      }[];
    };
    an_giang_leg_window: {
      starts_at: string;
      ends_at: string;
    };
    an_giang_festivals: GoldenFestivalCase[];
  };
}

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
export const PLAN02_GOLDEN_PATH = resolve(SCRIPT_DIR, '../../backend/contracts/fixtures/plan02-golden.json');

export function loadPlan02Golden(): Plan02GoldenFixture {
  return JSON.parse(readFileSync(PLAN02_GOLDEN_PATH, 'utf8')) as Plan02GoldenFixture;
}

export function assertSameIdSet(expected: Iterable<string>, actual: Iterable<string>, label = 'id set'): void {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  assert.deepEqual(
    [...actualSet].sort(),
    [...expectedSet].sort(),
    `${label} mismatch`,
  );
}

export function matchesPriceOverlap(
  entry: GoldenPricingEntry,
  params: { minPrice?: number; maxPrice?: number; unit: PriceUnit; currency?: string },
): boolean {
  if (entry.price_status !== 'VERIFIED' && entry.price_status !== 'FREE') return false;
  if (entry.currency !== (params.currency ?? 'VND')) return false;
  if (entry.price_unit !== params.unit) return false;
  const effectiveMin = entry.price_min ?? 0;
  const effectiveMax = entry.price_max;
  if (params.maxPrice !== undefined && effectiveMin > params.maxPrice) return false;
  if (params.minPrice !== undefined && effectiveMax !== null && effectiveMax < params.minPrice) return false;
  return true;
}

export function overlapsHalfOpen(startA: string, endA: string, startB: string, endB: string): boolean {
  const a0 = Date.parse(startA);
  const a1 = Date.parse(endA);
  const b0 = Date.parse(startB);
  const b1 = Date.parse(endB);
  return a0 < b1 && b0 < a1;
}
