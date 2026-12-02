'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openInfo } = require('../src/hours');

const everyDay = (intervals) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, intervals]));
const at = (h, m = 0) => new Date(2026, 11, 2, h, m).getTime(); // a Wednesday

test('is open inside a normal interval and reports the closing time', () => {
  const info = openInfo(everyDay([{ open: '08:00', close: '22:00' }]), at(12));
  assert.equal(info.open, true);
  assert.equal(info.closeLabel, '22:00');
  assert.equal(info.closeAt, at(22));
});

test('is closed before opening and says when it opens', () => {
  const info = openInfo(everyDay([{ open: '08:00', close: '22:00' }]), at(7, 30));
  assert.deepEqual(info, { open: false, opensLabel: 'today 08:00' });
});

test('handles closing after midnight', () => {
  const hours = everyDay([{ open: '07:00', close: '02:00' }]);
  assert.equal(openInfo(hours, at(23)).open, true);
  assert.equal(openInfo(hours, at(1, 30)).open, true, 'still open from the previous evening');
  assert.equal(openInfo(hours, at(3)).open, false);
});

test('a day with no intervals is closed and points to the next opening', () => {
  const hours = everyDay([{ open: '08:00', close: '20:00' }]);
  hours[3] = [];
  assert.deepEqual(openInfo(hours, at(12)), { open: false, opensLabel: 'tomorrow 08:00' });
});
