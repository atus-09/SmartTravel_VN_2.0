import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const FRONTEND_ROOT = fileURLToPath(new URL('..', import.meta.url));

const MOCK_GPS = { latitude: 10.781234, longitude: 106.695678 };
const HANOI_LAT = 21.0285;
const HANOI_LON = 105.8542;

const categories = [
  { category_id: 'c-att', code: 'attraction', name: 'Điểm tham quan', active: true },
  { category_id: 'c-mus', code: 'museum', name: 'Bảo tàng', active: true },
  { category_id: 'c-sce', code: 'scenic', name: 'Danh lam thắng cảnh', active: true },
  { category_id: 'c-res', code: 'restaurant', name: 'Nhà hàng', active: true },
  { category_id: 'c-caf', code: 'cafe', name: 'Cà phê', active: true },
  { category_id: 'c-cui', code: 'cuisine', name: 'Ẩm thực', active: true },
  { category_id: 'c-hot', code: 'hotel', name: 'Khách sạn', active: true },
  { category_id: 'c-hms', code: 'homestay', name: 'Homestay', active: true },
];

const places = [
  // PLAY near Hanoi (7 items so radius=10km triggers expansion & View all shows all 7)
  ...Array.from({ length: 5 }, (_, i) => ({
    place_id: `hn-play-${i}`,
    name: `Hà Nội Play ${i}`,
    category_ids: [i % 2 === 0 ? 'c-att' : 'c-mus'],
    latitude: HANOI_LAT + 0.008 * (i + 1),
    longitude: HANOI_LON + 0.004 * (i + 1),
    price_min: i === 0 ? null : 30000 + i * 5000,
    price_unit: i === 0 ? null : i === 1 ? null : 'PER_PERSON',
    rating_avg: 4.5,
    review_count: 25,
    province: 'Hà Nội',
    currency: 'VND',
  })),
  {
    place_id: 'hn-play-far-1',
    name: 'Hà Nội Scenic Outer 1',
    category_ids: ['c-sce'],
    latitude: HANOI_LAT + 0.065,
    longitude: HANOI_LON,
    price_min: 50000,
    price_unit: 'PER_PERSON',
    rating_avg: 4.2,
    review_count: 15,
    province: 'Hà Nội',
    currency: 'VND',
  },
  {
    place_id: 'hn-play-far-2',
    name: 'Hà Nội Scenic Outer 2',
    category_ids: ['c-sce'],
    latitude: HANOI_LAT + 0.072,
    longitude: HANOI_LON,
    price_min: 0,
    price_unit: 'PER_PERSON',
    rating_avg: 4.1,
    review_count: 12,
    province: 'Hà Nội',
    currency: 'VND',
  },
  // FOOD near Hanoi (missing price and null price_unit explicitly included)
  {
    place_id: 'hn-food-priced',
    name: 'Phở Hà Nội Bình Dân',
    category_ids: ['c-res'],
    latitude: HANOI_LAT + 0.004,
    longitude: HANOI_LON + 0.002,
    price_min: 45000,
    price_unit: 'PER_PERSON',
    rating_avg: 4.7,
    review_count: 80,
    province: 'Hà Nội',
    currency: 'VND',
  },
  {
    place_id: 'hn-food-null-price',
    name: 'Quán Chưa Có Giá',
    category_ids: ['c-caf'],
    latitude: HANOI_LAT + 0.005,
    longitude: HANOI_LON + 0.003,
    price_min: null,
    price_unit: null,
    rating_avg: 4.0,
    review_count: 5,
    province: 'Hà Nội',
    currency: 'VND',
  },
  {
    place_id: 'hn-food-null-unit',
    name: 'Quán Thiếu Đơn Vị Giá',
    category_ids: ['c-cui'],
    latitude: HANOI_LAT + 0.006,
    longitude: HANOI_LON + 0.004,
    price_min: 60000,
    price_unit: null,
    rating_avg: 4.2,
    review_count: 10,
    province: 'Hà Nội',
    currency: 'VND',
  },
  // STAY near Hanoi
  {
    place_id: 'hn-stay-1',
    name: 'Homestay Phố Cổ',
    category_ids: ['c-hms'],
    latitude: HANOI_LAT + 0.007,
    longitude: HANOI_LON + 0.003,
    price_min: 400000,
    price_unit: 'PER_NIGHT',
    rating_avg: 4.6,
    review_count: 40,
    province: 'Hà Nội',
    currency: 'VND',
  },
  // HCMC places near MOCK_GPS (must move to top after geolocation click)
  {
    place_id: 'hcm-play-1',
    name: 'Bảo tàng Gần GPS',
    category_ids: ['c-mus'],
    latitude: MOCK_GPS.latitude + 0.003,
    longitude: MOCK_GPS.longitude + 0.002,
    price_min: 40000,
    price_unit: 'PER_PERSON',
    rating_avg: 4.8,
    review_count: 120,
    province: 'Thành phố Hồ Chí Minh',
    currency: 'VND',
  },
  {
    place_id: 'hcm-food-1',
    name: 'Cà phê Gần GPS',
    category_ids: ['c-caf'],
    latitude: MOCK_GPS.latitude + 0.002,
    longitude: MOCK_GPS.longitude + 0.001,
    price_min: 45000,
    price_unit: 'PER_PERSON',
    rating_avg: 4.6,
    review_count: 60,
    province: 'Thành phố Hồ Chí Minh',
    currency: 'VND',
  },
  {
    place_id: 'hcm-stay-1',
    name: 'Khách sạn Gần GPS',
    category_ids: ['c-hot'],
    latitude: MOCK_GPS.latitude + 0.004,
    longitude: MOCK_GPS.longitude + 0.002,
    price_min: 450000,
    price_unit: 'PER_NIGHT',
    rating_avg: 4.5,
    review_count: 35,
    province: 'Thành phố Hồ Chí Minh',
    currency: 'VND',
  },
];

const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const browser = await chromium.launch();
const server = await createServer({ root: FRONTEND_ROOT, server: { port: 5185, host: '127.0.0.1' } });
await server.listen();

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  const allRequests = [];
  const tileRequests = [];
  const apiRequests = [];
  const intelligenceRequests = [];
  const rankRequests = [];
  const consoleLogs = [];

  await page.addInitScript(coords => {
    window.__geoCalls = 0;
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition(success) {
          window.__geoCalls += 1;
          success({
            coords: {
              latitude: coords.latitude,
              longitude: coords.longitude,
              accuracy: 15,
            },
            timestamp: Date.now(),
          });
        },
        watchPosition() { return 0; },
        clearWatch() {},
      },
    });
  }, MOCK_GPS);

  page.on('pageerror', err => pageErrors.push(err.message));
  page.on('console', msg => consoleLogs.push(msg.text()));
  page.on('request', req => {
    const url = req.url();
    const postData = req.postData() ?? '';
    allRequests.push({ method: req.method(), url, postData });
    if (/tiles\.stadiamaps\.com|tile\.openstreetmap\.org/i.test(url)) {
      tileRequests.push(url);
    }
  });

  await page.route(/tiles\.stadiamaps\.com|tile\.openstreetmap\.org/i, route =>
    route.fulfill({ contentType: 'image/png', body: ONE_PX_PNG }),
  );
  await page.route(url => url.pathname.startsWith('/data/'), route => route.fulfill({ json: [] }));
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const req = route.request();
    const url = req.url();
    const path = new URL(url).pathname;
    const postData = req.postData() ?? '';
    apiRequests.push({ method: req.method(), url, postData });

    if (path.includes('/api/intelligence/')) {
      intelligenceRequests.push({ method: req.method(), url, postData });
    }
    if (path.endsWith('/recommendations/rank')) {
      let body = null;
      try { body = JSON.parse(postData); } catch {}
      rankRequests.push({ url, body, raw: postData });
      return route.fulfill({
        json: {
          recommendation_request_id: 'privacy-test-req',
          ranking_config_version: 'v1',
          fallback: false,
          results: [{ place_id: 'hcm-food-1', rank: 1 }],
        },
      });
    }
    if (path.endsWith('/geographic-units')) {
      return route.fulfill({
        json: {
          items: [
            { geographic_unit_id: '11111111-1111-1111-1111-111111111101', code: '01', name_vi: 'Hà Nội', name_en: 'Hanoi', level: 'PROVINCE', status: 'ACTIVE' },
          ],
          next_cursor: null,
        },
      });
    }
    if (path.endsWith('/categories')) return route.fulfill({ json: { items: categories, next_cursor: null } });
    if (path.endsWith('/places')) return route.fulfill({ json: { items: places.map(p => p.province === 'Hà Nội' ? { ...p, geographic_unit_id: '11111111-1111-1111-1111-111111111101' } : p), next_cursor: null } });
    return route.fulfill({ json: { items: [], next_cursor: null } });
  });

  const baseUrl = server.resolvedUrls.local[0];
  await page.goto(`${baseUrl}goi-y`, { waitUntil: 'domcontentloaded' });

  // 1. Default unfiltered /goi-y renders 3 groups with 0 AI calls and NO auto geolocation call
  await expect(page.getByTestId('nearby-three-groups')).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId('nearby-group-PLAY')).toBeVisible();
  await expect(page.getByTestId('nearby-group-FOOD')).toBeVisible();
  await expect(page.getByTestId('nearby-group-STAY')).toBeVisible();
  await page.waitForTimeout(500);
  assert.equal(intelligenceRequests.length, 0, 'Unfiltered /goi-y must make 0 AI requests');
  assert.equal(await page.evaluate(() => window.__geoCalls), 0, 'Must never auto-call navigator.geolocation on mount');

  // Verify card rules: missing price -> "Chưa cập nhật giá" & NO "Bình dân"; null price_unit -> NO "Bình dân" & NO fabricated unit; valid priced <= cap -> HAS "Bình dân"
  const nullPriceCard = page.locator('[data-place-id="hn-food-null-price"]');
  await expect(nullPriceCard).toContainText('Chưa cập nhật giá');
  assert.equal(await nullPriceCard.getByText('Bình dân', { exact: true }).count(), 0, 'Missing-price card must NOT show Bình dân badge');

  const nullUnitCard = page.locator('[data-place-id="hn-food-null-unit"]');
  assert.equal(await nullUnitCard.getByText('Bình dân', { exact: true }).count(), 0, 'Null price_unit card must NOT show Bình dân badge');
  const nullUnitText = await nullUnitCard.innerText();
  assert.ok(!/đ\/(người|đêm|lượt|món)/.test(nullUnitText), `Null price_unit card must not invent a unit: ${nullUnitText}`);

  const validBudgetCard = page.locator('[data-place-id="hn-food-priced"]');
  await expect(validBudgetCard.getByText('Bình dân', { exact: true })).toBeVisible();
  await expect(validBudgetCard).toContainText('đ/người');
  await expect(validBudgetCard).toContainText('đường chim bay');

  console.log('PASS [1] Unfiltered 3 groups, 0 AI calls, no auto-GPS, price/unit/badge rules');

  // 2. Click "Xem tất cả" on PLAY (radius=10 km, 7 items) -> preserves group, origin, expanded radius, ordering, 0 AI calls
  const playSection = page.getByTestId('nearby-group-PLAY');
  const initialRadius = await playSection.getAttribute('data-radius-km');
  assert.equal(initialRadius, '10', `Expected PLAY radius to expand to 10 km, got ${initialRadius}`);
  await expect(playSection.locator('[data-place-id]')).toHaveCount(6);
  const previewOrder = await playSection.locator('[data-place-id]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-place-id')));

  await playSection.locator('[data-nearby-expand="PLAY"]').click();
  await expect(page.getByTestId('nearby-expanded-group')).toBeVisible();
  await expect(page.getByTestId('nearby-expanded-group')).toHaveAttribute('data-nearby-group', 'PLAY');
  await expect(page.getByTestId('nearby-active-radius')).toHaveAttribute('data-radius-km', '10');
  await expect(page.getByTestId('nearby-expanded-group').locator('[data-place-id]')).toHaveCount(7);
  const expandedOrder = await page.getByTestId('nearby-expanded-group').locator('[data-place-id]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-place-id')));
  assert.deepEqual(expandedOrder.slice(0, 6), previewOrder, 'Expanded view must preserve exact preview ranking order');
  assert.equal(intelligenceRequests.length, 0, 'Expanded single-group view must still make 0 AI calls');

  // Return to 3 groups
  await page.getByRole('button', { name: 'Quay lại 3 nhóm' }).click();
  await expect(page.getByTestId('nearby-three-groups')).toBeVisible();
  console.log('PASS [2] View all preserves group, origin, expanded radius 10km, order, back button, 0 AI');

  // 3. Click "Dùng vị trí của tôi" -> distances & order change to HCMC items near MOCK_GPS
  await page.getByRole('button', { name: 'Dùng vị trí của tôi' }).click();
  await expect(page.getByTestId('nearby-origin-label')).toContainText('Vị trí của bạn');
  assert.equal(await page.evaluate(() => window.__geoCalls), 1);
  await expect(page.getByTestId('nearby-group-PLAY').locator('[data-place-id]').first()).toHaveAttribute('data-place-id', 'hcm-play-1');
  await expect(page.getByTestId('nearby-group-FOOD').locator('[data-place-id]').first()).toHaveAttribute('data-place-id', 'hcm-food-1');
  await expect(page.getByTestId('nearby-group-STAY').locator('[data-place-id]').first()).toHaveAttribute('data-place-id', 'hcm-stay-1');
  assert.equal(intelligenceRequests.length, 0, 'Nearby geolocation ranking must still make 0 AI calls');
  console.log('PASS [3] Geolocation updates distances & order client-side with 0 AI calls');

  // 4. Apply Budget AND Visit Time filters -> enters Filtered mode & calls /recommendations/rank WITHOUT any GPS leakage
  await page.locator('#rec-budget-select').click();
  await page.getByRole('option', { name: /Tiết kiệm/ }).click();
  await page.getByLabel('Thời điểm ghé thăm').click();
  await page.getByRole('option', { name: 'Buổi sáng' }).click();

  await expect.poll(() => rankRequests.length, { timeout: 10000 }).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(400);

  for (const req of rankRequests) {
    assert.ok(!('origin' in (req.body ?? {})), `POST /recommendations/rank must NOT contain origin: ${req.raw}`);
    assert.ok(!('max_distance_km' in (req.body ?? {})), `POST /recommendations/rank must NOT contain max_distance_km: ${req.raw}`);
  }

  const latToken = MOCK_GPS.latitude.toFixed(2);
  const lonToken = MOCK_GPS.longitude.toFixed(2);
  const latRounded = String(Math.round(MOCK_GPS.latitude * 1000) / 1000);
  const lonRounded = String(Math.round(MOCK_GPS.longitude * 1000) / 1000);

  // Filter to Hanoi and open Map to verify tile requests stay centered on Hanoi result places, NEVER HCMC GPS (P4-2 / P4-07).
  await page.getByTestId('rec-province-select').click();
  await page.getByRole('option', { name: 'Hà Nội' }).click();
  await page.getByRole('button', { name: 'Bản đồ', exact: true }).click();
  await page.waitForTimeout(600);
  assert.ok(tileRequests.length > 0, 'Expected Leaflet map tile requests to be captured for privacy audit');
  // At zoom 10..14, HCMC tile y-range is strictly higher than Hanoi (latitude 10.78 vs 21.03).
  for (const tileUrl of tileRequests) {
    const m = /\/(\d+)\/(\d+)\/(\d+)\.png/.exec(tileUrl);
    if (!m) continue;
    const z = Number(m[1]);
    const y = Number(m[3]);
    if (z >= 10 && z <= 14) {
      const hcmY = Math.floor(
        ((1 - Math.log(Math.tan((MOCK_GPS.latitude * Math.PI) / 180) + 1 / Math.cos((MOCK_GPS.latitude * Math.PI) / 180)) / Math.PI) / 2) *
          Math.pow(2, z),
      );
      assert.notEqual(y, hcmY, `Map tile must center on Hanoi result places, never HCMC GPS: ${tileUrl}`);
    }
  }

  for (const req of allRequests) {
    const parsed = new URL(req.url);
    assert.ok(!parsed.searchParams.has('lat') && !parsed.searchParams.has('lon'), `URL must not contain lat/lon: ${req.url}`);
    const combined = `${req.url} ${req.postData}`;
    assert.ok(!combined.includes(latToken) && !combined.includes(lonToken), `GPS coords leaked in request: ${combined}`);
    assert.ok(!combined.includes(latRounded) && !combined.includes(lonRounded), `Rounded GPS coords leaked in request: ${combined}`);
  }
  const storageSnapshot = await page.evaluate(async () => {
    const ls = JSON.stringify(Object.entries(localStorage));
    const ss = JSON.stringify(Object.entries(sessionStorage));
    const dbs = indexedDB.databases ? await indexedDB.databases() : [];
    return { ls, ss, dbs: JSON.stringify(dbs), href: window.location.href };
  });
  for (const [label, blob] of Object.entries({
    localStorage: storageSnapshot.ls,
    sessionStorage: storageSnapshot.ss,
    indexedDB: storageSnapshot.dbs,
    href: storageSnapshot.href,
    console: consoleLogs.join('\n'),
  })) {
    assert.ok(!blob.includes(latToken) && !blob.includes(lonToken), `GPS leaked in ${label}`);
    assert.ok(!blob.includes(latRounded) && !blob.includes(lonRounded), `Rounded GPS leaked in ${label}`);
  }
  assert.ok(!page.url().includes('lat=') && !page.url().includes('lon='), `Page URL must not contain lat/lon: ${page.url()}`);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('#rec-hero-heading')).toBeVisible({ timeout: 20000 });
  assert.ok(!page.url().includes('lat=') && !page.url().includes('lon='), `Reloaded URL must not contain lat/lon: ${page.url()}`);

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  console.log(`PASS [4] Privacy verified across ${allRequests.length} total reqs (${apiRequests.length} /api/*, ${tileRequests.length} tiles, ${rankRequests.length} rank), storage, console, and map center (0 GPS leaks)`);
} finally {
  await server.close();
  await browser.close();
}
