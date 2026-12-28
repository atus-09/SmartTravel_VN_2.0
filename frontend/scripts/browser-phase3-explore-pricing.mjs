import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

// Explore price filter: requests OVERLAP, shows exactly what Catalog matches (including places that only
// match through a non-primary offering), exposes unit / free / unknown controls and restores them from the URL.
const FRONTEND_ROOT = fileURLToPath(new URL('..', import.meta.url));
const place = (id, name, price) => ({
  place_id: id, name, address: 'Hà Nội', status: 'PUBLISHED', version: 1, currency: 'VND', geographic_unit_id: 'hn',
  latitude: 21.03, longitude: 105.85, category_ids: ['c-1'], destination_ids: [], media_keys: [], ...price,
});
const verified = (min, max) => ({ price_min: min, price_max: max, price_unit: 'PER_ITEM', price_status: 'VERIFIED' });
const PLACES = [
  place('p-overlap', 'Quán Giao Nhau', verified(50000, 150000)),
  place('p-offering', 'Quán Có Món Phụ', verified(900000, 900000)),
  place('p-expensive', 'Quán Đắt', verified(500000, 600000)),
  place('p-unknown', 'Quán Chưa Rõ', { price_min: 150000, price_max: 150000, price_status: 'UNKNOWN' }),
  place('p-free', 'Công Viên Mở', { price_min: 0, price_max: 0, price_status: 'FREE' }),
];
const OPEN_DATA = [{ ...place('osm-1', 'Hồ Mở', {}), external_id: 'osm:node:1', source: 'geofabrik-osm', province: 'Hà Nội', country: 'Việt Nam', category_name: 'Điểm tham quan' }];

function catalogMatches(params) {
  if (params.get('freeOnly') === 'true') return ['p-free'];
  if (!params.get('minPrice')) return PLACES.map(p => p.place_id);
  if (params.get('priceMatch') !== 'OVERLAP') return ['p-unknown'];
  return ['p-overlap', 'p-offering', ...(params.get('includeUnknownPrice') === 'true' ? ['p-unknown'] : [])];
}

const server = await createServer({ root: FRONTEND_ROOT, server: { host: '127.0.0.1', port: 5193 } });
await server.listen();
const browser = await chromium.launch();
try {
  const baseUrl = server.resolvedUrls.local[0];
  const requests = [];
  const errors = [];
  const open = async path => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    page.on('pageerror', err => errors.push(err.message));
    await page.route(url => url.pathname.startsWith('/data/'), r =>
      r.fulfill({ json: r.request().url().includes('osm-places') ? OPEN_DATA : [] }));
    await page.route(url => url.pathname.startsWith('/api/'), route => {
      const url = new URL(route.request().url());
      const json = items => route.fulfill({ json: { items, next_cursor: null } });
      if (url.pathname.endsWith('/categories')) return json([{ id: 'c-1', code: 'attraction', name: 'Điểm tham quan', active: true }]);
      if (url.pathname.endsWith('/geographic-units')) return json([{ id: 'hn', level: 'PROVINCE', code: '01', name: 'Hà Nội', status: 'ACTIVE' }]);
      if (!url.pathname.endsWith('/places')) return json([]);
      requests.push(url.searchParams);
      const ids = catalogMatches(url.searchParams);
      const items = PLACES.filter(p => ids.includes(p.place_id));
      // Filtered results are split into two pages so the client has to read past the first one.
      if (!url.searchParams.get('minPrice')) return json(items);
      const second = Boolean(url.searchParams.get('cursor'));
      return route.fulfill({ json: { items: second ? items.slice(1) : items.slice(0, 1), next_cursor: second ? null : 'page-2' } });
    });
    await page.goto(`${baseUrl}${path}`, { waitUntil: 'domcontentloaded' });
    await page.locator('#diem-den[aria-busy="false"]').waitFor({ timeout: 20000 });
    return page;
  };
  const cards = page => page.locator('.journey-destinations article.place-card');
  const expectNames = async (page, names) => {
    await expect(cards(page)).toHaveCount(names.length);
    for (const name of names) await expect(cards(page).filter({ hasText: name })).toHaveCount(1);
  };

  const page = await open('kham-pha');
  await expect(cards(page)).toHaveCount(PLACES.length + 1);
  await page.getByText('Bộ lọc nâng cao', { exact: true }).click();
  await expect(page.locator('#finder-include-unknown-price')).toBeDisabled();
  await page.locator('#finder-min-price').fill('100000');
  await page.locator('#finder-max-price').fill('200000');
  await page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click();
  await expectNames(page, ['Quán Giao Nhau', 'Quán Có Món Phụ']);
  const priced = requests.filter(p => p.get('minPrice'));
  assert.ok(priced.length > 0 && priced.every(p => p.get('priceMatch') === 'OVERLAP'));

  await page.locator('#finder-include-unknown-price').click();
  await page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click();
  await expect(cards(page).filter({ hasText: 'Quán Chưa Rõ' })).toHaveCount(1);
  await expect(cards(page).filter({ hasText: 'Quán Đắt' })).toHaveCount(0);

  await page.locator('#finder-free-only').click();
  await expect(page.locator('#finder-min-price')).toBeDisabled();
  await expect(page.locator('#finder-min-price')).toHaveValue('');
  await page.locator('#finder-include-unknown-price').click();
  await page.getByRole('button', { name: 'Áp dụng bộ lọc', exact: true }).click();
  await expectNames(page, ['Công Viên Mở']);
  assert.ok(page.url().includes('freeOnly=true') && !page.url().includes('minPrice'));
  console.log('PASS [1] Explore OVERLAP range, non-primary offering match, unknown toggle and free only');

  requests.length = 0;
  const cold = await open('kham-pha?minPrice=100000&maxPrice=200000&priceUnit=PER_ITEM');
  await expect(cards(cold).filter({ hasText: 'Quán Giao Nhau' })).toHaveCount(1);
  await expect(cards(cold).filter({ hasText: 'Quán Chưa Rõ' })).toHaveCount(0);
  const first = requests.find(p => p.get('minPrice'));
  assert.equal(first.get('priceMatch'), 'OVERLAP');
  assert.equal(first.get('priceUnit'), 'PER_ITEM');
  await expect(cold.getByRole('button', { name: 'Bỏ điều kiện đ/món' })).toBeVisible();
  console.log('PASS [2] Cold URL restores unit and requests OVERLAP');

  await cold.getByText('Bộ lọc nâng cao', { exact: true }).click();
  await cold.setViewportSize({ width: 375, height: 812 });
  await cold.waitForTimeout(200);
  const dims = await cold.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(dims.sw <= dims.iw, `Horizontal overflow at 375px: ${dims.sw} > ${dims.iw}`);
  assert.deepEqual(errors, []);
  console.log('PASS [3] 375px without overflow, errors=0');
} finally {
  await browser.close();
  await server.close();
}
