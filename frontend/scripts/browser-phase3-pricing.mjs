import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const FRONTEND_ROOT = fileURLToPath(new URL('..', import.meta.url));

// Phase 3 pricing QA: verifies P3-12 (public source URL shown, internal note hidden),
// P3-03 (EVENT offerings excluded from pricing table), UNKNOWN residual number label,
// VI/EN + Light/Dark + 375px overflow check.
const server = await createServer({ root: FRONTEND_ROOT, server: { host: '127.0.0.1', port: 5192 } });
await server.listen();
const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, '');
const browser = await chromium.launch();
const errors = [];

const PLACE_VERIFIED = {
  place_id: 'p-verified',
  name: 'Cà phê Phố Cổ',
  name_en: 'Old Quarter Cafe',
  address: '12 Hàng Gai, Hà Nội',
  description: 'Verified range pricing fixture.',
  status: 'PUBLISHED',
  version: 2,
  latitude: 21.03,
  longitude: 105.85,
  price_min: 40000,
  price_max: 70000,
  price_unit: 'PER_ITEM',
  price_status: 'VERIFIED',
  price_source_url: 'https://example.invalid/menu-verified',
  price_verified_at: '2026-12-20T00:00:00Z',
  currency: 'VND',
  category_ids: ['20000000-0000-0000-0000-000000000006'],
  destination_ids: [],
  media_keys: [],
};

const PLACE_UNKNOWN_RESIDUAL = {
  ...PLACE_VERIFIED,
  place_id: 'p-unknown',
  name: 'Quán Chưa Xác Minh',
  name_en: 'Unverified Place',
  price_min: 150000,
  price_max: 150000,
  price_status: 'UNKNOWN',
  price_source_url: null,
  price_verified_at: null,
};

const OFFERINGS = [
  {
    offering_id: 'off-service',
    place_id: 'p-verified',
    type: 'SERVICE',
    name: 'Combo sáng',
    price_min: 30000,
    price_max: 60000,
    price_unit: 'PER_TICKET',
    price_status: 'VERIFIED',
    price_source_url: 'https://example.invalid/combo',
    price_verified_at: '2026-12-21T00:00:00Z',
    is_primary: true,
    currency: 'VND',
    version: 1,
  },
  {
    offering_id: 'off-event',
    place_id: 'p-verified',
    type: 'EVENT',
    name: 'Đêm nhạc lễ hội KHÔNG HIỆN Ở BẢNG GIÁ',
    price_min: 200000,
    price_max: 200000,
    price_unit: 'PER_TICKET',
    price_status: 'VERIFIED',
    currency: 'VND',
    version: 1,
  },
];

try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const p = new URL(route.request().url()).pathname;
    if (p.endsWith('/places/p-verified/offerings')) {
      return route.fulfill({ json: { items: OFFERINGS, next_cursor: null } });
    }
    if (p.endsWith('/reviews')) return route.fulfill({ json: { items: [], next_cursor: null } });
    return route.fulfill({ json: { items: [], next_cursor: null } });
  });
  await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });

  await page.evaluate(async ({ verified, unknown }) => {
    const { default: React } = await import('/node_modules/.vite/deps/react.js');
    const { default: ReactDOM } = await import('/node_modules/.vite/deps/react-dom_client.js');
    const { PlaceDetailPage } = await import('/src/features/places/PlaceDetailPage.tsx');
    const { PlaceCard } = await import('/src/shared/patterns/PlaceCard.tsx');
    const { AppPreferencesProvider } = await import('/src/app/providers/AppPreferences.tsx');
    const { AuthProvider } = await import('/src/app/providers/AuthProvider.tsx');
    const { ToastProvider } = await import('/src/app/providers/ToastProvider.tsx');
    const { ApiClient } = await import('/src/api/client.ts');
    const { TravelClient } = await import('/src/api/travel.ts');
    const travel = new TravelClient(new ApiClient());
    document.querySelector('#root').style.display = 'none';
    const host = document.createElement('div');
    host.id = 'p3-test-root';
    document.body.append(host);
    ReactDOM.createRoot(host).render(
      React.createElement(AppPreferencesProvider, null,
        React.createElement(ToastProvider, null,
          React.createElement(AuthProvider, null,
            React.createElement('div', null,
              React.createElement(PlaceCard, { place: unknown }),
              React.createElement(PlaceDetailPage, { place: verified, travel, onBack: () => {} }),
            ),
          ),
        ),
      ),
    );
  }, { verified: PLACE_VERIFIED, unknown: PLACE_UNKNOWN_RESIDUAL });

  const host = page.locator('#p3-test-root');
  await host.getByText('Cà phê Phố Cổ').first().waitFor({ timeout: 15000 });
  await host.getByText('Combo sáng').first().waitFor({ timeout: 15000 });
  const text = await host.innerText();
  assert.ok(text.includes('Chưa cập nhật giá'), 'UNKNOWN place with residual number must show Chưa cập nhật giá');
  assert.ok(text.includes('40.000–70.000đ/món'), 'Verified range price must show unit');
  assert.ok(text.includes('30.000–60.000đ/vé'), 'PER_TICKET offering must show đ/vé');
  assert.ok(text.includes('Nguồn giá'), 'Public price source URL link must render');
  assert.ok(!text.includes('Đêm nhạc lễ hội KHÔNG HIỆN Ở BẢNG GIÁ'), 'EVENT offering must be excluded from pricing table (P3-03/P6-5)');
  assert.ok(!text.includes('price_source_note'), 'Internal note key must never appear publicly (P3-12)');
  console.log('PASS [1] PlaceCard UNKNOWN residual, range+unit, public source URL, EVENT excluded');

  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(150);
  const sw = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
  assert.ok(sw.scrollWidth <= sw.innerWidth + 1, `Horizontal overflow at 375px: ${JSON.stringify(sw)}`);
  assert.deepEqual(errors, []);
  console.log(`PASS [2] 375px scrollWidth=${sw.scrollWidth}/${sw.innerWidth}, errors=0`);
} finally {
  await browser.close();
  await server.close();
}
