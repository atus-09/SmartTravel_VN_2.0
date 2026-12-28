import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatPlacePriceDisplay,
  isNonEventOffering,
  placeMatchesPriceCriteria,
  priceEntryMatches,
} from '../src/shared/pricing/priceOverlap.ts';

const fmt = (n, c) => `${n} ${c}`;

test('P3-01..P3-08 OVERLAP matrix for 100k-200k PER_ITEM', () => {
  const base = { minPrice: 100_000, maxPrice: 200_000, priceUnit: 'PER_ITEM' };
  assert.equal(priceEntryMatches({ price_min: 50_000, price_max: 150_000, price_unit: 'PER_ITEM', price_status: 'VERIFIED' }, base), true);
  assert.equal(priceEntryMatches({ price_min: 200_000, price_max: 300_000, price_unit: 'PER_ITEM', price_status: 'VERIFIED' }, base), true);
  assert.equal(priceEntryMatches({ price_min: 250_000, price_max: 350_000, price_unit: 'PER_ITEM', price_status: 'VERIFIED' }, base), false);
  assert.equal(priceEntryMatches({ price_min: 150_000, price_max: 150_000, price_unit: 'PER_TICKET', price_status: 'VERIFIED' }, base), false);
  assert.equal(priceEntryMatches({ price_min: 150_000, price_max: 150_000, price_unit: 'PER_NIGHT', price_status: 'VERIFIED' }, base), false);
  // P3-05: two separate offerings 50k and 250k must NOT cross-join
  assert.equal(placeMatchesPriceCriteria({
    price_status: 'UNKNOWN',
    offerings: [
      { type: 'SERVICE', status: 'PUBLISHED', price_min: 50_000, price_max: 50_000, price_unit: 'PER_ITEM', price_status: 'VERIFIED' },
      { type: 'SERVICE', status: 'PUBLISHED', price_min: 250_000, price_max: 250_000, price_unit: 'PER_ITEM', price_status: 'VERIFIED' },
    ],
  }, base), false);
  // P3-06: UNKNOWN with leftover 150k hidden unless includeUnknownPrice=true
  assert.equal(priceEntryMatches({ price_min: 150_000, price_status: 'UNKNOWN' }, base), false);
  assert.equal(priceEntryMatches({ price_min: 150_000, price_status: 'UNKNOWN' }, { ...base, includeUnknownPrice: true }), true);
  // P3-07: open upper & open lower
  assert.equal(priceEntryMatches({ price_min: 50_000, price_max: null, price_unit: 'PER_ITEM', price_status: 'VERIFIED' }, base), true);
  assert.equal(priceEntryMatches({ price_min: null, price_max: 150_000, price_unit: 'PER_ITEM', price_status: 'VERIFIED' }, base), true);
  // P3-08: FREE excluded from 100k-200k; FREE matches freeOnly ignoring unit
  assert.equal(priceEntryMatches({ price_min: 0, price_max: 0, price_unit: 'PER_TICKET', price_status: 'FREE' }, base), false);
  assert.equal(priceEntryMatches({ price_min: 0, price_max: 0, price_unit: 'PER_TICKET', price_status: 'FREE' }, { freeOnly: true, priceUnit: 'PER_ITEM' }), true);
});

test('P3-03 excludes EVENT offerings and formats display labels consistently', () => {
  assert.equal(isNonEventOffering({ type: 'EVENT' }), false);
  assert.equal(isNonEventOffering({ item_type: 'EVENT' }), false);
  assert.equal(isNonEventOffering({ type: 'SERVICE' }), true);
  assert.equal(placeMatchesPriceCriteria({
    price_status: 'UNKNOWN',
    offerings: [
      { type: 'EVENT', status: 'PUBLISHED', price_min: 150_000, price_max: 150_000, price_unit: 'PER_ITEM', price_status: 'VERIFIED' },
    ],
  }, { minPrice: 100_000, maxPrice: 200_000, priceUnit: 'PER_ITEM' }), false);

  assert.equal(formatPlacePriceDisplay({ price_min: 150_000, price_status: 'UNKNOWN' }, 'vi', fmt), 'Chưa cập nhật giá');
  assert.equal(formatPlacePriceDisplay({ price_min: 150_000, price_status: 'UNKNOWN' }, 'en', fmt), 'Price not updated');
  assert.equal(formatPlacePriceDisplay({ price_min: 0, price_status: 'FREE' }, 'vi', fmt), 'Miễn phí');
  assert.equal(formatPlacePriceDisplay({ price_min: 40_000, price_max: 70_000, price_unit: 'PER_ITEM', price_status: 'VERIFIED' }, 'vi', fmt), '40.000–70.000đ/món');
  assert.equal(formatPlacePriceDisplay({ price_min: 30_000, price_max: 60_000, price_unit: 'PER_TICKET', price_status: 'VERIFIED' }, 'vi', fmt), '30.000–60.000đ/vé');
  assert.equal(formatPlacePriceDisplay({ price_min: null, price_max: 150_000, price_unit: 'PER_ITEM', price_status: 'VERIFIED' }, 'vi', fmt), 'Đến 150.000đ/món');
  assert.equal(formatPlacePriceDisplay({ price_min: 50_000, price_max: null, price_unit: 'PER_ITEM', price_status: 'VERIFIED' }, 'vi', fmt), 'Từ 50.000đ/món');
});
