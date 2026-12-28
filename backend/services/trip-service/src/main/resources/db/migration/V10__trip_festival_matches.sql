-- Plan 02 Phase 7A (B8, P7-1, P7-2): trip festival matches with separated status/dismissed/added state.
-- NO CREATE TABLE IF NOT EXISTS.

CREATE TABLE trip.trip_festival_matches (
  match_id uuid PRIMARY KEY,
  trip_id uuid NOT NULL,
  trip_destination_id uuid NOT NULL,
  festival_id uuid NOT NULL,
  schedule_id uuid NOT NULL,
  festival_version bigint NOT NULL DEFAULT 1 CHECK (festival_version > 0),
  last_notified_version bigint NOT NULL DEFAULT 0 CHECK (last_notified_version >= 0),
  matched_from timestamptz NOT NULL,
  matched_until timestamptz NOT NULL,
  match_confidence varchar(24) NOT NULL CHECK (match_confidence IN ('CONFIRMED','NEEDS_VERIFICATION')),
  match_status varchar(16) NOT NULL DEFAULT 'ACTIVE' CHECK (match_status IN ('ACTIVE','CANCELLED','STALE')),
  dismissed_at timestamptz,
  added_item_id uuid REFERENCES trip.itinerary_items(item_id) ON DELETE SET NULL,
  festival_snapshot jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (trip_id, trip_destination_id) REFERENCES trip.trip_destinations(trip_id, trip_destination_id) ON DELETE CASCADE,
  UNIQUE (trip_destination_id, festival_id, schedule_id),
  CHECK (matched_until > matched_from)
);

CREATE INDEX trip_festival_matches_trip_idx ON trip.trip_festival_matches (trip_id, match_status);
CREATE INDEX trip_festival_matches_festival_idx ON trip.trip_festival_matches (festival_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON trip.trip_festival_matches TO trip_runtime;
