// Suggestions and Explore must stay usable while the API is down, hanging or waking up.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
const base = process.env.B2_FRONTEND_URL ?? 'http://127.0.0.1:5175';
const category = { id: '20000000-0000-0000-0000-000000000001', category_id: '20000000-0000-0000-0000-000000000001', name: 'Điểm tham quan', code: 'attraction' };
const place = (id, name) => ({ id, place_id: id, name, category_ids: [category.id], latitude: 21.03, longitude: 105.85, rating_avg: 4.5, review_count: 20 });
const snapshot = { schemaVersion: 1, generatedAt: new Date(Date.now() - 3 * 86400000).toISOString(), items: [place('saved-1', 'Saved landmark')], categories: [category] };
const browser = await chromium.launch();
const errors = [];
async function open(path, { saved, api }) {
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.route(url => url.pathname.startsWith('/data/'), route => route.request().url().endsWith('catalog-snapshot.json') && saved
    ? route.fulfill({ json: snapshot }) : route.fulfill({ json: { items: [] } }));
  await page.route(url => url.pathname.startsWith('/api/'), api);
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  return page;
}
const down = route => route.fulfill({ status: 400, json: { code: 'UNAVAILABLE' } });
try {
  const offline = await open('/goi-y', { saved: true, api: down });
  await expect(offline.locator('[data-place-id="saved-1"]').first()).toBeVisible();
  await expect(offline.getByText(/Chưa kết nối được máy chủ|Server unavailable/)).toBeVisible();
  await expect(offline.getByRole('alert')).toHaveCount(0);
  console.log('PASS suggestions show three-day-old saved places when the API is down');

  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const waking = await open('/goi-y', { saved: true, api: async route => {
    await gate;
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: { items: path.endsWith('/places') ? [place('live-1', 'Live landmark')] : path.endsWith('/categories') ? [category] : [], next_cursor: null } });
  } });
  await expect(waking.locator('[data-place-id="saved-1"]').first()).toBeVisible();
  release();
  await expect(waking.locator('[data-place-id="live-1"]').first()).toBeVisible();
  await expect(waking.locator('[data-place-id="saved-1"]')).toHaveCount(0);
  await expect(waking.getByText(/Dữ liệu đã lưu|Saved places/)).toHaveCount(0);
  console.log('PASS live places replace saved places without a reload');

  const none = await open('/goi-y', { saved: false, api: down });
  await expect(none.getByRole('alert')).toBeVisible();
  console.log('PASS without saved places a real failure is still reported');

  for (const path of ['/goi-y', '/kham-pha']) {
    const page = await open(path, { saved: false, api: () => {} });
    const notice = page.getByText(/Máy chủ đang khởi động|The server is starting/);
    await page.waitForTimeout(2000);
    await expect(notice).toHaveCount(0);
    await expect(notice).toBeVisible({ timeout: 8000 });
    console.log(`PASS ${path} explains a slow start instead of a silent skeleton`);
  }
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
