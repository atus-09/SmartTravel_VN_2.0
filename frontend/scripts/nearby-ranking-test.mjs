import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));
const directory = mkdtempSync(resolve(tmpdir(), 'smarttravel-nearby-ranking-'));
after(() => rmSync(directory, { recursive: true, force: true }));
writeFileSync(resolve(directory, 'package.json'), '{"type":"module"}');

for (const name of ['categoryGroups', 'nearbyRanking']) {
  const source = readFileSync(resolve(root, `src/features/recommendations/${name}.ts`), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  }).outputText;
  writeFileSync(
    resolve(directory, `${name}.js`),
    output.replace(/from ['"](\.\/[\w-]+)['"]/g, "from '$1.js'"),
  );
}

const {
  groupForCategoryCode,
  resolveNearbyGroup,
  formatPriceUnitLabel,
} = await import(pathToFileURL(resolve(directory, 'categoryGroups.js')));
const {
  bayesianRating,
  haversineDistanceKm,
  rankNearbyGroup,
  sanitizeRankingOriginForServer,
  scoreNearbyCandidate,
  NEARBY_GROUP_PREVIEW_LIMIT,
} = await import(pathToFileURL(resolve(directory, 'nearbyRanking.js')));

const ORIGIN = { latitude: 21.0285, longitude: 105.8542 };

test('all 12 canonical category codes map to PLAY, FOOD, or STAY', () => {
  const expected = {
    attraction: 'PLAY',
    museum: 'PLAY',
    scenic: 'PLAY',
    restaurant: 'FOOD',
    cafe: 'FOOD',
    cuisine: 'FOOD',
    hotel: 'STAY',
    homestay: 'STAY',
    guesthouse: 'STAY',
    hostel: 'STAY',
    motel: 'STAY',
    apartment: 'STAY',
  };
  for (const [code, group] of Object.entries(expected)) {
    assert.equal(groupForCategoryCode(code), group, `code=${code}`);
    const catId = `cat-${code}`;
    const cats = new Map([[catId, { category_id: catId, code, name: code }]]);
    assert.equal(resolveNearbyGroup({ category_ids: [catId] }, cats), group);
  }
  assert.equal(groupForCategoryCode('unknown'), null);
  assert.equal(formatPriceUnitLabel('PER_PERSON', 'vi'), 'đ/người');
  assert.equal(formatPriceUnitLabel('PER_NIGHT', 'vi'), 'đ/đêm');
  assert.equal(formatPriceUnitLabel('PER_VISIT', 'vi'), 'đ/lượt');
  assert.equal(formatPriceUnitLabel('PER_ITEM', 'vi'), 'đ/món');
  assert.equal(formatPriceUnitLabel(null, 'vi'), '');
});

test('50/25/25 formula and dynamic weight renormalization when price or rating missing', () => {
  const playSpec = {
    key: 'PLAY',
    labelVi: 'Vui chơi',
    labelEn: 'Explore & play',
    codes: ['attraction', 'museum', 'scenic'],
    maxBudgetVnd: 100_000,
    expectedPriceUnit: 'PER_PERSON',
  };

  // All 3 present: dist=2.5/5 (0.5), price=50k/100k (0.5), rating=4.0 with 10 reviews -> bayes=3.75/5=0.75
  const full = scoreNearbyCandidate({
    distanceKm: 2.5,
    radiusKmUsed: 5,
    price: 50_000,
    priceUnit: 'PER_PERSON',
    rating: 4.0,
    reviewCount: 10,
    spec: playSpec,
  });
  assert.equal(full.excluded, false);
  assert.equal(full.isBudgetFriendly, true);
  assert.ok(Math.abs(full.score - (0.5 * 0.5 + 0.25 * 0.5 + 0.25 * 0.75)) < 1e-9);

  // Price missing -> denominator re-normalizes to 0.50 + 0.25 = 0.75
  const noPrice = scoreNearbyCandidate({
    distanceKm: 2.5,
    radiusKmUsed: 5,
    price: null,
    priceUnit: null,
    rating: 4.0,
    reviewCount: 10,
    spec: playSpec,
  });
  assert.equal(noPrice.excluded, false);
  assert.equal(noPrice.isBudgetFriendly, false);
  assert.ok(Math.abs(noPrice.score - (0.5 * 0.5 + 0.25 * 0.75) / 0.75) < 1e-9);

  // Price present with NULL price_unit -> keep, omit price from denominator, NO budget-friendly badge
  const unUnitPrice = scoreNearbyCandidate({
    distanceKm: 2.5,
    radiusKmUsed: 5,
    price: 40_000,
    priceUnit: null,
    rating: null,
    reviewCount: 0,
    spec: playSpec,
  });
  assert.equal(unUnitPrice.excluded, false);
  assert.equal(unUnitPrice.isBudgetFriendly, false);
  assert.equal(unUnitPrice.hasValidPricedUnit, false);
  // Only distance (0.5) remains -> score equals distNorm (0.5)
  assert.ok(Math.abs(unUnitPrice.score - 0.5) < 1e-9);
});

test('Bayesian rating ranks 1 review 5★ below 200 reviews 4.6★', () => {
  const single = bayesianRating(5.0, 1);
  const established = bayesianRating(4.6, 200);
  assert.ok(single !== null && established !== null);
  assert.ok(single < established, `Expected ${single} < ${established}`);

  const categories = [{ category_id: 'c-cafe', code: 'cafe', name: 'Cà phê' }];
  const result = rankNearbyGroup({
    groupKey: 'FOOD',
    categories,
    origin: ORIGIN,
    places: [
      {
        place_id: 'one-review',
        name: 'One Review Cafe',
        category_ids: ['c-cafe'],
        latitude: ORIGIN.latitude,
        longitude: ORIGIN.longitude,
        price_min: 40_000,
        price_unit: 'PER_PERSON',
        rating_avg: 5.0,
        review_count: 1,
      },
      {
        place_id: 'many-reviews',
        name: 'Many Reviews Cafe',
        category_ids: ['c-cafe'],
        latitude: ORIGIN.latitude,
        longitude: ORIGIN.longitude,
        price_min: 40_000,
        price_unit: 'PER_PERSON',
        rating_avg: 4.6,
        review_count: 200,
      },
    ],
  });
  assert.deepEqual(
    result.items.map(i => i.placeId),
    ['many-reviews', 'one-review'],
  );
});

test('budget cap excludes only matching unit over cap; null price and null unit kept cleanly', () => {
  const categories = [
    { category_id: 'c-rest', code: 'restaurant', name: 'Nhà hàng' },
    { category_id: 'c-hotel', code: 'hotel', name: 'Khách sạn' },
  ];

  const food = rankNearbyGroup({
    groupKey: 'FOOD',
    categories,
    origin: ORIGIN,
    places: [
      { place_id: 'food-over', category_ids: ['c-rest'], latitude: ORIGIN.latitude, longitude: ORIGIN.longitude, price_min: 120_000, price_unit: 'PER_PERSON' },
      { place_id: 'food-priced', category_ids: ['c-rest'], latitude: ORIGIN.latitude, longitude: ORIGIN.longitude, price_min: 50_000, price_unit: 'PER_PERSON' },
      { place_id: 'food-null-price', category_ids: ['c-rest'], latitude: ORIGIN.latitude, longitude: ORIGIN.longitude, price_min: null, price_unit: null },
      { place_id: 'food-null-unit', category_ids: ['c-rest'], latitude: ORIGIN.latitude, longitude: ORIGIN.longitude, price_min: 250_000, price_unit: null },
      { place_id: 'food-wrong-unit', category_ids: ['c-rest'], latitude: ORIGIN.latitude, longitude: ORIGIN.longitude, price_min: 250_000, price_unit: 'PER_NIGHT' },
    ],
  });
  const foodIds = food.items.map(i => i.placeId);
  assert.ok(!foodIds.includes('food-over'), 'Food > 100k PER_PERSON must be excluded');
  assert.ok(foodIds.includes('food-priced'));
  assert.ok(foodIds.includes('food-null-price'));
  assert.ok(foodIds.includes('food-null-unit'), 'Known price with null price_unit must NOT be excluded');
  assert.ok(foodIds.includes('food-wrong-unit'), 'Known price with mismatched price_unit must NOT be excluded');

  // Verify tie-breaking: priced valid item sorts BEFORE missing-price item at identical score/distance
  const pricedNullTie = rankNearbyGroup({
    groupKey: 'FOOD',
    categories,
    origin: ORIGIN,
    places: [
      { place_id: 'b-null', category_ids: ['c-rest'], latitude: ORIGIN.latitude, longitude: ORIGIN.longitude, price_min: null, price_unit: null },
      { place_id: 'a-priced', category_ids: ['c-rest'], latitude: ORIGIN.latitude, longitude: ORIGIN.longitude, price_min: 0, price_unit: 'PER_PERSON' },
    ],
  });
  assert.deepEqual(pricedNullTie.items.map(i => i.placeId), ['a-priced', 'b-null']);
  assert.equal(pricedNullTie.items[0].isBudgetFriendly, true);
  assert.equal(pricedNullTie.items[1].isBudgetFriendly, false);

  const stays = rankNearbyGroup({
    groupKey: 'STAY',
    categories,
    origin: ORIGIN,
    places: [
      { place_id: 'stay-over', category_ids: ['c-hotel'], latitude: ORIGIN.latitude, longitude: ORIGIN.longitude, price_min: 600_000, price_unit: 'PER_NIGHT' },
      { place_id: 'stay-ok', category_ids: ['c-hotel'], latitude: ORIGIN.latitude, longitude: ORIGIN.longitude, price_min: 500_000, price_unit: 'PER_NIGHT' },
      { place_id: 'stay-null-unit', category_ids: ['c-hotel'], latitude: ORIGIN.latitude, longitude: ORIGIN.longitude, price_min: 800_000, price_unit: null },
    ],
  });
  assert.deepEqual(
    stays.items.map(i => i.placeId).sort(),
    ['stay-null-unit', 'stay-ok'],
  );
  assert.equal(stays.items.find(i => i.placeId === 'stay-ok').isBudgetFriendly, true);
  assert.equal(stays.items.find(i => i.placeId === 'stay-null-unit').isBudgetFriendly, false);
});

test('radius expands 5 -> 10 -> 20 -> 50 km until >= 6 items or max 50 km', () => {
  const categories = [{ category_id: 'c-att', code: 'attraction', name: 'Điểm tham quan' }];
  // 1 deg latitude ≈ 111.195 km
  const makePlace = (id, kmNorth) => ({
    place_id: id,
    category_ids: ['c-att'],
    latitude: ORIGIN.latitude + kmNorth / 111.195,
    longitude: ORIGIN.longitude,
  });

  assert.equal(NEARBY_GROUP_PREVIEW_LIMIT, 6);

  // 6 items within 4 km -> stops at 5 km
  const r5 = rankNearbyGroup({
    groupKey: 'PLAY',
    categories,
    origin: ORIGIN,
    places: Array.from({ length: 6 }, (_, i) => makePlace(`p5-${i}`, 0.5 + i * 0.5)),
  });
  assert.equal(r5.radiusKmUsed, 5);
  assert.equal(r5.totalCount, 6);

  // 4 within 4 km + 2 at 8 km -> expands to 10 km
  const r10 = rankNearbyGroup({
    groupKey: 'PLAY',
    categories,
    origin: ORIGIN,
    places: [
      ...Array.from({ length: 4 }, (_, i) => makePlace(`p4-${i}`, 1 + i * 0.5)),
      makePlace('p8-0', 8),
      makePlace('p8-1', 8.5),
    ],
  });
  assert.equal(r10.radiusKmUsed, 10);
  assert.equal(r10.totalCount, 6);

  // 5 within 15 km + 1 at 19 km -> expands to 20 km
  const r20 = rankNearbyGroup({
    groupKey: 'PLAY',
    categories,
    origin: ORIGIN,
    places: [
      ...Array.from({ length: 5 }, (_, i) => makePlace(`p15-${i}`, 2 + i * 2)),
      makePlace('p19', 19),
    ],
  });
  assert.equal(r20.radiusKmUsed, 20);

  // Only 2 within 35 km + 1 beyond 50 km -> expands to 50 km and drops > 50 km
  const r50 = rankNearbyGroup({
    groupKey: 'PLAY',
    categories,
    origin: ORIGIN,
    places: [makePlace('p30', 30), makePlace('p45', 45), makePlace('p60', 60)],
  });
  assert.equal(r50.radiusKmUsed, 50);
  assert.equal(r50.totalCount, 2);
  assert.ok(haversineDistanceKm(ORIGIN.latitude, ORIGIN.longitude, ORIGIN.latitude + 30 / 111.195, ORIGIN.longitude) > 29);
});

test('sanitizeRankingOriginForServer drops geolocation origins and preserves city/geocoder', () => {
  assert.equal(
    sanitizeRankingOriginForServer({ latitude: 10.7769, longitude: 106.7009, source: 'geolocation' }),
    undefined,
  );
  assert.equal(sanitizeRankingOriginForServer(null), undefined);
  assert.equal(sanitizeRankingOriginForServer(undefined), undefined);
  assert.deepEqual(
    sanitizeRankingOriginForServer({ latitude: 21.0285, longitude: 105.8542, source: 'city' }),
    { latitude: 21.0285, longitude: 105.8542 },
  );
  assert.deepEqual(
    sanitizeRankingOriginForServer({ latitude: 16.0544, longitude: 108.2022, source: 'geocoder' }),
    { latitude: 16.0544, longitude: 108.2022 },
  );
});
