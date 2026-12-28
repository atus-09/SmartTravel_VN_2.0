-- Plan 02 Phase 3 PR 2 (A4): Range pricing with 5 units, source URL/note split (P3-7),
-- verification status (D6: legacy unsourced rows stay UNKNOWN), pricing_version, and primary offering (P3-3).
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'catalog.places'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%price_unit%'
  LOOP
    EXECUTE format('ALTER TABLE catalog.places DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;

ALTER TABLE catalog.places
  ADD CONSTRAINT chk_catalog_places_price_unit
    CHECK (price_unit IS NULL OR price_unit IN ('PER_ITEM', 'PER_PERSON', 'PER_TICKET', 'PER_VISIT', 'PER_NIGHT')),
  ADD COLUMN price_status varchar(16) NOT NULL DEFAULT 'UNKNOWN'
    CHECK (price_status IN ('UNKNOWN', 'FREE', 'VERIFIED')),
  ADD COLUMN price_source_url text,
  ADD COLUMN price_source_note text,
  ADD COLUMN price_verified_at timestamptz,
  ADD COLUMN pricing_version bigint NOT NULL DEFAULT 1 CHECK (pricing_version > 0),
  -- Place's own price, kept while a primary offering's price is shown instead (P3-3).
  ADD COLUMN own_pricing jsonb;

ALTER TABLE catalog.offerings
  ADD COLUMN price_unit varchar(16)
    CHECK (price_unit IS NULL OR price_unit IN ('PER_ITEM', 'PER_PERSON', 'PER_TICKET', 'PER_VISIT', 'PER_NIGHT')),
  ADD COLUMN price_status varchar(16) NOT NULL DEFAULT 'UNKNOWN'
    CHECK (price_status IN ('UNKNOWN', 'FREE', 'VERIFIED')),
  ADD COLUMN price_source_url text,
  ADD COLUMN price_source_note text,
  ADD COLUMN price_verified_at timestamptz,
  ADD COLUMN is_primary boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT chk_catalog_offerings_primary_published_non_event
    CHECK (NOT is_primary OR (status = 'PUBLISHED' AND item_type <> 'EVENT'));

CREATE UNIQUE INDEX uq_catalog_offerings_primary_per_place
  ON catalog.offerings(place_id)
  WHERE is_primary = true AND place_id IS NOT NULL;
