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

const TRIP_ID = 't-p7b-0001';
const DAY_1 = 'd-p7b-0105';
const FEST_CANCELLED_ID = 'f-p7b-cancelled';

const TRIP = {
  trip_id: TRIP_ID,
  name: 'Hành trình An Giang 7B',
  start_date: '2027-01-05',
  end_date: '2027-01-06',
  timezone: 'Asia/Ho_Chi_Minh',
  currency: 'VND',
  budget: 1500000,
  state: 'PLANNED',
  default_transport_mode: 'MOTORBIKE',
  version: 2,
};

const FEST_CANCELLED = {
  festival_id: FEST_CANCELLED_ID,
  offering_id: FEST_CANCELLED_ID,
  name: 'Lễ hội Sông nước (Đã hủy)',
  status: 'CANCELLED',
  cancel_reason: 'Thời tiết mưa bão',
  cancelled_at: '2026-12-27T03:00:00Z',
  version: 3,
  schedules: [
    {
      schedule_id: 's-c1',
      starts_at: '2027-01-05T01:00:00Z',
      ends_at: '2027-01-05T05:00:00Z',
      status: 'ACTIVE',
    },
  ],
};

const NOTIFICATIONS = [
  {
    notification_id: 'n-trip-cancel-1',
    notification_type: 'trip.festival.notification.requested.v1',
    category: 'TRIP',
    status_badge: 'CANCELLED',
    title: 'Lễ hội trong lịch trình đã bị hủy',
    body: 'Lễ hội Sông nước (Đã hủy) tại An Giang đã bị hủy. Mục lịch trình vẫn được giữ để bạn điều chỉnh.',
    object_id: TRIP_ID,
    trip_id: TRIP_ID,
    festival_id: FEST_CANCELLED_ID,
    notification_kind: 'CANCELLED_ADDED_ITEM',
    created_at: '2026-12-28T00:00:00Z',
    read: false,
    version: 1,
  },
  {
    notification_id: 'n-kyc-1',
    notification_type: 'catalog.business-claim.reviewed.v1',
    category: 'KYC',
    status_badge: 'APPROVED',
    title: 'KYC doanh nghiệp đã được duyệt',
    body: 'Tài khoản doanh nghiệp đã hoạt động.',
    object_id: 'c-1',
    created_at: '2026-12-27T00:00:00Z',
    read: true,
    version: 1,
  },
];

const server = await createServer({ root: FRONTEND_ROOT, server: { host: '127.0.0.1', port: 5198 } });
await server.listen();
const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, '');
const browser = await chromium.launch();

try {
  // 1. Desktop: preference Switch GET/PUT, TRIP tab filter, click notification -> /chuyen-di/:tripId?festival=:fid compact CANCELLED modal (no 404, P6-2, P7B-05)
  {
    let prefEnabled = true;
    const seenPrefPuts = [];
    const seenMarkedRead = [];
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
      if (u.pathname.endsWith('/me/notification-preferences') && method === 'GET') {
        return route.fulfill({ json: { festival_notifications_enabled: prefEnabled } });
      }
      if (u.pathname.endsWith('/me/notification-preferences') && method === 'PUT') {
        const body = route.request().postDataJSON();
        prefEnabled = Boolean(body.festival_notifications_enabled);
        seenPrefPuts.push(prefEnabled);
        return route.fulfill({ json: { festival_notifications_enabled: prefEnabled } });
      }
      if (u.pathname.endsWith('/read') && method === 'PATCH') {
        seenMarkedRead.push(u.pathname);
        return route.fulfill({ json: { ...NOTIFICATIONS[0], read: true, version: 2 } });
      }
      if (u.pathname.endsWith('/me/notifications')) {
        return route.fulfill({ json: { items: NOTIFICATIONS, next_cursor: null } });
      }
      if (u.pathname.endsWith(`/festivals/${FEST_CANCELLED_ID}`)) {
        return route.fulfill({ json: FEST_CANCELLED });
      }
      if (u.pathname.endsWith(`/trips/${TRIP_ID}/festivals`)) {
        return route.fulfill({ json: { items: [], catalog_unavailable: false } });
      }
      if (u.pathname.endsWith(`/trips/${TRIP_ID}/days`)) {
        return route.fulfill({ json: { items: [{ day_id: DAY_1, date: '2027-01-05', start_time: '08:00', version: 2 }], next_cursor: null } });
      }
      if (u.pathname.endsWith(`/trips/${TRIP_ID}`)) {
        return route.fulfill({ headers: { ETag: '2' }, json: TRIP });
      }
      return route.fulfill({ json: { items: [], next_cursor: null } });
    });

    await page.goto(`${baseUrl}/thong-bao`, { waitUntil: 'domcontentloaded' });
    const prefSwitch = page.getByTestId('festival-notif-switch');
    await expect(prefSwitch).toBeVisible({ timeout: 20000 });
    await expect(prefSwitch).toHaveAttribute('data-state', 'checked');

    // Toggle opt-out via Switch
    await prefSwitch.click();
    await expect.poll(() => seenPrefPuts).toEqual([false]);
    await expect(prefSwitch).toHaveAttribute('data-state', 'unchecked');

    // Filter TRIP tab hides KYC notification
    await page.getByRole('tab', { name: 'Chuyến đi & Lễ hội' }).click();
    await expect(page.getByText('Lễ hội trong lịch trình đã bị hủy')).toBeVisible();
    assert.equal(await page.getByText('KYC doanh nghiệp đã được duyệt').count(), 0);

    // Click deep-link button -> /chuyen-di/:tripId?festival=:fid opens compact CANCELLED modal (no 404)
    await page.getByTestId('notif-open-trip-festival').click();
    await expect(page).toHaveURL(new RegExp(`/chuyen-di/${TRIP_ID}\\?festival=${FEST_CANCELLED_ID}`));
    const modal = page.getByTestId('trip-festival-detail-modal');
    await expect(modal).toBeVisible({ timeout: 20000 });
    await expect(modal).toContainText('Lễ hội Sông nước (Đã hủy)');
    await expect(page.getByTestId('trip-festival-detail-cancelled')).toContainText('Đã hủy');
    await expect(modal).toContainText('Thời tiết mưa bão');
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log('PASS [1] NotificationPanel Switch opt-out, TRIP tab filter, and cancelled festival deep-link modal (P6-2, P7B-05)');
  }

  // 2. Responsive 375x812 VI/EN x Light/Dark on /thong-bao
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
      if (p.endsWith('/me/notification-preferences')) return route.fulfill({ json: { festival_notifications_enabled: true } });
      if (p.endsWith('/me/notifications')) return route.fulfill({ json: { items: NOTIFICATIONS, next_cursor: null } });
      return route.fulfill({ json: { items: [], next_cursor: null } });
    });
    await page.goto(`${baseUrl}/thong-bao`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('festival-notif-switch')).toBeVisible({ timeout: 20000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `Horizontal overflow at 375px for ${locale}/${theme}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log('PASS [2] Responsive 375x812 VI/EN x Light/Dark on /thong-bao (0 overflow, 0 errors)');
} finally {
  await browser.close();
  await server.close();
}
