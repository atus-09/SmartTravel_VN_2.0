-- Plan 02 Phase 5 (A6a): place_source_refs, media_assets license metadata, and local cultural tags.
-- No IF NOT EXISTS so Flyway/p01 table counting and duplicate-constraint checks stay strict.

CREATE TABLE catalog.place_source_refs (
  source_ref_id uuid PRIMARY KEY,
  source varchar(64) NOT NULL,
  external_id varchar(255) NOT NULL,
  place_id uuid NOT NULL REFERENCES catalog.places(place_id) ON DELETE CASCADE,
  batch_id varchar(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, external_id)
);

CREATE INDEX place_source_refs_place_idx ON catalog.place_source_refs(place_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.place_source_refs TO catalog_runtime;

ALTER TABLE catalog.media_assets ADD COLUMN author text;
ALTER TABLE catalog.media_assets ADD COLUMN license varchar(128);
ALTER TABLE catalog.media_assets ADD COLUMN source_page_url text;

-- Distinct local cultural tags alongside existing 'heritage' ('Di sản') per P5-5.
INSERT INTO catalog.tags(tag_id, code, name_vi, name_en) VALUES
  ('30000000-0000-0000-0000-000000000011', 'di-tich', 'Di tích lịch sử', 'Historic relic'),
  ('30000000-0000-0000-0000-000000000012', 'lang-nghe', 'Làng nghề truyền thống', 'Traditional craft village'),
  ('30000000-0000-0000-0000-000000000013', 'am-thuc-dia-phuong', 'Ẩm thực địa phương', 'Local cuisine'),
  ('30000000-0000-0000-0000-000000000014', 'chua-dinh', 'Chùa & đình cổ', 'Pagodas & communal houses'),
  ('30000000-0000-0000-0000-000000000015', 'trai-nghiem-dia-phuong', 'Trải nghiệm địa phương', 'Local experience')
ON CONFLICT DO NOTHING;
