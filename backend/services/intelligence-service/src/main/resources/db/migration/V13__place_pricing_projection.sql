-- Plan 02 Phase 3 PR 1 (R6): Intelligence read-side pricing projection.
-- Tracks pricing_version per place_id even when items=[] so hard filter distinguishes
-- migrated places (use place_pricing_entries only) from unmigrated places (P3-2 fallback).
CREATE TABLE intelligence.place_pricing_versions (
  place_id uuid PRIMARY KEY,
  pricing_version bigint NOT NULL CHECK (pricing_version > 0),
  currency char(3) NOT NULL DEFAULT 'VND' CHECK (currency ~ '^[A-Z]{3}$'),
  synced_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE intelligence.place_pricing_entries (
  entry_id uuid PRIMARY KEY,
  place_id uuid NOT NULL REFERENCES intelligence.place_pricing_versions(place_id) ON DELETE CASCADE,
  offering_id uuid,
  is_primary boolean NOT NULL DEFAULT false,
  price_min numeric(14,2) CHECK (price_min IS NULL OR price_min >= 0),
  price_max numeric(14,2) CHECK (price_max IS NULL OR price_max >= 0),
  currency char(3) NOT NULL DEFAULT 'VND' CHECK (currency ~ '^[A-Z]{3}$'),
  price_unit varchar(16) CHECK (price_unit IS NULL OR price_unit IN ('PER_ITEM','PER_PERSON','PER_TICKET','PER_VISIT','PER_NIGHT')),
  price_status varchar(16) NOT NULL CHECK (price_status IN ('VERIFIED','FREE')),
  source_url text,
  verified_at timestamptz,
  CHECK (price_min IS NULL OR price_max IS NULL OR price_min <= price_max)
);

CREATE INDEX idx_intel_place_pricing_entries_place ON intelligence.place_pricing_entries(place_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON intelligence.place_pricing_versions, intelligence.place_pricing_entries TO intelligence_runtime;
