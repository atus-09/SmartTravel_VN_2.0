import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const FRONTEND_ROOT = fileURLToPath(new URL('..', import.meta.url));
const USER_SESSION = {
  access_token: 'synthetic-user-jwt',
  refresh_token: 'synthetic-user-refresh',
  token_type: 'Bearer',
  expires_in: 3600,
};
const USER = {
  user_id: '00000000-0000-4000-8000-000000000001',
  email: 'traveler@example.invalid',
  display_name: 'Traveler Tester',
  status: 'ACTIVE',
  roles: ['USER'],
  version: 1,
};

const TRIP_ID = 't-p7a-0001';
const DAY_1 = 'd-p7a-0105';
const DAY_2 = 'd-p7a-0106';
const PLACE_ID = 'p-p7a-temple';

const TRIP = {
  trip_id: TRIP_ID,
  name: 'Hành trình An Giang',
  start_date: '2027-01-05',
  end_date: '2027-01-06',
  timezone: 'Asia/Ho_Chi_Minh',
  currency: 'VND',
  budget: 1500000,
  state: 'PLANNED',
  default_transport_mode: 'MOTORBIKE',
  version: 2,
};

const DAYS = [
  { day_id: DAY_1, date: '2027-01-05', start_time: '08:00', version: 2 },
  { day_id: DAY_2, date: '2027-01-06', start_time: '08:00', version: 2 },
];

const FEST_MATCHES_INITIAL = [
  {
    match_id: 'm-1',
    trip_id: TRIP_ID,
    trip_destination_id: 'seg-ag',
    destination_name: 'An Giang',
    festival_id: 'f-1',
    schedule_id: 's-1',
    festival_name: 'Lễ hội Miếu Bà Chúa Xứ',
    place_id: PLACE_ID,
    place_name: 'Miếu Bà Chúa Xứ',
    matched_from: '2027-01-04T17:00:00Z',
    matched_until: '2027-01-04T19:00:00Z',
    match_confidence: 'NEEDS_VERIFICATION',
    match_status: 'ACTIVE',
    dismissed_at: null,
    added_item_id: null,
  },
  {
    match_id: 'm-noplace',
    trip_id: TRIP_ID,
    trip_destination_id: 'seg-ag',
    destination_name: 'An Giang',
    festival_id: 'f-2',
    schedule_id: 's-2',
    festival_name: 'Lễ hội chưa rõ địa điểm',
    place_id: null,
    place_name: null,
    matched_from: '2027-01-05T01:00:00Z',
    matched_until: '2027-01-05T05:00:00Z',
    match_confidence: 'CONFIRMED',
    match_status: 'ACTIVE',
    dismissed_at: null,
    added_item_id: null,
  },
  {
    match_id: 'm-cancelled',
    trip_id: TRIP_ID,
    trip_destination_id: 'seg-ag',
    destination_name: 'An Giang',
    festival_id: 'f-3',
    schedule_id: 's-3',
    festival_name: 'Đêm hội sông nước (Hủy)',
    place_id: PLACE_ID,
    place_name: 'Bến phà',
    cancel_reason: 'Thời tiết xấu',
    matched_from: '2027-01-05T11:00:00Z',
    matched_until: '2027-01-05T14:00:00Z',
    match_confidence: 'CONFIRMED',
    match_status: 'CANCELLED',
    dismissed_at: null,
    added_item_id: 'item-existing',
  },
  {
    match_id: 'm-stale',
    trip_id: TRIP_ID,
    trip_destination_id: 'seg-old',
    destination_name: 'Cần Thơ',
    festival_id: 'f-4',
    schedule_id: 's-4',
    festival_name: 'Lễ hội cũ không còn khớp',
    place_id: PLACE_ID,
    place_name: 'Bến Ninh Kiều',
    matched_from: '2027-01-05T02:00:00Z',
    matched_until: '2027-01-05T06:00:00Z',
    match_confidence: 'CONFIRMED',
    match_status: 'STALE',
    dismissed_at: null,
    added_item_id: null,
  },
];

const server = await createServer({ root: FRONTEND_ROOT, server: { host: '127.0.0.1', port: 5197 } });
await server.listen();
const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, '');
const browser = await chromium.launch();

try {
  // 1. Desktop banner rendering, add-to-itinerary (with Idempotency-Key + If-Match), dismiss, STALE hidden, CANCELLED/missing place rules
  {
    let tripVersion = 2;
    let matches = structuredClone(FEST_MATCHES_INITIAL);
    let catalogUnavailable = false;
    const items = [];
    const seenAddHeaders = [];
    const seenDismiss = [];
    const errors = [];

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(({ sess }) => {
      localStorage.setItem('smarttravel.auth', JSON.stringify(sess));
      localStorage.setItem('smarttravel.locale', 'vi');
    }, { sess: USER_SESSION });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(e.message));

    await page.route(url => url.pathname.startsWith('/data/'), route => route.fulfill({ json: [] }));
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const u = new URL(route.request().url());
      const method = route.request().method();
      if (u.pathname.endsWith('/api/v1/me')) return route.fulfill({ json: USER });
      if (u.pathname.endsWith(`/trips/${TRIP_ID}/festivals/m-1/add-to-itinerary`) && method === 'POST') {
        const hdrs = route.request().headers();
        seenAddHeaders.push({ ifMatch: hdrs['if-match'], idemp: hdrs['idempotency-key'] });
        tripVersion += 1;
        matches = matches.map(m => (m.match_id === 'm-1' ? { ...m, added_item_id: 'item-fest-1' } : m));
        const created = {
          item_id: 'item-fest-1',
          place_id: PLACE_ID,
          note: 'Lễ hội Miếu Bà Chúa Xứ',
          duration_minutes: 90,
          planned_start: null,
          activity_type: 'VISIT',
          locked: false,
          rank: 0,
          source_version: 1,
          snapshot: { place_id: PLACE_ID, name: 'Miếu Bà Chúa Xứ', latitude: 10.68, longitude: 105.08 },
          version: tripVersion,
        };
        items.push(created);
        return route.fulfill({ status: 201, headers: { ETag: String(tripVersion) }, json: created });
      }
      if (u.pathname.endsWith(`/trips/${TRIP_ID}/festivals/m-noplace/dismiss`) && method === 'POST') {
        seenDismiss.push('m-noplace');
        tripVersion += 1;
        matches = matches.map(m =>
          m.match_id === 'm-noplace' ? { ...m, dismissed_at: '2026-12-28T00:00:00Z' } : m,
        );
        return route.fulfill({ status: 200, headers: { ETag: String(tripVersion) }, json: matches.find(m => m.match_id === 'm-noplace') });
      }
      if (u.pathname.endsWith(`/trips/${TRIP_ID}/festivals`)) {
        return route.fulfill({ json: { items: matches, catalog_unavailable: catalogUnavailable } });
      }
      if (u.pathname.endsWith(`/trips/${TRIP_ID}/days`) && method === 'GET') {
        return route.fulfill({ json: { items: DAYS, next_cursor: null } });
      }
      if (u.pathname.endsWith(`/items`) && method === 'GET') {
        return route.fulfill({ json: { items: u.pathname.includes(DAY_1) ? items : [], next_cursor: null } });
      }
      if (u.pathname.endsWith(`/travel-legs`)) {
        return route.fulfill({ json: { items: [], next_cursor: null } });
      }
      if (u.pathname.endsWith(`/schedule`)) {
        return route.fulfill({ json: { day_id: DAY_1, warning_count: 0, items: [] } });
      }
      if (u.pathname.endsWith(`/trips/${TRIP_ID}`) && method === 'GET') {
        return route.fulfill({ headers: { ETag: String(tripVersion) }, json: { ...TRIP, version: tripVersion } });
      }
      return route.fulfill({ json: { items: [], next_cursor: null } });
    });

    await page.goto(`${baseUrl}/chuyen-di/${TRIP_ID}`, { waitUntil: 'domcontentloaded' });
    const banner = page.getByTestId('trip-festival-banner');
    await expect(banner).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('trip-festival-headline')).toContainText('Có 3 lễ hội tại An Giang trong thời gian bạn ở đó');
    // STALE hidden
    assert.equal(await banner.getByText('Lễ hội cũ không còn khớp').count(), 0);
    // NEEDS_VERIFICATION + CANCELLED badges visible
    await expect(page.getByTestId('trip-festival-needs-verify')).toContainText('Cần xác minh');
    await expect(page.getByTestId('trip-festival-cancelled')).toContainText('Đã hủy');
    // Only m-1 has Add button (m-noplace lacks place_id, m-cancelled is CANCELLED)
    assert.equal(await page.getByTestId('trip-festival-add-btn').count(), 1);

    // Add m-1 to itinerary
    await page.getByTestId('trip-festival-add-btn').click();
    await expect.poll(() => seenAddHeaders.length).toBe(1);
    assert.ok(seenAddHeaders[0].idemp, 'Idempotency-Key must be sent');
    assert.equal(seenAddHeaders[0].ifMatch, '"2"', 'If-Match must match current version');
    await expect(page.getByTestId('trip-festival-added')).toHaveCount(2); // m-cancelled already added + m-1

    // Dismiss m-noplace
    await banner.locator('[data-match-id="m-noplace"]').getByTestId('trip-festival-dismiss-btn').click();
    await expect.poll(() => seenDismiss.includes('m-noplace')).toBe(true);
    await expect(page.getByTestId('trip-festival-item')).toHaveCount(2);

    // Catalog unavailable fallback
    catalogUnavailable = true;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('trip-festival-unavailable')).toContainText('Chưa kiểm tra được lễ hội', { timeout: 20000 });
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log('PASS [1] TripFestivalBanner add (Idempotency-Key + If-Match), dismiss, STALE hidden, CANCELLED & missing place guards, 503 fallback');
  }

  // 2. Responsive 375x812 VI/EN x Light/Dark
  for (const [locale, theme] of [['vi', 'light'], ['vi', 'dark'], ['en', 'light'], ['en', 'dark']]) {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } });
    await ctx.addInitScript(({ sess, loc, th }) => {
      localStorage.setItem('smarttravel.auth', JSON.stringify(sess));
      localStorage.setItem('smarttravel.locale', loc);
      localStorage.setItem('smarttravel.theme', th);
    }, { sess: USER_SESSION, loc: locale, th: theme });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(url => url.pathname.startsWith('/data/'), route => route.fulfill({ json: [] }));
    await page.route(url => url.pathname.startsWith('/api/'), route => {
      const p = new URL(route.request().url()).pathname;
      if (p.endsWith('/api/v1/me')) return route.fulfill({ json: USER });
      if (p.endsWith(`/trips/${TRIP_ID}/festivals`)) return route.fulfill({ json: { items: FEST_MATCHES_INITIAL, catalog_unavailable: true } });
      if (p.endsWith(`/trips/${TRIP_ID}/days`)) return route.fulfill({ json: { items: DAYS, next_cursor: null } });
      if (p.endsWith(`/trips/${TRIP_ID}`)) return route.fulfill({ headers: { ETag: '2' }, json: TRIP });
      return route.fulfill({ json: { items: [], next_cursor: null } });
    });
    await page.goto(`${baseUrl}/chuyen-di/${TRIP_ID}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('trip-festival-banner')).toBeVisible({ timeout: 20000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `Horizontal overflow at 375px for ${locale}/${theme}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log('PASS [2] Responsive 375x812 VI/EN x Light/Dark (0 overflow, 0 errors)');
} finally {
  await browser.close();
  await server.close();
}
