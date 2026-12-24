-- Plan 01 v3.1 Phase 5: canonical category codes (including homestay, F-03) and place price_unit.
-- Guard against duplicate/conflicting UNIQUE(code) collisions before mutating any row.
DO $$
DECLARE
  spec record;
  existing_by_code record;
  match_count integer;
  matched_id uuid;
BEGIN
  FOR spec IN
    SELECT *
    FROM (VALUES
      ('20000000-0000-0000-0000-000000000001'::uuid, 'attraction', 'Điểm tham quan', 'Attraction', ARRAY['điểm tham quan', 'diem tham quan', 'attraction', 'attractions']),
      ('20000000-0000-0000-0000-000000000004'::uuid, 'museum', 'Bảo tàng', 'Museum', ARRAY['bảo tàng', 'bao tang', 'museum', 'museums']),
      ('20000000-0000-0000-0000-000000000005'::uuid, 'scenic', 'Danh lam thắng cảnh', 'Scenic spot', ARRAY['danh lam thắng cảnh', 'danh lam thang canh', 'scenic', 'scenic spot']),
      ('20000000-0000-0000-0000-000000000002'::uuid, 'restaurant', 'Nhà hàng', 'Restaurant', ARRAY['nhà hàng', 'nha hang', 'restaurant', 'restaurants']),
      ('20000000-0000-0000-0000-000000000006'::uuid, 'cafe', 'Cà phê', 'Cafe', ARRAY['cà phê', 'ca phe', 'cafe', 'coffee']),
      ('20000000-0000-0000-0000-000000000007'::uuid, 'cuisine', 'Ẩm thực', 'Local cuisine', ARRAY['ẩm thực', 'am thuc', 'local cuisine', 'cuisine']),
      ('20000000-0000-0000-0000-000000000003'::uuid, 'hotel', 'Khách sạn', 'Hotel', ARRAY['khách sạn', 'khach san', 'hotel', 'hotels']),
      ('20000000-0000-0000-0000-000000000008'::uuid, 'homestay', 'Homestay', 'Homestay', ARRAY['homestay', 'home stay']),
      ('20000000-0000-0000-0000-000000000009'::uuid, 'guesthouse', 'Nhà nghỉ', 'Guesthouse', ARRAY['nhà nghỉ', 'nha nghi', 'guesthouse', 'guest house']),
      ('20000000-0000-0000-0000-000000000010'::uuid, 'hostel', 'Hostel', 'Hostel', ARRAY['hostel']),
      ('20000000-0000-0000-0000-000000000011'::uuid, 'motel', 'Nhà nghỉ bình dân', 'Motel', ARRAY['nhà nghỉ bình dân', 'nha nghi binh dan', 'motel']),
      ('20000000-0000-0000-0000-000000000012'::uuid, 'apartment', 'Căn hộ', 'Apartment', ARRAY['căn hộ', 'can ho', 'apartment', 'apartments'])
    ) AS t(seed_id, target_code, name_vi, name_en, match_names)
  LOOP
    SELECT category_id, name_vi, name_en, active
      INTO existing_by_code
      FROM catalog.categories
     WHERE code = spec.target_code;

    IF FOUND AND NOT (
      lower(btrim(existing_by_code.name_vi)) = ANY(spec.match_names)
      OR lower(btrim(COALESCE(existing_by_code.name_en, ''))) = ANY(spec.match_names)
    ) THEN
      RAISE EXCEPTION 'Canonical category code collision: code "%" is already held by unrelated category "%"',
        spec.target_code, existing_by_code.name_vi;
    END IF;

    SELECT count(*), min(category_id::text)::uuid
      INTO match_count, matched_id
      FROM catalog.categories
     WHERE code <> spec.target_code
       AND (
         lower(btrim(name_vi)) = ANY(spec.match_names)
         OR lower(btrim(COALESCE(name_en, ''))) = ANY(spec.match_names)
       );

    IF match_count > 1 THEN
      RAISE EXCEPTION 'Canonical category code collision: % rows match target code "%"',
        match_count, spec.target_code;
    END IF;

    IF match_count = 1 AND existing_by_code.category_id IS NOT NULL THEN
      RAISE EXCEPTION 'Canonical category code collision: row "%" duplicates existing canonical code "%"',
        matched_id, spec.target_code;
    END IF;

    IF match_count = 1 THEN
      UPDATE catalog.categories
         SET code = spec.target_code,
             name_en = COALESCE(name_en, spec.name_en),
             active = true
       WHERE category_id = matched_id;
    ELSIF existing_by_code.category_id IS NULL THEN
      INSERT INTO catalog.categories(category_id, parent_id, code, name_vi, name_en, active)
      VALUES (spec.seed_id, NULL, spec.target_code, spec.name_vi, spec.name_en, true);
    ELSIF NOT COALESCE(existing_by_code.active, false) THEN
      UPDATE catalog.categories
         SET active = true,
             name_en = COALESCE(name_en, spec.name_en)
       WHERE category_id = existing_by_code.category_id;
    END IF;
  END LOOP;
END $$;

ALTER TABLE catalog.places
  ADD COLUMN price_unit varchar(16)
  CHECK (price_unit IS NULL OR price_unit IN ('PER_PERSON', 'PER_NIGHT', 'PER_VISIT', 'PER_ITEM'));
