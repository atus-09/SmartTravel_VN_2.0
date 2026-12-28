import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const FRONTEND_ROOT = fileURLToPath(new URL('..', import.meta.url));

const PROV_HN = '11111111-1111-1111-1111-111111111101';
const WARD_HOANKIEM = '11111111-1111-1111-1111-111111111201';
const PROV_HCM = '22222222-2222-2222-2222-222222222101';
const WARD_Q1 = '22222222-2222-2222-2222-222222222201';
const DEST_HN_WIDE = '33333333-3333-3333-3333-333333333101';
const DEST_HK = '33333333-3333-3333-3333-333333333201';
const DEST_Q1 = '33333333-3333-3333-3333-333333333202';
const CAT_ATTRACTION = '44444444-4444-4444-4444-444444444001';

const geographicUnits = [
  { geographic_unit_id: PROV_HN, code: '01', name_vi: 'Hà Nội', name_en: 'Hanoi', level: 'PROVINCE', status: 'ACTIVE' },
  { geographic_unit_id: WARD_HOANKIEM, parent_id: PROV_HN, code: '00001', name_vi: 'Phường Hoàn Kiếm', name_en: 'Hoan Kiem Ward', level: 'WARD', status: 'ACTIVE' },
  { geographic_unit_id: PROV_HCM, code: '79', name_vi: 'Thành phố Hồ Chí Minh', name_en: 'Ho Chi Minh City', level: 'PROVINCE', status: 'ACTIVE' },
  { geographic_unit_id: WARD_Q1, parent_id: PROV_HCM, code: '26734', name_vi: 'Phường Bến Nghé', name_en: 'Ben Nghe Ward', level: 'WARD', status: 'ACTIVE' },
];

const destinations = [
  { destination_id: DEST_HN_WIDE, name_vi: 'Hà Nội ngàn năm', name_en: 'Millennial Hanoi', status: 'ACTIVE', geographic_unit_ids: [PROV_HN] },
  { destination_id: DEST_HK, name_vi: 'Phố cổ Hoàn Kiếm', name_en: 'Old Quarter', status: 'ACTIVE', geographic_unit_ids: [WARD_HOANKIEM] },
  { destination_id: DEST_Q1, name_vi: 'Trung tâm Quận 1', name_en: 'District 1 Center', status: 'ACTIVE', geographic_unit_ids: [WARD_Q1] },
];

const categories = [
  { category_id: CAT_ATTRACTION, code: 'attraction', name_vi: 'Điểm tham quan', name_en: 'Attraction', active: true },
];

const places = [
  {
    place_id: 'hn-near',
    name: 'Bảo tàng Hoàn Kiếm',
    name_en: 'Hoan Kiem Museum',
    geographic_unit_id: WARD_HOANKIEM,
    destination_ids: [DEST_HK],
    category_ids: [CAT_ATTRACTION],
    latitude: 21.03,
    longitude: 105.85,
    price_min: 120000,
    price_max: 180000,
    price_unit: 'PER_TICKET',
    price_status: 'VERIFIED',
    rating_avg: 4.7,
    review_count: 50,
    currency: 'VND',
    status: 'PUBLISHED',
  },
  {
    place_id: 'hn-free-night',
    name: 'Đền Miễn Phí',
    name_en: 'Free Temple',
    geographic_unit_id: WARD_HOANKIEM,
    destination_ids: [DEST_HK],
    category_ids: [CAT_ATTRACTION],
    latitude: 21.08,
    longitude: 105.85,
    price_min: 0,
    price_max: 0,
    price_unit: 'PER_VISIT',
    price_status: 'FREE',
    rating_avg: 4.8,
    review_count: 90,
    currency: 'VND',
    status: 'PUBLISHED',
  },
  {
    place_id: 'hn-unknown-price',
    name: 'Điểm Chưa Có Giá',
    name_en: 'Unknown Price Spot',
    geographic_unit_id: WARD_HOANKIEM,
    destination_ids: [DEST_HK],
    category_ids: [CAT_ATTRACTION],
    latitude: 21.05,
    longitude: 105.85,
    price_min: null,
    price_max: null,
    price_unit: null,
    price_status: 'UNKNOWN',
    rating_avg: 4.2,
    review_count: 10,
    currency: 'VND',
    status: 'PUBLISHED',
  },
  {
    place_id: 'hn-missing-coords',
    name: 'Địa Điểm Thiếu Tọa Độ',
    name_en: 'Missing Coords Place',
    geographic_unit_id: WARD_HOANKIEM,
    destination_ids: [DEST_HK],
    category_ids: [CAT_ATTRACTION],
    latitude: null,
    longitude: null,
    price_min: 150000,
    price_max: 150000,
    price_unit: 'PER_TICKET',
    price_status: 'VERIFIED',
    rating_avg: 4.9,
    review_count: 100,
    currency: 'VND',
    status: 'PUBLISHED',
  },
  {
    place_id: 'hcm-place',
    name: 'Dinh Độc Lập',
    name_en: 'Independence Palace',
    geographic_unit_id: WARD_Q1,
    destination_ids: [DEST_Q1],
    category_ids: [CAT_ATTRACTION],
    latitude: 10.777,
    longitude: 106.695,
    price_min: 40000,
    price_max: 65000,
    price_unit: 'PER_TICKET',
    price_status: 'VERIFIED',
    rating_avg: 4.6,
    review_count: 200,
    currency: 'VND',
    status: 'PUBLISHED',
  },
];

const server = await createServer({ root: FRONTEND_ROOT, server: { host: '127.0.0.1', port: 5193 } });
await server.listen();
const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, '');
const browser = await chromium.launch();

async function setupRoutes(page, rankRequests) {
  await page.route(url => url.pathname.startsWith('/data/'), route => route.fulfill({ json: [] }));
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/recommendations/rank')) {
      const body = JSON.parse(route.request().postData() ?? '{}');
      rankRequests.push(body);
      return route.fulfill({
        json: {
          recommendation_request_id: 'phase4-rank-req',
          ranking_config_version: 'v1',
          fallback: false,
          results: [],
        },
      });
    }
    if (path.endsWith('/categories')) return route.fulfill({ json: { items: categories, next_cursor: null } });
    if (path.endsWith('/geographic-units')) return route.fulfill({ json: { items: geographicUnits, next_cursor: null } });
    if (path.endsWith('/destinations')) return route.fulfill({ json: { items: destinations, next_cursor: null } });
    if (path.endsWith('/places')) return route.fulfill({ json: { items: places, next_cursor: null } });
    return route.fulfill({ json: { items: [], next_cursor: null } });
  });
}

try {
  // 1. P4-01 & P4-02: Zero "Đi cùng"/"Companion" in VI & EN, legacy ?companion= ignored, no default budget_basis.
  for (const locale of ['vi', 'en']) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors = [];
    const rankRequests = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(loc => { localStorage.setItem('smarttravel.locale', loc); }, locale);
    await setupRoutes(page, rankRequests);

    await page.goto(`${baseUrl}/goi-y?companion=FAMILY&budget_tier=MID`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#rec-discovery-bar')).toBeVisible({ timeout: 20000 });
    await expect.poll(() => rankRequests.length, { timeout: 10000 }).toBeGreaterThanOrEqual(1);
    const barText = await page.locator('#rec-discovery-bar').innerText();
    assert.ok(!/đi cùng|companion|with whom/i.test(barText), `Forbidden companion text in ${locale} bar: ${barText}`);
    assert.ok(!page.url().includes('companion='), `companion must be stripped from URL: ${page.url()}`);
    assert.ok(page.url().includes('budget_tier=MID'), `valid budget_tier=MID must stay in URL: ${page.url()}`);

    await page.getByRole('button', { name: locale === 'vi' ? /Bộ lọc/ : /Filters/ }).click();
    await page.waitForTimeout(250);
    const sheetText = await page.getByRole('dialog').innerText();
    assert.ok(!/đi cùng|companion|with whom/i.test(sheetText), `Forbidden companion text in ${locale} FilterSheet`);

    for (const body of rankRequests) {
      assert.ok(!('budget_basis' in body), `Must not default budget_basis: ${JSON.stringify(body)}`);
      const softKeys = Object.keys(body.soft_preferences ?? {});
      assert.ok(!softKeys.some(k => k.startsWith('companion:')), `Must not send companion:* key: ${JSON.stringify(body)}`);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log('PASS [1] P4-01 & P4-02 zero companion text (VI/EN), legacy URL ignored, no default budget_basis');

  // 2. P4-05 & P4-06: GPS denial fallback & missing coords pushed to end (never "0 km"), excluded when radius set.
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors = [];
    const rankRequests = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          getCurrentPosition(_ok, err) { err({ code: 1, message: 'denied' }); },
          watchPosition() { return 0; },
          clearWatch() {},
        },
      });
    });
    await setupRoutes(page, rankRequests);
    await page.goto(`${baseUrl}/goi-y`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('nearby-three-groups').waitFor({ state: 'visible', timeout: 20000 });
    await page.getByTestId('rec-nearest-btn').click();

    await expect(page.getByTestId('rec-distance-origin-label')).toContainText('Đang tính từ:');
    await expect(page.locator('#rec-results')).toContainText('Không thể truy cập vị trí GPS');

    const ids = await page.locator('#rec-results [data-place-id]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-place-id')));
    assert.equal(ids.at(-1), 'hn-missing-coords', `Missing coords place must be pushed to end: ${JSON.stringify(ids)}`);
    const missingCardText = await page.locator('[data-place-id="hn-missing-coords"]').innerText();
    assert.ok(missingCardText.includes('Chưa có tọa độ'), `Expected missing coords label: ${missingCardText}`);
    assert.ok(!/0(?:[.,]0)?\s*km/.test(missingCardText), `Missing coords card must NEVER show 0 km: ${missingCardText}`);

    // Apply city center + radius inside FilterSheet -> missing coords place must be excluded
    await page.getByRole('button', { name: /Bộ lọc/ }).click();
    await page.getByRole('button', { name: 'Tâm thành phố' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-place-id="hn-missing-coords"]')).toHaveCount(0);

    assert.deepEqual(errors, []);
    await ctx.close();
    console.log('PASS [2] P4-05 GPS denial fallback & P4-06 missing coords handling');
  }

  // 3. P4-08 & P4-09: Split Province -> Area (R2), Slider <-> input sync, Free ignores unit, includeUnknown, 0-result relax buttons.
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors = [];
    const rankRequests = [];
    page.on('pageerror', e => errors.push(e.message));
    await setupRoutes(page, rankRequests);

    await page.goto(`${baseUrl}/goi-y`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('nearby-three-groups').waitFor({ state: 'visible', timeout: 20000 });

    // Province -> Area cascade & province-wide destination hidden
    await page.getByTestId('rec-province-select').click();
    await page.getByRole('option', { name: 'Hà Nội' }).click();
    await page.getByTestId('rec-area-select').click();
    const optionsText = await page.getByRole('listbox').innerText();
    assert.ok(!optionsText.includes('Hà Nội ngàn năm'), `Province-wide destination must be hidden: ${optionsText}`);
    assert.ok(optionsText.includes('Phố cổ Hoàn Kiếm'), `Sub-area must appear with count: ${optionsText}`);
    await page.getByRole('option', { name: /Phố cổ Hoàn Kiếm/ }).click();

    await expect.poll(() => rankRequests.some(r => r.geographic_unit_id === PROV_HN && r.destination_id === DEST_HK), { timeout: 10000 }).toBe(true);
    const r2Req = rankRequests.find(r => r.geographic_unit_id === PROV_HN && r.destination_id === DEST_HK);
    assert.ok(Array.isArray(r2Req.expanded_geo_unit_ids) && r2Req.expanded_geo_unit_ids.includes(WARD_HOANKIEM), 'R2 must send expanded_geo_unit_ids');

    // Switch province -> clears old area
    await page.getByTestId('rec-province-select').click();
    await page.getByRole('option', { name: 'Thành phố Hồ Chí Minh' }).click();
    assert.ok(!page.url().includes('destination_id='), 'Changing province must clear old area ID');

    // Switch back to Hà Nội for price tests
    await page.getByTestId('rec-province-select').click();
    await page.getByRole('option', { name: 'Hà Nội' }).click();

    // Open FilterSheet -> verify unit defaults to ANY, numeric input syncs with slider, FREE matches across units, includeUnknown works
    await page.getByRole('button', { name: /Bộ lọc/ }).click();
    await page.locator('#sheet-min-price').fill('100000');
    await page.locator('#sheet-max-price').fill('200000');
    await expect(page.getByRole('dialog')).toContainText('100.000');
    await expect(page.getByRole('dialog')).toContainText('200.000');
    const sliderThumbs = page.getByRole('slider');
    assert.equal(await sliderThumbs.nth(0).getAttribute('aria-valuenow'), '100000');
    assert.equal(await sliderThumbs.nth(1).getAttribute('aria-valuenow'), '200000');

    // Include unknown price -> hn-unknown-price appears
    await page.getByTestId('rec-include-unknown-price').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-place-id="hn-unknown-price"]')).toHaveCount(1);

    // Free only ignores selected unit PER_TICKET (hn-free-night is PER_VISIT!)
    await page.getByRole('button', { name: /Bộ lọc/ }).click();
    await page.getByTestId('rec-include-unknown-price').click();
    await page.getByTestId('rec-price-unit-group').getByText('Vé (đ/vé)').click();
    await page.getByTestId('rec-free-only-checkbox').click();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-place-id="hn-free-night"]')).toHaveCount(1);

    // P4-09: Contradictory filter (Free + 4.9+ min rating -> actually Đền Miễn Phí is 4.8 so 0 results when minPrice=300k..400k!)
    await page.getByRole('button', { name: /Bộ lọc/ }).click();
    await page.getByTestId('rec-free-only-checkbox').click();
    await page.locator('#sheet-min-price').fill('300000');
    await page.locator('#sheet-max-price').fill('400000');
    await page.keyboard.press('Escape');

    await expect(page.getByTestId('rec-empty-relax-list')).toBeVisible();
    assert.ok(await page.locator('[data-relax-filter="budget-range"]').isVisible(), '0-result empty state must show budget relax button');
    assert.ok(await page.locator('[data-relax-filter="price-unit"]').isVisible(), '0-result empty state must show price-unit relax button');
    // Relax ONLY budget-range -> results return without silently removing province
    await page.locator('[data-relax-filter="budget-range"]').click();
    await expect(page.locator('[data-place-id="hn-near"]')).toHaveCount(1);
    assert.ok(page.url().includes(`geographic_unit_id=${PROV_HN}`), 'Relaxing one filter must preserve other filters');

    assert.deepEqual(errors, []);
    await ctx.close();
    console.log('PASS [3] P4-08 split Province/Area + R2 + Slider sync + Free + includeUnknown & P4-09 relax buttons');
  }

  // 4. Responsive 375x812 across VI/EN x Light/Dark
  for (const [locale, theme] of [['vi', 'light'], ['vi', 'dark'], ['en', 'light'], ['en', 'dark']]) {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(([loc, th]) => {
      localStorage.setItem('smarttravel.locale', loc);
      localStorage.setItem('smarttravel.theme', th);
    }, [locale, theme]);
    await setupRoutes(page, []);
    await page.goto(`${baseUrl}/goi-y`, { waitUntil: 'domcontentloaded' });
    await page.locator('#rec-discovery-bar').waitFor({ state: 'visible', timeout: 20000 });
    await page.waitForTimeout(200);
    const sw = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
    assert.ok(sw.scrollWidth <= sw.innerWidth + 1, `Overflow on ${locale}/${theme}: ${JSON.stringify(sw)}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log('PASS [4] Responsive 375x812 VI/EN x Light/Dark (0 overflow, 0 errors)');
} finally {
  await browser.close();
  await server.close();
}
