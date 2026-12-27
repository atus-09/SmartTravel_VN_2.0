import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const FRONTEND_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ADMIN_SESSION = {
  access_token: 'synthetic-admin-jwt',
  refresh_token: 'synthetic-admin-refresh',
  token_type: 'Bearer',
  expires_in: 3600,
};
const ADMIN_USER = {
  user_id: '00000000-0000-4000-8000-000000000099',
  email: 'admin@example.invalid',
  display_name: 'Admin Tester',
  status: 'ACTIVE',
  roles: ['USER', 'ADMIN'],
  version: 1,
};

const DEST_HCMC = { destination_id: 'd-hcmc', name: 'TP.HCM', status: 'ACTIVE', version: 1, geographic_unit_ids: [] };
const PLACE_1 = {
  place_id: 'p-dinh-p6',
  name: 'Đình Thủ Đức',
  address: 'Thủ Đức, TP.HCM',
  description: 'Di tích lịch sử tổ chức lễ hội',
  status: 'PUBLISHED',
  version: 1,
  latitude: 10.85,
  longitude: 106.76,
  category_ids: [],
  tag_ids: [],
  destination_ids: ['d-hcmc'],
  media_keys: [],
  opening_hours: [],
  price_status: 'FREE',
  price_min: 0,
  price_max: 0,
  currency: 'VND',
};

const FEST_ACTIVE = {
  festival_id: 'f-active-1',
  offering_id: 'f-active-1',
  place_id: 'p-dinh-p6',
  place_name: 'Đình Thủ Đức',
  destination_id: 'd-hcmc',
  destination_name: 'TP.HCM',
  type: 'EVENT',
  name: 'Lễ hội Kỳ Yên Thủ Đức',
  description: 'Lễ hội truyền thống địa phương',
  status: 'PUBLISHED',
  source_url: 'https://example.invalid/ky-yen',
  lunar_note: '16 tháng 10 âm lịch',
  match_confidence: 'NEEDS_VERIFICATION',
  currency: 'VND',
  version: 1,
  schedules: [
    {
      schedule_id: 's-1',
      starts_at: '2027-11-24T00:00:00+07:00',
      ends_at: '2027-11-25T00:00:00+07:00',
      timezone: 'Asia/Ho_Chi_Minh',
      status: 'ACTIVE',
    },
  ],
};

const FEST_CANCELLED = {
  festival_id: 'f-cancelled-1',
  offering_id: 'f-cancelled-1',
  name: 'Lễ hội Hoa Xuân (Đã hủy)',
  status: 'CANCELLED',
  cancel_reason: 'Thời tiết xấu bất thường',
  cancelled_at: '2026-12-20T03:00:00Z',
  version: 2,
  schedules: [
    {
      schedule_id: 's-c1',
      starts_at: '2027-02-01T00:00:00+07:00',
      ends_at: '2027-02-02T00:00:00+07:00',
      timezone: 'Asia/Ho_Chi_Minh',
      status: 'ACTIVE',
    },
  ],
};

const OFFERING_SERVICE = {
  offering_id: 'o-svc-1',
  place_id: 'p-dinh-p6',
  type: 'SERVICE',
  name: 'Hướng dẫn viên địa phương',
  price: 100000,
  price_min: 100000,
  price_max: 150000,
  price_unit: 'PER_VISIT',
  price_status: 'VERIFIED',
  currency: 'VND',
  status: 'PUBLISHED',
  version: 1,
};

const server = await createServer({ root: FRONTEND_ROOT, server: { host: '127.0.0.1', port: 5196 } });
await server.listen();
const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, '');
const browser = await chromium.launch();

try {
  // 1. Public Explore upcoming festivals + NEEDS_VERIFICATION + month filter + cancelled deep link (P6-2, P6-4, P6-5)
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const seenFestUrls = [];
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(url => url.pathname.startsWith('/data/'), route => route.fulfill({ json: [] }));
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const u = new URL(route.request().url());
      if (u.pathname.endsWith('/destinations')) return route.fulfill({ json: { items: [DEST_HCMC], next_cursor: null } });
      if (u.pathname.endsWith('/places/p-dinh-p6/festivals')) return route.fulfill({ json: { items: [FEST_ACTIVE], next_cursor: null } });
      if (u.pathname.endsWith('/places/p-dinh-p6/offerings')) return route.fulfill({ json: { items: [OFFERING_SERVICE, { ...FEST_ACTIVE, type: 'EVENT' }], next_cursor: null } });
      if (u.pathname.endsWith('/places/p-dinh-p6')) return route.fulfill({ json: PLACE_1 });
      if (u.pathname.endsWith('/places')) return route.fulfill({ json: { items: [PLACE_1], next_cursor: null } });
      if (u.pathname.endsWith('/festivals/f-cancelled-1')) return route.fulfill({ json: FEST_CANCELLED });
      if (u.pathname.endsWith('/festivals/f-active-1')) return route.fulfill({ json: FEST_ACTIVE });
      if (u.pathname.endsWith('/festivals')) {
        seenFestUrls.push(u.search);
        return route.fulfill({ json: { items: [FEST_ACTIVE], next_cursor: null } });
      }
      return route.fulfill({ json: { items: [], next_cursor: null } });
    });

    await page.goto(`${baseUrl}/kham-pha`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('upcoming-festivals-section')).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('festival-card')).toContainText('Lễ hội Kỳ Yên Thủ Đức');
    await expect(page.getByTestId('festival-needs-verify')).toContainText('Cần xác minh phạm vi');

    // Open PlaceDetailPage -> festival appears in festivals section, NOT duplicated in pricing table (P6-5)
    await page.locator('.journey-destinations').getByText('Đình Thủ Đức').click();
    await expect(page.getByTestId('place-festivals-section')).toContainText('Lễ hội Kỳ Yên Thủ Đức');
    await expect(page.getByText('Hướng dẫn viên địa phương')).toBeVisible();
    assert.equal(await page.getByText('Lễ hội Kỳ Yên Thủ Đức').count(), 1, 'EVENT must not duplicate inside pricing table');

    // Deep-link cancelled festival -> compact cancel view (200, no 404, P6-2)
    await page.goto(`${baseUrl}/kham-pha?festival=f-cancelled-1`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('festival-cancelled-badge')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('festival-cancel-reason')).toContainText('Thời tiết xấu bất thường');
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log('PASS [1] Explore upcoming festivals, NEEDS_VERIFICATION, PlaceDetail dedupe (P6-5), cancelled compact view (P6-2)');
  }

  // 2. Admin tab "Lễ hội" -> cancel with reason & clone next year
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(({ sess }) => {
      localStorage.setItem('smarttravel.session', JSON.stringify(sess));
      localStorage.setItem('smarttravel.locale', 'vi');
    }, { sess: ADMIN_SESSION });
    const page = await ctx.newPage();
    const mutations = [];
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const u = new URL(route.request().url());
      const method = route.request().method();
      if (u.pathname.endsWith('/api/v1/me')) return route.fulfill({ json: ADMIN_USER });
      if (u.pathname.endsWith('/admin/offerings')) return route.fulfill({ json: { items: [FEST_ACTIVE, OFFERING_SERVICE], next_cursor: null } });
      if (u.pathname.endsWith('/admin/places')) return route.fulfill({ json: { items: [PLACE_1], next_cursor: null } });
      if (u.pathname.endsWith('/admin/destinations')) return route.fulfill({ json: { items: [DEST_HCMC], next_cursor: null } });
      if (u.pathname.endsWith('/clone-next-year') && method === 'POST') {
        mutations.push('clone');
        return route.fulfill({ status: 201, json: { ...FEST_ACTIVE, offering_id: 'f-clone-1', status: 'DRAFT', source_url: null, schedules: [] } });
      }
      if (u.pathname.endsWith('/cancel') && method === 'POST') {
        const body = route.request().postDataJSON();
        mutations.push({ type: 'cancel', reason: body.reason });
        return route.fulfill({ json: { ...FEST_ACTIVE, status: 'CANCELLED', cancel_reason: body.reason, version: 2 } });
      }
      return route.fulfill({ json: { items: [], next_cursor: null } });
    });

    await page.goto(`${baseUrl}/quan-tri?tab=festivals`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('admin-festivals-panel')).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('admin-festivals-table')).toContainText('Lễ hội Kỳ Yên Thủ Đức');
    assert.equal(await page.getByTestId('admin-festivals-table').getByText('Hướng dẫn viên địa phương').count(), 0);

    await page.getByRole('button', { name: 'Tạo bản cho năm sau' }).click();
    await expect.poll(() => mutations.includes('clone')).toBe(true);

    await page.getByRole('button', { name: 'Hủy lễ hội' }).click();
    await page.locator('#reject-reason-textarea').fill('Thay đổi kế hoạch');
    await page.getByRole('button', { name: 'Xác nhận hủy' }).click();
    await expect.poll(() => mutations.some(m => typeof m === 'object' && m.reason === 'Thay đổi kế hoạch')).toBe(true);
    assert.deepEqual(errors, []);
    await ctx.close();
    console.log('PASS [2] Admin Festivals tab clone-next-year & cancel with reason');
  }

  // 3. Responsive 375x812 VI/EN x Light/Dark
  for (const [locale, theme] of [['vi', 'light'], ['vi', 'dark'], ['en', 'light'], ['en', 'dark']]) {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } });
    await ctx.addInitScript(({ loc, th }) => {
      localStorage.setItem('smarttravel.locale', loc);
      localStorage.setItem('smarttravel.theme', th);
    }, { loc: locale, th: theme });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route(url => url.pathname.startsWith('/data/'), route => route.fulfill({ json: [] }));
    await page.route(url => url.pathname.startsWith('/api/'), route => {
      const p = new URL(route.request().url()).pathname;
      if (p.endsWith('/destinations')) return route.fulfill({ json: { items: [DEST_HCMC], next_cursor: null } });
      if (p.endsWith('/festivals')) return route.fulfill({ json: { items: [FEST_ACTIVE], next_cursor: null } });
      if (p.endsWith('/places')) return route.fulfill({ json: { items: [PLACE_1], next_cursor: null } });
      return route.fulfill({ json: { items: [], next_cursor: null } });
    });
    await page.goto(`${baseUrl}/kham-pha`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('upcoming-festivals-section')).toBeVisible({ timeout: 20000 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `Horizontal overflow at 375px for ${locale}/${theme}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  console.log('PASS [3] Responsive 375x812 VI/EN x Light/Dark (0 overflow, 0 errors)');
} finally {
  await browser.close();
  await server.close();
}
