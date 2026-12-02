'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rankRooms, DEFAULT_PREFS } = require('../src/ranking');

const room = (overrides) => ({
  id: 'r', buildingId: 'lib', floor: 1, type: 'study', outlets: true,
  open: true, closesInMin: 300, closeLabel: '22:00',
  freeCount: 5, leavingSoonCount: 0, soonestLeaveMin: null, vibe: 'quiet',
  ...overrides,
});

const rooms = [
  room({ id: 'current', vibe: 'lively' }),
  room({ id: 'silent', vibe: 'silent', floor: 1 }),
  room({ id: 'quiet-far', vibe: 'quiet', buildingId: 'sci' }),
  room({ id: 'loud', vibe: 'lively' }),
  room({ id: 'closed', vibe: 'silent', open: false, closesInMin: null }),
  room({ id: 'closing', vibe: 'silent', closesInMin: 20 }),
  room({ id: 'full', vibe: 'silent', freeCount: 0 }),
];

test('never suggests the current, closed, closing-soon or full rooms', () => {
  const ids = rankRooms(rooms, { currentRoomId: 'current' }).map((s) => s.room.id);
  for (const excluded of ['current', 'closed', 'closing', 'full']) assert.ok(!ids.includes(excluded), excluded);
});

test('"too loud" only suggests quieter rooms', () => {
  const ids = rankRooms(rooms, { currentRoomId: 'current', reason: 'too_loud' }).map((s) => s.room.id);
  assert.ok(!ids.includes('loud'));
  assert.equal(ids[0], 'silent');
});

test('prefers a vibe match on the same floor and explains why', () => {
  const [best] = rankRooms(rooms, { currentRoomId: 'current', prefs: { ...DEFAULT_PREFS, vibes: ['silent'] } });
  assert.equal(best.room.id, 'silent');
  assert.ok(best.reasons.includes('Matches your vibe'));
  assert.ok(best.reasons.includes('Same floor'));
});

test('respects the outlets and room type preferences', () => {
  const list = [room({ id: 'no-outlets', outlets: false }), room({ id: 'lab', type: 'lab' })];
  assert.deepEqual(rankRooms(list, { prefs: { ...DEFAULT_PREFS, needsOutlets: true } }).map((s) => s.room.id), ['lab']);
  assert.deepEqual(rankRooms(list, { prefs: { ...DEFAULT_PREFS, roomType: 'lab' } }).map((s) => s.room.id), ['lab']);
});

test('returns at most three suggestions', () => {
  const many = Array.from({ length: 6 }, (_, i) => room({ id: `r${i}` }));
  assert.equal(rankRooms(many).length, 3);
});
