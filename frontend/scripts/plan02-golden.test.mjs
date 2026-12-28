import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertSameIdSet,
  loadPlan02Golden,
  matchesPriceOverlap,
  overlapsHalfOpen,
} from './plan02Golden.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXPECTED_UNITS = ['PER_ITEM', 'PER_PERSON', 'PER_TICKET', 'PER_VISIT', 'PER_NIGHT'];
const EXPECTED_STATUSES = ['UNKNOWN', 'FREE', 'VERIFIED'];

const golden = loadPlan02Golden();

test('P0-01: geo cases include duplicate place names across provinces, 169 HCM codes, boundaries, multi-ward destination and place in 2 destinations', () => {
  assert.equal(golden.schema_version, 1);
  assert.match(golden.geo.country.geographic_unit_id, UUID_RE);

  // Hue & Da Nang aliases present
  const daNang = golden.geo.provinces.find(p => p.code === 'VN-DN');
  const hue = golden.geo.provinces.find(p => p.code === 'VN-HUE');
  assert.equal(daNang?.name_vi, 'Đà Nẵng');
  assert.ok(daNang?.aliases?.includes('Quảng Nam'));
  assert.equal(hue?.name_vi, 'Huế');
  assert.ok(hue?.aliases?.includes('Thừa Thiên Huế'));

  // 2 same-name places in different provinces with distinct short addresses
  assert.equal(golden.geo.same_name_places.length, 2);
  const [p1, p2] = golden.geo.same_name_places;
  assert.equal(p1.name_vi, p2.name_vi);
  assert.notEqual(p1.province_id, p2.province_id);
  assert.notEqual(p1.address, p2.address);
  assert.match(p1.place_id, UUID_RE);
  assert.match(p2.place_id, UUID_RE);

  // 1 province + 168 wards = 169 unit codes
  assert.equal(golden.geo.hcm_wards.length, 168);
  assert.equal(golden.geo.hcm_all_unit_ids.length, 169);
  assert.equal(new Set(golden.geo.hcm_all_unit_ids).size, 169);
  for (const id of golden.geo.hcm_all_unit_ids) {
    assert.match(id, UUID_RE);
  }

  // Boundary UUID sets: 101, 169, 256, 257
  for (const size of [101, 169, 256, 257]) {
    const ids = golden.geo.boundary_id_sets[String(size)];
    assert.ok(Array.isArray(ids), `Missing boundary set ${size}`);
    assert.equal(ids.length, size);
    assert.equal(new Set(ids).size, size);
    for (const id of ids) assert.match(id, UUID_RE);
  }

  // Multi-ward destination, province-wide sample destination, place in 2 destinations
  assert.ok(golden.geo.destinations.some(d => d.geographic_unit_ids.length > 1 && !d.covers_entire_province));
  assert.ok(golden.geo.destinations.some(d => d.covers_entire_province));
  assert.equal(golden.geo.place_in_two_destinations.destination_ids.length, 2);
  assert.match(golden.geo.place_in_two_destinations.place_id, UUID_RE);
});

test('P0-02: pricing cases cover 5 units, all forms, mandatory source + verified_at on VERIFIED/FREE, and no cross-join across offerings', () => {
  assert.deepEqual(golden.rules.pricing.units, EXPECTED_UNITS);
  assert.deepEqual(golden.rules.pricing.statuses, EXPECTED_STATUSES);

  const seenUnits = new Set();
  const seenKinds = new Set();
  for (const c of golden.pricing.cases) {
    assert.equal(typeof c.place_id, 'string');
    assert.match(c.place_id, UUID_RE);
    assert.equal(typeof c.currency, 'string');
    assert.equal(c.currency, 'VND');
    assert.ok(EXPECTED_STATUSES.includes(c.price_status), `Unexpected status ${c.price_status}`);
    seenKinds.add(c.kind);

    assert.ok(c.price_min === null || typeof c.price_min === 'number');
    assert.ok(c.price_max === null || typeof c.price_max === 'number');
    if (c.price_min !== null && c.price_max !== null) {
      assert.ok(c.price_max >= c.price_min);
    }
    if (c.price_unit !== null) {
      assert.ok(EXPECTED_UNITS.includes(c.price_unit), `Unexpected unit ${c.price_unit}`);
      seenUnits.add(c.price_unit);
    }
    if (c.price_status === 'VERIFIED' || c.price_status === 'FREE') {
      assert.equal(typeof c.price_source_url, 'string');
      assert.ok(c.price_source_url.startsWith('https://example.invalid/'));
      assert.equal(typeof c.price_source_note, 'string');
      assert.ok(c.price_source_note.trim().length > 0);
      assert.equal(typeof c.price_verified_at, 'string');
      assert.ok(!Number.isNaN(Date.parse(c.price_verified_at)));
    }
  }
  assertSameIdSet(EXPECTED_UNITS, seenUnits, 'pricing units');
  assert.ok(['SINGLE', 'RANGE', 'OPEN_ABOVE', 'OPEN_BELOW', 'FREE', 'UNKNOWN', 'WRONG_UNIT'].every(k => seenKinds.has(k)));

  // Check OVERLAP math on key cases (query [100k, 200k] PER_ITEM)
  const matching = golden.pricing.cases
    .filter(c => matchesPriceOverlap(c, { minPrice: 100000, maxPrice: 200000, unit: 'PER_ITEM' }))
    .map(c => c.case_id);
  assertSameIdSet(
    ['range-50k-150k-per-item', 'range-200k-300k-per-item', 'open-above-50k-per-item', 'open-below-150k-per-item'],
    matching,
    'PER_ITEM [100k, 200k] overlap cases',
  );

  // Check multi-offering place resists cross-join for [100k, 200k] PER_ITEM
  const multi = golden.pricing.multi_offering_place;
  assert.equal(multi.offerings.length, 2);
  assert.equal(multi.offerings.filter(o => o.is_primary).length, 1);
  for (const o of multi.offerings) {
    assert.match(o.offering_id ?? '', UUID_RE);
    assert.equal(typeof o.price_source_url, 'string');
    assert.equal(typeof o.price_source_note, 'string');
    assert.ok(!Number.isNaN(Date.parse(o.price_verified_at ?? '')));
  }
  const anyMatchesProbe = multi.offerings.some(o =>
    matchesPriceOverlap(o, {
      minPrice: multi.cross_join_probe.min_price,
      maxPrice: multi.cross_join_probe.max_price,
      unit: multi.cross_join_probe.price_unit,
    }),
  );
  assert.equal(anyMatchesProbe, multi.cross_join_probe.expected_match);
  assert.equal(anyMatchesProbe, false);
});

test('P0-03: trip 2027-01-01..06 with An Giang leg 05..06 and 5 +07:00 festival boundary cases', () => {
  const { trip, an_giang_leg_window: win, an_giang_festivals: festivals } = golden.trip_and_festivals;
  assert.equal(trip.start_date, '2027-01-01');
  assert.equal(trip.end_date, '2027-01-06');
  assert.equal(trip.timezone, 'Asia/Ho_Chi_Minh');

  const agLeg = trip.legs.find(l => l.destination_name === 'An Giang');
  assert.ok(agLeg);
  assert.equal(agLeg.start_date, '2027-01-05');
  assert.equal(agLeg.end_date, '2027-01-06');

  assert.equal(festivals.length, 5);
  const actual = [];
  const expected = [];
  for (const f of festivals) {
    assert.match(f.offering_id, UUID_RE);
    assert.match(f.schedule_id, UUID_RE);
    assert.equal(f.item_type, 'EVENT');
    assert.ok(f.starts_at.endsWith('+07:00'));
    assert.ok(f.ends_at.endsWith('+07:00'));
    actual.push(overlapsHalfOpen(f.starts_at, f.ends_at, win.starts_at, win.ends_at));
    expected.push(f.expected_overlap_an_giang_leg);
  }
  assert.deepEqual(actual, expected);
  assert.deepEqual(actual, [false, false, true, true, false]);
});

test('migration numbering matches approved Plan 02 shift and assertSameIdSet ignores ordering', () => {
  assert.deepEqual(golden.rules.migrations.catalog, [
    'V12__category_codes_and_price_unit.sql',
    'V13__destination_aliases.sql',
    'V14__place_and_offering_pricing.sql',
    'V15__place_source_refs_media_license_and_local_tags.sql',
    'V16__festival_offerings_and_schedules.sql',
  ]);
  assert.deepEqual(golden.rules.migrations.intelligence, ['V13__place_pricing_projection.sql']);
  assert.deepEqual(golden.rules.migrations.trip, ['V10__trip_festival_matches.sql']);
  assert.deepEqual(golden.rules.migrations.identity, ['V10__notification_preferences.sql']);

  assertSameIdSet(['x', 'y', 'z'], ['z', 'x', 'y']);
  assert.throws(() => assertSameIdSet(['x', 'y'], ['x']));
});
