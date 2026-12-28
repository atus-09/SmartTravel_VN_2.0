import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAreasForProvince,
  buildExploreApiFilters,
  buildExploreSearchParams,
  filterPlacesByLocation,
  haversineDistanceKm,
  isProvinceWideDestination,
  buildGeoUnitMap,
  readExploreFiltersFromSearch,
  sanitizeExploreFiltersForRequest,
  searchLocationSuggestions,
} from '../src/shared/location/locationSearch.ts';

const UNITS = [
  { id: 'vn', level: 'COUNTRY', code: 'VN', name: 'Việt Nam', name_en: 'Vietnam', parent_id: null, status: 'ACTIVE', aliases: [] },
  { id: 'hn', level: 'PROVINCE', code: '01', name: 'Hà Nội', name_en: 'Hanoi', parent_id: 'vn', status: 'ACTIVE', aliases: [] },
  { id: 'dn', level: 'PROVINCE', code: '48', name: 'Đà Nẵng', name_en: 'Da Nang', parent_id: 'vn', status: 'ACTIVE', aliases: ['Quảng Nam'] },
  { id: 'hcm', level: 'PROVINCE', code: '79', name: 'TP. Hồ Chí Minh', name_en: 'Ho Chi Minh City', parent_id: 'vn', status: 'ACTIVE', aliases: ['Sài Gòn'] },
  { id: 'hue-prov', level: 'PROVINCE', code: '46', name: 'Huế', name_en: 'Hue', parent_id: 'vn', status: 'ACTIVE', aliases: ['Thừa Thiên Huế'] },
  { id: 'hue-dist', level: 'DISTRICT', code: 'D-HUE', name: 'Huế', name_en: 'Hue District', parent_id: 'hue-prov', status: 'ACTIVE', aliases: [] },
  { id: 'q1-dist', level: 'DISTRICT', code: 'D-Q1', name: 'Quận 1', name_en: 'District 1', parent_id: 'hcm', status: 'ACTIVE', aliases: [] },
  { id: 'hn-w1', level: 'WARD', code: '01-W1', name: 'Phường Quảng An', parent_id: 'hn', status: 'ACTIVE', aliases: [] },
  { id: 'hn-w2', level: 'WARD', code: '01-W2', name: 'Phường Hàng Bạc', parent_id: 'hn', status: 'ACTIVE', aliases: [] },
  { id: 'hcm-w1', level: 'WARD', code: '79-W1', name: 'Phường Bến Nghé', parent_id: 'hcm', status: 'ACTIVE', aliases: [] },
  { id: 'hcm-w2', level: 'WARD', code: '79-W2', name: 'Phường Thủ Đức', parent_id: 'hcm', status: 'ACTIVE', aliases: [] },
  { id: 'retired-u', level: 'PROVINCE', code: '99', name: 'Integration geographic-units 1', parent_id: 'vn', status: 'RETIRED', aliases: [] },
];

const DESTINATIONS = [
  { destination_id: 'dest-hn-wide', name: 'Hà Nội ngàn năm', status: 'ACTIVE', geographic_unit_ids: ['hn'], aliases: [] },
  { destination_id: 'dest-hcm-wide', name: 'Sài Gòn năng động', status: 'ACTIVE', geographic_unit_ids: ['hcm'], aliases: [] },
  { destination_id: 'dest-dn-wide', name: 'Đà Nẵng biển xanh', status: 'ACTIVE', geographic_unit_ids: ['dn'], aliases: [] },
  { destination_id: 'dest-ho-tay', name: 'Hồ Tây', status: 'ACTIVE', geographic_unit_ids: ['hn-w1'], aliases: [] },
  { destination_id: 'dest-hoan-kiem', name: 'Hoàn Kiếm & phố cổ', status: 'ACTIVE', geographic_unit_ids: ['hn-w2'], aliases: [] },
  { destination_id: 'dest-q1', name: 'Trung tâm Quận 1', status: 'ACTIVE', geographic_unit_ids: ['hcm-w1'], aliases: ['Quận 1'] },
  { destination_id: 'dest-td', name: 'Thủ Đức', status: 'ACTIVE', geographic_unit_ids: ['hcm-w2'], aliases: ['TP Thủ Đức'] },
];

const PLACES = [
  { place_id: 'p-1', name: 'Chợ Trung Tâm', address: '12 Đường Lê Lợi, Hà Nội', geographic_unit_id: 'hn-w1', destination_ids: ['dest-ho-tay', 'dest-hoan-kiem'], latitude: 21.05, longitude: 105.82 },
  { place_id: 'p-2', name: 'Chợ Trung Tâm', address: '45 Đường Bạch Đằng, Đà Nẵng', geographic_unit_id: 'dn', destination_ids: [], latitude: 16.06, longitude: 108.22 },
  { place_id: 'p-3', name: 'Quán Café Phố Cổ', address: '10 Hàng Gai, Hà Nội', geographic_unit_id: 'hn-w2', destination_ids: ['dest-hoan-kiem'], latitude: 21.03, longitude: 105.85 },
  { place_id: 'p-4', name: 'Nhà thờ Đức Bà', address: 'Quận 1, TP.HCM', geographic_unit_id: 'hcm-w1', destination_ids: ['dest-q1'], latitude: 10.779, longitude: 106.699 },
];

test('Explore price filters round-trip through the URL and request OVERLAP matching', () => {
  const filters = { geographicUnitId: 'hn', minPrice: '100000', maxPrice: '200000', priceUnit: 'PER_ITEM', includeUnknownPrice: 'true' };
  const params = buildExploreSearchParams({ filters });
  assert.deepEqual(readExploreFiltersFromSearch(`?${params}`).filters, filters);
  assert.equal(params.has('priceMatch'), false);
  assert.deepEqual(buildExploreApiFilters(filters), { ...filters, priceMatch: 'OVERLAP' });
  assert.deepEqual(buildExploreApiFilters({ freeOnly: 'true' }), { freeOnly: 'true', priceMatch: 'OVERLAP' });
  assert.deepEqual(buildExploreApiFilters({ minRating: '4', includeUnknownPrice: 'true' }), { minRating: '4' });
  assert.deepEqual(readExploreFiltersFromSearch('?priceUnit=PER_HOUR&freeOnly=yes').filters, {});
});

test('P2-01: ha noi / Hà Nội / HA NOI deduplicate province-wide sample destination to exactly one PROVINCE', () => {
  const unitMap = buildGeoUnitMap(UNITS);
  assert.equal(isProvinceWideDestination(DESTINATIONS[0], unitMap, 'hn'), true);
  assert.equal(isProvinceWideDestination(DESTINATIONS[3], unitMap, 'hn'), false);

  for (const q of ['ha noi', 'Hà Nội', 'HA NOI']) {
    const res = searchLocationSuggestions(q, { geographicUnits: UNITS, destinations: DESTINATIONS, places: PLACES, locale: 'vi' });
    assert.equal(res.filter(r => r.kind === 'province').length, 1);
    assert.equal(res[0].id, 'hn');
    assert.ok(!res.some(r => r.id === 'dest-hn-wide'), `Province-wide destination must be hidden for query=${q}`);
  }
  assert.ok(!searchLocationSuggestions('integration', { geographicUnits: UNITS, destinations: DESTINATIONS, places: PLACES, locale: 'vi' }).some(r => r.id === 'retired-u'));
});

test('P2-01b: searching "quận 1" resolves to exactly 1 destination via destination_aliases', () => {
  const res = searchLocationSuggestions('quận 1', { geographicUnits: UNITS, destinations: DESTINATIONS, places: PLACES, locale: 'vi' });
  assert.equal(res.length, 1);
  assert.equal(res[0].kind, 'destination');
  assert.equal(res[0].id, 'dest-q1');
});

test('P2-02 & P2-04: independent province + area filter, deduped counts, hide empty sibling areas', () => {
  const filtered = filterPlacesByLocation(PLACES, { geographicUnitId: 'hn', destinationId: 'dest-ho-tay' }, UNITS);
  assert.deepEqual(filtered.map(p => p.place_id), ['p-1']);

  const hnAreas = buildAreasForProvince('hn', DESTINATIONS, UNITS, PLACES, 'vi');
  assert.deepEqual(hnAreas.map(a => [a.id, a.count]), [['dest-hoan-kiem', 2], ['dest-ho-tay', 1]]);

  // Thủ Đức has 0 places while Quận 1 has 1 -> Thủ Đức is hidden until batch 5A.
  const hcmAreas = buildAreasForProvince('hcm', DESTINATIONS, UNITS, PLACES, 'vi');
  assert.deepEqual(hcmAreas.map(a => a.id), ['dest-q1']);
});

test('P2-05: suggestion order (exact -> prefix -> contains, province -> area -> place), limit 8, short address on duplicate names', () => {
  const manyPlaces = Array.from({ length: 12 }, (_, i) => ({
    place_id: `dup-${i}`, name: `Quán Mẫu ${i}`, address: `${i} Đường A`, geographic_unit_id: 'hn-w1', destination_ids: [],
  }));
  const capped = searchLocationSuggestions('quán mẫu', { geographicUnits: UNITS, destinations: DESTINATIONS, places: manyPlaces, locale: 'vi' });
  assert.equal(capped.length, 8);

  const dup = searchLocationSuggestions('cho trung tam', { geographicUnits: UNITS, destinations: DESTINATIONS, places: PLACES, locale: 'vi' });
  assert.equal(dup.length, 2);
  assert.notEqual(dup[0].subtitle, dup[1].subtitle);
  assert.ok(dup[0].subtitle.includes('Hà Nội') || dup[0].subtitle.includes('Đà Nẵng'));
});

test('P2-07 & P2-08: GPS keys stripped from URL and Catalog requests; haversine works', () => {
  const cleaned = sanitizeExploreFiltersForRequest({
    q: ' phở ',
    geographicUnitId: 'hn',
    destinationId: 'dest-ho-tay',
    lat: '21.0285',
    lon: '105.8542',
    radiusM: '5000',
  });
  assert.deepEqual(cleaned, { q: 'phở', geographicUnitId: 'hn', destinationId: 'dest-ho-tay' });

  const params = buildExploreSearchParams({
    query: 'phở',
    categoryId: 'cat-food',
    filters: { geographicUnitId: 'hn', lat: '21.0285', lon: '105.8542' },
  });
  assert.equal(params.has('lat'), false);
  assert.equal(params.has('lon'), false);
  assert.equal(params.toString(), 'q=ph%E1%BB%9F&categoryId=cat-food&geographicUnitId=hn');

  const parsed = readExploreFiltersFromSearch('?geographicUnitId=hn&destinationId=dest-ho-tay&lat=21.02&lon=105.85');
  assert.equal(parsed.filters.geographicUnitId, 'hn');
  assert.equal(parsed.filters.destinationId, 'dest-ho-tay');
  assert.equal(parsed.filters.lat, undefined);
  assert.ok(haversineDistanceKm(21.0285, 105.8542, 21.0385, 105.8542) > 1.0);
});

test('Empty areas are hidden except the currently selected one', () => {
  const ids = selected => buildAreasForProvince('hcm', DESTINATIONS, UNITS, PLACES, 'vi', selected).map(a => a.id);
  assert.deepEqual(ids(''), ['dest-q1']);
  assert.deepEqual(ids('dest-td').sort(), ['dest-q1', 'dest-td']);
});

test('P2-10: searchLocationSuggestions resolves province Huế, never district Huế', () => {
  const res = searchLocationSuggestions('huế', { geographicUnits: UNITS, destinations: DESTINATIONS, places: PLACES, locale: 'vi' });
  assert.equal(res.filter(r => r.kind === 'province').length, 1);
  assert.equal(res[0].id, 'hue-prov');
});

test('P8-02 & X17: Mekong legacy province aliases resolve correctly; "soc trang" shows both Cần Thơ province and Sóc Trăng area without duplicates', () => {
  const mekongUnits = [
    ...UNITS,
    { id: 'ct', level: 'PROVINCE', code: '92', name: 'Cần Thơ', name_en: 'Can Tho', parent_id: 'vn', status: 'ACTIVE', aliases: ['Hậu Giang', 'Sóc Trăng'] },
    { id: 'ag', level: 'PROVINCE', code: '91', name: 'An Giang', name_en: 'An Giang', parent_id: 'vn', status: 'ACTIVE', aliases: ['Kiên Giang'] },
    { id: 'ct-st-ward', level: 'WARD', code: '92-ST1', name: 'Phường Sóc Trăng', parent_id: 'ct', status: 'ACTIVE', aliases: [] },
    { id: 'ag-pq-ward', level: 'WARD', code: '91-PQ', name: 'Đặc khu Phú Quốc', parent_id: 'ag', status: 'ACTIVE', aliases: [] },
  ];
  const mekongDests = [
    ...DESTINATIONS,
    { destination_id: 'dest-st', name: 'Sóc Trăng', status: 'ACTIVE', geographic_unit_ids: ['ct-st-ward'], aliases: [] },
    { destination_id: 'dest-pq', name: 'Phú Quốc', status: 'ACTIVE', geographic_unit_ids: ['ag-pq-ward'], aliases: [] },
  ];

  const hg = searchLocationSuggestions('hau giang', { geographicUnits: mekongUnits, destinations: mekongDests, places: PLACES, locale: 'vi' });
  assert.deepEqual(hg.map(r => [r.kind, r.id]), [['province', 'ct']]);

  const kg = searchLocationSuggestions('kien giang', { geographicUnits: mekongUnits, destinations: mekongDests, places: PLACES, locale: 'vi' });
  assert.deepEqual(kg.map(r => [r.kind, r.id]), [['province', 'ag']]);

  const st = searchLocationSuggestions('soc trang', { geographicUnits: mekongUnits, destinations: mekongDests, places: PLACES, locale: 'vi' });
  assert.equal(st.length, 2);
  assert.equal(new Set(st.map(r => r.key)).size, 2);
  assert.deepEqual(st.map(r => [r.kind, r.id, r.subtitle]), [
    ['province', 'ct', 'Tỉnh / Thành phố'],
    ['destination', 'dest-st', 'Cần Thơ'],
  ]);
});
