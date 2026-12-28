import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const FRONTEND_ROOT = fileURLToPath(new URL('..', import.meta.url));
const MOCK_GPS = { latitude: 21.052, longitude: 105.821 };

const UNITS = [
  { id: 'vn', level: 'COUNTRY', code: 'VN', name: 'Việt Nam', name_en: 'Vietnam', parent_id: null, status: 'ACTIVE', aliases: [] },
  { id: 'hn', level: 'PROVINCE', code: '01', name: 'Hà Nội', name_en: 'Hanoi', parent_id: 'vn', status: 'ACTIVE', aliases: [] },
  { id: 'dn', level: 'PROVINCE', code: '48', name: 'Đà Nẵng', name_en: 'Da Nang', parent_id: 'vn', status: 'ACTIVE', aliases: ['Quảng Nam'] },
  { id: 'hcm', level: 'PROVINCE', code: '79', name: 'TP. Hồ Chí Minh', name_en: 'Ho Chi Minh City', parent_id: 'vn', status: 'ACTIVE', aliases: ['Sài Gòn'] },
  { id: 'hn-w1', level: 'WARD', code: '01-W1', name: 'Phường Quảng An', parent_id: 'hn', status: 'ACTIVE', aliases: [] },
  { id: 'hn-w2', level: 'WARD', code: '01-W2', name: 'Phường Hoàn Kiếm', parent_id: 'hn', status: 'ACTIVE', aliases: [] },
  { id: 'hcm-w1', level: 'WARD', code: '79-W1', name: 'Phường Bến Nghé', parent_id: 'hcm', status: 'ACTIVE', aliases: [] },
  { id: 'q1-dist', level: 'DISTRICT', code: 'D-Q1', name: 'Quận 1', parent_id: 'hcm', status: 'ACTIVE', aliases: [] },
];

const DESTINATIONS = [
  { destination_id: 'dest-hn-wide', name: 'Hà Nội ngàn năm', status: 'ACTIVE', geographic_unit_ids: ['hn'], aliases: [] },
  { destination_id: 'dest-ho-tay', name: 'Hồ Tây', status: 'ACTIVE', geographic_unit_ids: ['hn-w1'], aliases: [] },
  { destination_id: 'dest-hoan-kiem', name: 'Hoàn Kiếm', status: 'ACTIVE', geographic_unit_ids: ['hn-w2'], aliases: [] },
  { destination_id: 'dest-q1', name: 'Trung tâm Quận 1', status: 'ACTIVE', geographic_unit_ids: ['hcm-w1'], aliases: ['Quận 1'] },
];

const PLACES = [
  { place_id: 'p-1', name: 'Chợ Trung Tâm', address: '12 Đường Lê Lợi, Hà Nội', geographic_unit_id: 'hn-w1', destination_ids: ['dest-ho-tay'], latitude: 21.053, longitude: 105.822, category_ids: ['c-1'], price_min: 50000, rating_avg: 4.6, review_count: 10, status: 'PUBLISHED', version: 1 },
  { place_id: 'p-2', name: 'Chợ Trung Tâm', address: '45 Đường Bạch Đằng, Đà Nẵng', geographic_unit_id: 'dn', destination_ids: [], latitude: 16.06, longitude: 108.22, category_ids: ['c-1'], price_min: 60000, rating_avg: 4.4, review_count: 8, status: 'PUBLISHED', version: 1 },
  { place_id: 'p-4', name: 'Đền Ngọc Sơn', address: 'Đinh Tiên Hoàng', geographic_unit_id: 'hn-w2', destination_ids: ['dest-hoan-kiem'], latitude: 20.95, longitude: 105.95, category_ids: ['c-1'] },
  { place_id: 'p-3', name: 'Nhà thờ Đức Bà', address: 'Quận 1, TP.HCM', geographic_unit_id: 'hcm-w1', destination_ids: ['dest-q1'], latitude: 10.779, longitude: 106.699, category_ids: ['c-1'], price_min: 0, rating_avg: 4.8, review_count: 30, status: 'PUBLISHED', version: 1 },
];

const browser = await chromium.launch();
const server = await createServer({ root: FRONTEND_ROOT, server: { port: 5187, host: '127.0.0.1' } });
await server.listen();

try {
  const baseUrl = server.resolvedUrls.local[0];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const pageErrors = [];
  const apiRequests = [];
  let delayTaxonomy = false;

  await page.addInitScript(coords => {
    window.__geoCalls = 0;
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition(success) {
          window.__geoCalls += 1;
          success({ coords: { latitude: coords.latitude, longitude: coords.longitude, accuracy: 20 }, timestamp: Date.now() });
        },
        watchPosition() { return 0; },
        clearWatch() {},
      },
    });
  }, MOCK_GPS);

  page.on('pageerror', err => pageErrors.push(err.message));
  await page.route(url => url.pathname.startsWith('/data/'), r => r.fulfill({ json: [] }));
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const reqUrl = new URL(route.request().url());
    apiRequests.push(reqUrl.toString());
    if (delayTaxonomy && (reqUrl.pathname.endsWith('/geographic-units') || reqUrl.pathname.endsWith('/destinations'))) {
      await new Promise(resolve => setTimeout(resolve, 600));
    }
    if (reqUrl.pathname.endsWith('/categories')) return route.fulfill({ json: { items: [{ id: 'c-1', code: 'attraction', name: 'Điểm tham quan', active: true }], next_cursor: null } });
    if (reqUrl.pathname.endsWith('/geographic-units')) return route.fulfill({ json: { items: UNITS, next_cursor: null } });
    if (reqUrl.pathname.endsWith('/destinations')) return route.fulfill({ json: { items: DESTINATIONS, next_cursor: null } });
    if (reqUrl.pathname.endsWith('/places/p-1')) return route.fulfill({ json: PLACES[0] });
    if (reqUrl.pathname.endsWith('/places')) {
      const gid = reqUrl.searchParams.get('geographicUnitId');
      const did = reqUrl.searchParams.get('destinationId');
      const items = PLACES.filter(p => (!gid || p.geographic_unit_id === gid || (gid === 'hn' && p.geographic_unit_id.startsWith('hn-w')) || (gid === 'hcm' && p.geographic_unit_id === 'hcm-w1')) && (!did || p.destination_ids.includes(did)));
      return route.fulfill({ json: { items, next_cursor: null } });
    }
    return route.fulfill({ json: { items: [], next_cursor: null } });
  });

  // 1. P2-01 & P2-01b & P2-05: autocomplete deduplicates province-wide, resolves "quận 1", disambiguates duplicate names
  await page.goto(`${baseUrl}kham-pha`, { waitUntil: 'domcontentloaded' });
  await page.locator('#diem-den[aria-busy="false"]').waitFor({ timeout: 20000 });
  assert.equal(await page.evaluate(() => window.__geoCalls), 0, 'Must never auto-call GPS on Explore mount');

  const input = page.locator('#destination-search');
  await input.fill('ha noi');
  const listbox = page.locator('#destination-suggestions-list');
  await expect(listbox).toBeVisible();
  await expect(listbox.getByRole('option')).toHaveCount(1);
  await expect(listbox).toContainText('Hà Nội');
  await expect(listbox).not.toContainText('Hà Nội ngàn năm');

  await input.fill('quận 1');
  await expect(listbox.getByRole('option')).toHaveCount(1);
  await expect(listbox).toContainText('Trung tâm Quận 1');

  await input.fill('cho trung tam');
  await expect(listbox.getByRole('option')).toHaveCount(2);
  await expect(listbox).toContainText('12 Đường Lê Lợi, Hà Nội');
  await expect(listbox).toContainText('45 Đường Bạch Đằng, Đà Nẵng');
  await input.fill('');
  console.log('PASS [1] P2-01, P2-01b, P2-05 autocomplete deduplication and disambiguation');

  // 2. P2-02 & P2-03 & chips: area count shows "(1)", switching province clears area, chip X removes filter
  const provinceCombo = page.getByRole('combobox', { name: 'Tỉnh thành', exact: true });
  const areaCombo = page.getByRole('combobox', { name: 'Khu vực du lịch', exact: true });
  await provinceCombo.click();
  await page.getByRole('option', { name: 'Hà Nội', exact: true }).click();
  await areaCombo.click();
  await expect(page.getByRole('option', { name: 'Hồ Tây (1)', exact: true })).toBeVisible();
  await page.getByRole('option', { name: 'Hồ Tây (1)', exact: true }).click();
  await page.getByRole('button', { name: 'Tìm điểm đến', exact: true }).click();
  await page.locator('#diem-den[aria-busy="false"]').waitFor();
  assert.ok(page.url().includes('geographicUnitId=hn') && page.url().includes('destinationId=dest-ho-tay'));
  await expect(page.getByRole('button', { name: 'Bỏ điều kiện Hồ Tây' })).toBeVisible();

  // Applying an area must not shrink the area list or zero the counts of other provinces.
  await areaCombo.click();
  await expect(page.getByRole('option', { name: 'Hồ Tây (1)', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Hoàn Kiếm (1)', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await provinceCombo.click();
  await page.getByRole('option', { name: 'TP. Hồ Chí Minh', exact: true }).click();
  await areaCombo.click();
  await expect(page.getByRole('option', { name: 'Trung tâm Quận 1 (1)', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await provinceCombo.click();
  await page.getByRole('option', { name: 'Đà Nẵng', exact: true }).click();
  await expect(areaCombo).toBeDisabled();
  await page.getByRole('button', { name: 'Bỏ điều kiện Đà Nẵng' }).click();
  await page.locator('#diem-den[aria-busy="false"]').waitFor();
  console.log('PASS [2] P2-02, P2-03 area count, cascade reset, filter chip removal');

  // 3. P2-07: "Gần tôi" requests GPS on click, filters client-side, leaks 0 coords to URL/storage/API
  await page.getByRole('button', { name: 'Gần tôi', exact: true }).click();
  assert.equal(await page.evaluate(() => window.__geoCalls), 1);
  await expect(page.getByRole('button', { name: /Bỏ điều kiện Gần tôi/ })).toBeVisible();
  const cardsAfterNearby = await page.locator('.journey-destinations article.place-card').count();
  assert.equal(cardsAfterNearby, 1, 'Only p-1 is within 5km of MOCK_GPS');
  const storageDump = await page.evaluate(() => JSON.stringify({ ls: localStorage, ss: sessionStorage }));
  for (const token of ['21.052', '105.821', 'lat=', 'lon=', 'radiusM=']) {
    assert.ok(!page.url().includes(token), `URL leaked ${token}`);
    assert.ok(!storageDump.includes(token), `Storage leaked ${token}`);
    assert.ok(!apiRequests.some(u => u.includes(token)), `API leaked ${token}`);
  }
  console.log('PASS [3] P2-07 Near Me client-side filtering & 0 GPS leakage');

  // 4. P2-08: Cold URL load with slow taxonomy keeps geographicUnitId & destinationId intact
  delayTaxonomy = true;
  await page.goto(`${baseUrl}kham-pha?geographicUnitId=hn&destinationId=dest-ho-tay`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1000);
  assert.ok(page.url().includes('geographicUnitId=hn') && page.url().includes('destinationId=dest-ho-tay'), `URL pruned prematurely: ${page.url()}`);
  await page.locator('#diem-den[aria-busy="false"]').waitFor();
  await areaCombo.click();
  await expect(page.getByRole('option', { name: 'Hồ Tây (1)', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Hoàn Kiếm (1)', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  console.log('PASS [4] P2-08 cold URL restoration survives delayed taxonomy');

  // 5. P2-12: 375x812 no horizontal overflow, 0 page errors
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(200);
  const dims = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(dims.sw <= dims.iw, `Horizontal overflow at 375px: ${dims.sw} > ${dims.iw}`);
  assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`);
  console.log(`PASS [5] P2-12 375px scrollWidth=${dims.sw}/${dims.iw}, errors=0`);
  await ctx.close();
} finally {
  await server.close();
  await browser.close();
}
