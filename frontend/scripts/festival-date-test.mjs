import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyFestivalTiming,
  formatScheduleRange,
  getMonthRangeInclusive,
  safeFestivalSourceUrl,
} from '../src/shared/festivals/festivalDateUtils.ts';

test('getMonthRangeInclusive handles leap and non-leap February and December', () => {
  assert.deepEqual(getMonthRangeInclusive(2027, 1), { from: '2027-01-01', to: '2027-01-31' });
  assert.deepEqual(getMonthRangeInclusive(2028, 2), { from: '2028-02-01', to: '2028-02-29' });
  assert.deepEqual(getMonthRangeInclusive(2027, 2), { from: '2027-02-01', to: '2027-02-28' });
  assert.deepEqual(getMonthRangeInclusive(2027, 4), { from: '2027-04-01', to: '2027-04-30' });
});

test('classifyFestivalTiming differentiates CANCELLED, ONGOING, UPCOMING, ENDED', () => {
  const now = Date.parse('2027-01-05T10:00:00+07:00');
  assert.equal(classifyFestivalTiming([{ starts_at: '2027-01-05T00:00:00+07:00', ends_at: '2027-01-06T00:00:00+07:00', status: 'ACTIVE' }], 'CANCELLED', now), 'CANCELLED');
  assert.equal(classifyFestivalTiming([{ starts_at: '2027-01-05T00:00:00+07:00', ends_at: '2027-01-06T00:00:00+07:00', status: 'ACTIVE' }], 'PUBLISHED', now), 'ONGOING');
  assert.equal(classifyFestivalTiming([{ starts_at: '2027-01-06T00:00:00+07:00', ends_at: '2027-01-07T00:00:00+07:00', status: 'ACTIVE' }], 'PUBLISHED', now), 'UPCOMING');
  assert.equal(classifyFestivalTiming([{ starts_at: '2027-01-01T00:00:00+07:00', ends_at: '2027-01-05T00:00:00+07:00', status: 'ACTIVE' }], 'PUBLISHED', now), 'ENDED');
  assert.equal(classifyFestivalTiming([{ starts_at: '2027-01-05T00:00:00+07:00', ends_at: '2027-01-06T00:00:00+07:00', status: 'CANCELLED' }], 'PUBLISHED', now), 'ENDED');
});

test('formatScheduleRange formats all-day, timed, and overnight in Asia/Ho_Chi_Minh', () => {
  assert.equal(
    formatScheduleRange({ starts_at: '2027-01-04T17:00:00Z', ends_at: '2027-01-05T17:00:00Z' }, 'vi'),
    '05/01/2027 (Cả ngày)',
  );
  assert.equal(
    formatScheduleRange({ starts_at: '2027-01-04T17:00:00Z', ends_at: '2027-01-06T17:00:00Z' }, 'en'),
    '05/01/2027 – 06/01/2027 (All day)',
  );
  assert.equal(
    formatScheduleRange({ starts_at: '2027-01-05T01:00:00Z', ends_at: '2027-01-05T05:00:00Z' }, 'vi'),
    '05/01/2027, 08:00–12:00',
  );
  assert.equal(
    formatScheduleRange({ starts_at: '2027-01-04T15:00:00Z', ends_at: '2027-01-04T19:00:00Z' }, 'vi'),
    '04/01/2027 22:00 – 05/01/2027 02:00',
  );
  assert.equal(safeFestivalSourceUrl('javascript:alert(1)'), '');
  assert.equal(safeFestivalSourceUrl('https://example.invalid/source'), 'https://example.invalid/source');
});
