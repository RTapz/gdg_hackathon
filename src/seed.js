'use strict';

const { MINUTE_MS } = require('./hours');

const SEAT_ROWS = 'ABCDEFGH';
const pad = (n) => String(n).padStart(2, '0');
const toHHMM = (date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const everyDay = (intervals) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, intervals]));

/**
 * Demo data: two buildings, five rooms. Hours are generated relative to `startedAt`
 * so the demo always has one room closing soon and one closed for the day.
 */
function createSeed(startedAt = Date.now()) {
  const start = new Date(startedAt);

  const buildings = {
    lib: { id: 'lib', name: 'Main Library' },
    sci: { id: 'sci', name: 'Science Hall' },
  };

  const closedToday = everyDay([{ open: '08:00', close: '20:00' }]);
  closedToday[start.getDay()] = [];

  const roomDefs = [
    { id: 'lib-105', buildingId: 'lib', name: 'Room 105', floor: 1, type: 'study', intendedVibe: 'silent', outlets: true, rows: 3, cols: 4, hours: everyDay([{ open: '07:00', close: '02:00' }]) },
    { id: 'lib-204', buildingId: 'lib', name: 'Room 204', floor: 2, type: 'study', intendedVibe: 'quiet', outlets: false, rows: 4, cols: 4, hours: everyDay([{ open: '00:00', close: '23:59' }]) },
    { id: 'lib-lounge', buildingId: 'lib', name: 'Group Study Lounge', floor: 1, type: 'study', intendedVibe: 'lively', outlets: true, rows: 4, cols: 5, hours: everyDay([{ open: '00:00', close: '23:59' }]) },
    { id: 'sci-lab3', buildingId: 'sci', name: 'Lab 3', floor: 3, type: 'lab', intendedVibe: 'chatter', outlets: true, rows: 3, cols: 4, hours: everyDay([{ open: '00:00', close: toHHMM(new Date(startedAt + 40 * MINUTE_MS)) }]) },
    { id: 'sci-310', buildingId: 'sci', name: 'Room 310', floor: 3, type: 'study', intendedVibe: 'quiet', outlets: true, rows: 3, cols: 3, hours: closedToday },
  ];

  const rooms = {};
  for (const def of roomDefs) {
    const seats = {};
    for (let r = 0; r < def.rows; r++) {
      for (let c = 0; c < def.cols; c++) {
        const id = SEAT_ROWS[r] + (c + 1);
        seats[id] = { id, sessionId: null, leavingAt: null };
      }
    }
    rooms[def.id] = { ...def, seats };
  }

  /** Seats already taken by simulated students when the server starts. */
  const occupied = {
    'lib-105': ['A1', 'A2', 'B3', 'C1'],
    'lib-204': ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'C1', 'C2', 'C3', 'C4', 'D1', 'D2'],
    'lib-lounge': ['A1', 'A2', 'B1', 'B2', 'C3', 'D5'],
    'sci-lab3': ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'C1', 'C2', 'C3', 'C4'],
  };
  const leavingSoon = [
    { roomId: 'lib-204', seatId: 'D2', inMinutes: 15 },
    { roomId: 'sci-lab3', seatId: 'C4', inMinutes: 10 },
  ];
  const noiseReports = [
    { roomId: 'sci-lab3', answer: 'lively', count: 4 },
    { roomId: 'lib-105', answer: 'silent', count: 3 },
  ];

  return { buildings, rooms, occupied, leavingSoon, noiseReports };
}

module.exports = { createSeed };
