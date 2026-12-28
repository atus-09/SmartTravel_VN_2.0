-- Plan 02 Phase 2 (A2): destination aliases for multi-ward legacy names (e.g. "TP Thủ Đức", "Quận 1").
CREATE TABLE catalog.destination_aliases (
  alias_id uuid PRIMARY KEY,
  destination_id uuid NOT NULL REFERENCES catalog.destinations(destination_id) ON DELETE CASCADE,
  alias varchar(1024) NOT NULL,
  normalized_alias varchar(1024) NOT NULL,
  language varchar(16) NOT NULL DEFAULT 'vi',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (destination_id, normalized_alias, language)
);

CREATE INDEX destination_alias_lookup_idx ON catalog.destination_aliases (normalized_alias);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.destination_aliases TO catalog_runtime;
