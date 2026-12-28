import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGoogleMapsPlaceUrl,
  extractPrimaryMediaAttribution,
  formatOpeningHoursDisplay,
} from '../src/shared/places/openingHours.ts';

test('formatOpeningHoursDisplay handles legacy strings, daily 7-day arrays, and overnight shifts (VI/EN)', () => {
  assert.deepEqual(formatOpeningHoursDisplay('08:00 - 17:00', 'vi'), ['08:00 - 17:00']);
  assert.deepEqual(formatOpeningHoursDisplay([], 'vi'), []);

  const sevenDays = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({
    weekday,
    open: '07:00',
    close: '21:00',
    overnight: false,
  }));
  assert.deepEqual(formatOpeningHoursDisplay(sevenDays, 'vi'), ['Hằng ngày: 07:00–21:00']);
  assert.deepEqual(formatOpeningHoursDisplay(sevenDays, 'en'), ['Daily: 07:00–21:00']);

  const mixed = [
    { weekday: 1, open: '08:00', close: '17:00', overnight: false },
    { weekday: 2, open: '08:00', close: '17:00', overnight: false },
    { weekday: 6, open: '22:00', close: '02:00', overnight: true },
  ];
  assert.deepEqual(formatOpeningHoursDisplay(mixed, 'vi'), [
    'T2, T3: 08:00–17:00',
    'T7: 22:00–02:00 (qua đêm)',
  ]);
  assert.deepEqual(formatOpeningHoursDisplay(mixed, 'en'), [
    'Mon, Tue: 08:00–17:00',
    'Sat: 22:00–02:00 (next day)',
  ]);
});

test('buildGoogleMapsPlaceUrl prefers finite coordinates and falls back safely to encoded address', () => {
  assert.equal(
    buildGoogleMapsPlaceUrl(10.8501, 106.7623, 'ignored'),
    'https://www.google.com/maps/search/?api=1&query=10.8501,106.7623',
  );
  assert.equal(
    buildGoogleMapsPlaceUrl(null, null, 'Chùa Châu Thới, Dĩ An'),
    'https://www.google.com/maps/search/?api=1&query=Ch%C3%B9a%20Ch%C3%A2u%20Th%E1%BB%9Bi%2C%20D%C4%A9%20An',
  );
  assert.equal(buildGoogleMapsPlaceUrl('', '', ''), '');
});

test('extractPrimaryMediaAttribution prefers structured media[] and rejects non-http URLs', () => {
  assert.deepEqual(
    extractPrimaryMediaAttribution({
      media: [
        { author: 'Alice', license: 'CC-BY-SA-4.0', source_page_url: 'https://commons.wikimedia.org/wiki/File:A.jpg' },
      ],
      image_author: 'Fallback',
    }),
    { author: 'Alice', license: 'CC-BY-SA-4.0', sourcePageUrl: 'https://commons.wikimedia.org/wiki/File:A.jpg' },
  );
  assert.deepEqual(
    extractPrimaryMediaAttribution({
      media: [{ author: 'Bob', license: 'CC0', source_page_url: 'javascript:alert(1)' }],
    }),
    { author: 'Bob', license: 'CC0', sourcePageUrl: '' },
  );
  assert.equal(extractPrimaryMediaAttribution({ media: [] }), null);
});
