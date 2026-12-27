import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const browser = await chromium.launch();
const errors = [];
const places = Array.from({ length: 16 }, (_, i) => ({
  place_id: 'place-' + i,
  name: 'Museum ' + i,
  rating_avg: i === 0 ? 5 : 4,
  review_count: 20,
  price_min: 10000 + i,
  latitude: i === 15 ? 20.001 : 21.0 + i * 0.05,
  longitude: 105.0,
}));
const response = {
  recommendation_request_id: 'ranking-id',
  results: [{ place_id: 'outside', rank: 1 }, { place_id: 'place-15', rank: 2 }],
};

try {
  for (const enabled of [true, false]) {
    process.env.VITE_AI_ENABLED = String(enabled);
    const server = await createServer({ server: { port: 5195, host: '127.0.0.1' } });
    await server.listen();
    try {
      const scenarios = enabled
        ? ['auto', 'locked', 'sort', 'filtered', 'stale', 'deferred', 'timeout', 'late', 'nearest_late_ai', 'nearest_provisional']
        : ['disabled'];
      for (const scenario of scenarios) {
        const context = await browser.newContext();
        const page = await context.newPage();
        page.on('pageerror', err => errors.push(err.message));

        if (scenario === 'nearest_late_ai' || scenario === 'nearest_provisional') {
          await page.addInitScript(() => {
            Object.defineProperty(navigator, 'geolocation', {
              configurable: true,
              value: {
                getCurrentPosition(success) {
                  success({
                    coords: { latitude: 20.0, longitude: 105.0, accuracy: 20 },
                    timestamp: Date.now(),
                  });
                },
                watchPosition() { return 0; },
                clearWatch() {},
              },
            });
          });
        }

        const ready = Promise.withResolvers();
        const page2Ready = Promise.withResolvers();
        let calls = 0;
        await page.route(url => url.pathname.startsWith('/data/'), route => route.fulfill({ json: { items: [] } }));
        await page.route(url => url.pathname.startsWith('/api/'), async route => {
          const parsedUrl = new URL(route.request().url());
          const path = parsedUrl.pathname;
          if (path.endsWith('/recommendations/rank')) {
            calls++;
            if (scenario === 'stale' && calls === 2) {
              return route.fulfill({ json: { ...response, results: [{ place_id: 'place-8', rank: 1 }] } });
            }
            await ready.promise;
            if (scenario === 'deferred') return route.fulfill({ status: 503, json: { code: 'FEATURE_DEFERRED' } });
            if (scenario === 'nearest_late_ai') {
              return route.fulfill({ json: { ...response, results: [{ place_id: 'place-0', rank: 1 }] } });
            }
            return route.fulfill({ json: response });
          }
          if (path.endsWith('/categories') && scenario === 'nearest_provisional') {
            return route.fulfill({
              json: {
                items: [{ category_id: 'c-att', code: 'attraction', name: 'Điểm tham quan', active: true }],
                next_cursor: null,
              },
            });
          }
          if (path.endsWith('/places') && scenario === 'nearest_provisional') {
            const cursor = parsedUrl.searchParams.get('cursor');
            if (!cursor) {
              return route.fulfill({
                json: {
                  items: Array.from({ length: 12 }, (_, i) => ({
                    place_id: 'far-' + i,
                    name: 'Far Place ' + i,
                    category_ids: ['c-att'],
                    rating_avg: 4.5,
                    review_count: 10,
                    latitude: 21.05 + i * 0.01,
                    longitude: 105.85,
                  })),
                  next_cursor: 'page-2',
                },
              });
            }
            await page2Ready.promise;
            return route.fulfill({
              json: {
                items: [
                  {
                    place_id: 'place-closest',
                    name: 'Closest Place',
                    category_ids: ['c-att'],
                    rating_avg: 4.0,
                    review_count: 5,
                    latitude: 20.0005,
                    longitude: 105.0,
                  },
                ],
                next_cursor: null,
              },
            });
          }
          return route.fulfill({ json: { items: path.endsWith('/places') ? places : [], next_cursor: null } });
        });

        await page.goto(
          server.resolvedUrls.local[0] +
            (scenario === 'stale'
              ? 'goi-y?visit_time=MORNING&min_rating=4.5'
              : scenario === 'filtered'
                ? 'goi-y?min_rating=4.5'
                : scenario === 'nearest_provisional'
                  ? 'goi-y'
                  : 'goi-y?visit_time=MORNING'),
          { waitUntil: 'domcontentloaded' },
        );

        const first = page.locator('#rec-results [data-place-id]').first();
        const sort = page.locator('#rec-results select');

        if (scenario === 'nearest_late_ai') {
          await expect(first).toHaveAttribute('data-place-id', 'place-0', { timeout: 20000 });
          await page.getByTestId('rec-nearest-btn').click();
          await expect(first).toHaveAttribute('data-place-id', 'place-15');
          await expect(first).toContainText('đường chim bay');
          ready.resolve();
          await page.waitForTimeout(450);
          await expect(first).toHaveAttribute('data-place-id', 'place-15');
          assert.equal(await page.getByRole('button', { name: 'Xem gợi ý mới' }).count(), 0);
          assert.deepEqual(errors, []);
          console.log('PASS', scenario);
          await context.close();
          continue;
        }

        if (scenario === 'nearest_provisional') {
          await page.getByTestId('nearby-three-groups').waitFor({ state: 'visible', timeout: 20000 });
          await page.getByTestId('rec-nearest-btn').click();
          await expect(page.getByTestId('rec-nearest-provisional')).toBeVisible({ timeout: 5000 });
          await expect(page.getByTestId('rec-nearest-provisional')).toContainText('Kết quả tạm thời');
          page2Ready.resolve();
          await expect(page.getByTestId('rec-nearest-provisional')).toBeHidden({ timeout: 10000 });
          await expect(first).toHaveAttribute('data-place-id', 'place-closest', { timeout: 10000 });
          assert.deepEqual(errors, []);
          console.log('PASS', scenario);
          await context.close();
          continue;
        }

        await expect(first).toHaveAttribute('data-place-id', 'place-0', { timeout: 20000 });
        assert.equal(calls, Number(enabled));
        if (scenario === 'stale') {
          await page.locator('#rec-results button[aria-label*="4.5"]').first().click();
          await expect(first).toHaveAttribute('data-place-id', 'place-8');
        }
        if (scenario === 'locked') await first.dispatchEvent('pointerdown');
        if (scenario === 'sort') await sort.selectOption('price');
        if (scenario === 'late') await page.waitForTimeout(3100);
        if (scenario === 'timeout') await expect(page.locator('#rec-results [role=status]')).toBeEmpty({ timeout: 9500 });
        ready.resolve();
        if (['locked', 'late'].includes(scenario)) {
          const apply = page.locator('#rec-results [role=status] button');
          await expect(apply).toBeVisible();
          await expect(first).toHaveAttribute('data-place-id', 'place-0');
          await apply.click();
        }
        await expect(page.locator('#rec-results [role=status]')).toBeEmpty();
        await expect(first).toHaveAttribute('data-place-id', ['auto', 'locked', 'late'].includes(scenario) ? 'place-15' : scenario === 'stale' ? 'place-8' : 'place-0');
        if (scenario === 'filtered') await expect(page.locator('#rec-results [data-place-id]')).toHaveCount(1);
        assert.deepEqual(errors, []);
        console.log('PASS', scenario);
        await context.close();
      }
    } finally {
      await server.close();
    }
  }
} finally {
  await browser.close();
}
