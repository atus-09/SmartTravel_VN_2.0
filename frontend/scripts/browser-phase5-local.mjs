import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const FRONTEND_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TINY_PNG_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const MEDIA_ID = '40000000-0000-4000-8000-000000000001';
const MEDIA_KEY = `public/${MEDIA_ID}`;

const TAGS = [
  { id: '30000000-0000-0000-0000-000000000003', code: 'heritage', name: 'Di sản', active: true },
  { id: '30000000-0000-0000-0000-000000000011', code: 'di-tich', name: 'Di tích lịch sử', active: true },
  { id: '30000000-0000-0000-0000-000000000012', code: 'lang-nghe', name: 'Làng nghề truyền thống', active: true },
  { id: '30000000-0000-0000-0000-000000000013', code: 'am-thuc-dia-phuong', name: 'Ẩm thực địa phương', active: true },
  { id: '30000000-0000-0000-0000-000000000014', code: 'chua-dinh', name: 'Chùa & đình cổ', active: true },
  { id: '30000000-0000-0000-0000-000000000015', code: 'trai-nghiem-dia-phuong', name: 'Trải nghiệm địa phương', active: true },
];

const PLACES = [
  {
    place_id: 'p-dinh',
    name: 'Đình Linh Đông',
    name_en: 'Linh Dong Communal House',
    address: 'Thủ Đức, TP.HCM',
    description: 'Di tích văn hóa địa phương tại Thủ Đức.',
    status: 'PUBLISHED',
    version: 1,
    latitude: 10.8501,
    longitude: 106.7623,
    category_ids: [],
    tag_ids: ['30000000-0000-0000-0000-000000000014'],
    destination_ids: [],
    media_keys: [MEDIA_KEY],
    media: [
      {
        media_id: MEDIA_ID,
        object_key: MEDIA_KEY,
        author: 'Nguyễn Văn A',
        license: 'CC-BY-SA-4.0',
        source_page_url: 'https://commons.wikimedia.org/wiki/File:DinhLinhDong.jpg',
      },
    ],
    opening_hours: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
      weekday,
      open: '07:00',
      close: '18:00',
      overnight: false,
    })),
    price_status: 'FREE',
    price_min: 0,
    price_max: 0,
    currency: 'VND',
  },
  {
    place_id: 'p-heritage-only',
    name: 'Bảo tàng Di Sản Chung',
    name_en: 'General Heritage Museum',
    address: 'Quận 1, TP.HCM',
    description: 'General museum with legacy heritage tag only.',
    status: 'PUBLISHED',
    version: 1,
    latitude: 10.7798,
    longitude: 106.6990,
    category_ids: [],
    tag_ids: ['30000000-0000-0000-0000-000000000003'],
    destination_ids: [],
    media_keys: [MEDIA_KEY],
    opening_hours: [],
    price_status: 'UNKNOWN',
    currency: 'VND',
  },
];

const server = await createServer({ root: FRONTEND_ROOT, server: { host: '127.0.0.1', port: 5194 } });
await server.listen();
const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, '');
const browser = await chromium.launch();

async function setupRoutes(page) {
  await page.route(url => url.pathname.startsWith('/data/'), route => route.fulfill({ json: [] }));
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes('/media/')) return route.fulfill({ contentType: 'image/png', body: TINY_PNG_BYTES });
    if (path.endsWith('/tags')) return route.fulfill({ json: { items: TAGS, next_cursor: null } });
    if (path.endsWith('/places/p-dinh')) return route.fulfill({ json: PLACES[0] });
    if (path.endsWith('/places')) return route.fulfill({ json: { items: PLACES, next_cursor: null } });
    return route.fulfill({ json: { items: [], next_cursor: null } });
  });
}

try {
  // 1. P5-07: ExploreSection "Du lịch địa phương" 5 chips + OSM/ODbL attribution + no overlap with legacy "Di sản"
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await setupRoutes(page);

    await page.goto(`${baseUrl}/kham-pha`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('explore-local-tourism')).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('explore-osm-attribution')).toContainText('OpenStreetMap (ODbL)');
    const osmLink = page.getByTestId('explore-osm-attribution').locator('a');
    assert.equal(await osmLink.getAttribute('href'), 'https://www.openstreetmap.org/copyright');
    assert.equal(await osmLink.getAttribute('rel'), 'noopener noreferrer');

    const chipCount = await page.locator('[data-local-tag]').count();
    assert.equal(chipCount, 5, 'Must render exactly 5 local cultural tag chips');

    // Click "chua-dinh" -> shows Đình Linh Đông, excludes legacy heritage-only museum
    await page.locator('[data-local-tag="chua-dinh"]').click();
    await expect(page.locator('.journey-destinations')).toContainText('Đình Linh Đông');
    assert.equal(await page.locator('.journey-destinations').getByText('Bảo tàng Di Sản Chung').count(), 0);

    // 2. P5-05 & P5-06: Open PlaceDetailPage -> verify photo author/license/source_page_url, Google Maps link, structured 7-day opening hours
    await page.locator('.journey-destinations').getByText('Đình Linh Đông').click();
    await expect(page.getByTestId('place-photo-attribution')).toBeVisible({ timeout: 10000 });
    const attrText = await page.getByTestId('place-photo-attribution').innerText();
    assert.ok(attrText.includes('Nguyễn Văn A') && attrText.includes('CC-BY-SA-4.0'), `Missing attribution: ${attrText}`);
    const srcLink = page.getByTestId('place-photo-attribution').locator('a');
    assert.equal(await srcLink.getAttribute('href'), 'https://commons.wikimedia.org/wiki/File:DinhLinhDong.jpg');
    assert.equal(await srcLink.getAttribute('rel'), 'noopener noreferrer');

    const gmapsLink = page.getByTestId('place-google-maps-link');
    assert.ok((await gmapsLink.getAttribute('href'))?.startsWith('https://www.google.com/maps/search/?api=1&query=10.8501,106.7623'));
    assert.equal(await gmapsLink.getAttribute('rel'), 'noopener noreferrer');

    await expect(page.getByTestId('place-opening-hours')).toContainText('Hằng ngày: 07:00–18:00');
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log('PASS [1] P5-05/06/07 local tourism 5 chips, OSM/ODbL, photo license, Google Maps, structured opening hours (VI)');
  }

  // 3. EN structured opening hours + Responsive 375x812 VI/EN x Light/Dark
  for (const [locale, theme] of [['vi', 'light'], ['vi', 'dark'], ['en', 'light'], ['en', 'dark']]) {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(([loc, th]) => {
      localStorage.setItem('smarttravel.locale', loc);
      localStorage.setItem('smarttravel.theme', th);
    }, [locale, theme]);
    await setupRoutes(page);
    await page.goto(`${baseUrl}/kham-pha`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('explore-local-tourism')).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(200);
    const sw = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
    assert.ok(sw.scrollWidth <= sw.innerWidth + 1, `Overflow on ${locale}/${theme}: ${JSON.stringify(sw)}`);
    if (locale === 'en' && theme === 'dark') {
      await page.locator('.journey-destinations').getByText('Linh Dong Communal House').click();
      await expect(page.getByTestId('place-opening-hours')).toContainText('Daily: 07:00–18:00', { timeout: 10000 });
      await expect(page.getByTestId('place-google-maps-link')).toContainText('View on Google Maps');
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log('PASS [2] Responsive 375x812 VI/EN x Light/Dark & EN PlaceDetailPage (0 overflow, 0 errors)');
} finally {
  await browser.close();
  await server.close();
}
