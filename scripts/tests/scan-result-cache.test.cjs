'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Cache = require('../../scan-result-cache-v1.js');

test('effectiveSessionDate rolls back before 15:00 Taipei time and on weekends', () => {
  // Friday 2026-11-27 16:00 TPE -> 20261127
  assert.equal(Cache.effectiveSessionDate(new Date('2026-11-27T08:00:00Z')), '20261127');
  // Friday 2026-11-27 14:30 TPE -> Thursday 20261126
  assert.equal(Cache.effectiveSessionDate(new Date('2026-11-27T06:30:00Z')), '20261126');
  // Saturday 2026-11-28 10:00 TPE -> Friday 20261127
  assert.equal(Cache.effectiveSessionDate(new Date('2026-11-28T02:00:00Z')), '20261127');
  // Sunday 2026-11-29 11:00 TPE -> Friday 20261127
  assert.equal(Cache.effectiveSessionDate(new Date('2026-11-29T03:00:00Z')), '20261127');
  // Monday 2026-11-30 10:00 TPE (before 15:00) -> Friday 20261127
  assert.equal(Cache.effectiveSessionDate(new Date('2026-11-30T02:00:00Z')), '20261127');
  // Monday 2026-11-30 15:05 TPE (after 15:00) -> Monday 20261130
  assert.equal(Cache.effectiveSessionDate(new Date('2026-11-30T07:05:00Z')), '20261130');
});

test('encode/decode preserves circular references, Map, Set, Date, and special numbers', () => {
  const shared = { code: '2330', close: 2180 };
  const input = {
    dataDate: '2026-11-27',
    list: [shared, shared],
    lookup: new Map([['2330', shared]]),
    codes: new Set(['2330', '6614']),
    ts: new Date('2026-11-27T09:00:00.000Z'),
    special: [NaN, Infinity, -Infinity],
  };
  input.self = input;

  const roundTrip = Cache.decode(JSON.parse(JSON.stringify(Cache.encode(input))));
  assert.equal(roundTrip.dataDate, '2026-11-27');
  assert.equal(roundTrip.self, roundTrip);
  assert.equal(roundTrip.list[0], roundTrip.list[1]);
  assert.equal(roundTrip.lookup.get('2330'), roundTrip.list[0]);
  assert.ok(roundTrip.codes instanceof Set && roundTrip.codes.has('6614'));
  assert.ok(roundTrip.ts instanceof Date && roundTrip.ts.toISOString() === '2026-11-27T09:00:00.000Z');
  assert.ok(Number.isNaN(roundTrip.special[0]));
  assert.equal(roundTrip.special[1], Infinity);
  assert.equal(roundTrip.special[2], -Infinity);
});

test('dataDateOf extracts YYYYMMDD from all 4 strategy scan shapes', () => {
  assert.equal(Cache.dataDateOf({ tradeDate: '2026-11-27' }), '20261127');
  assert.equal(Cache.dataDateOf({ dataDate: '20261127' }), '20261127');
  assert.equal(Cache.dataDateOf({ marketBundleMeta: { targetTradeDate: '2026-11-27' } }), '20261127');
  assert.equal(Cache.dataDateOf({ candidates: [{ report: { closeDate: '2026-11-27' } }] }), '20261127');
});
