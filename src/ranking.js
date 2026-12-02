'use strict';

/** Vibes from quietest to loudest. "loud" from reports is treated as "lively". */
const VIBES = ['silent', 'quiet', 'chatter', 'lively'];
const vibeIndex = (vibe) => VIBES.indexOf(vibe === 'loud' ? 'lively' : vibe);

const DEFAULT_PREFS = Object.freeze({
  vibes: ['silent', 'quiet'],
  needsOutlets: false,
  roomType: 'any',
  stayMinutes: 120,
  quietOnlyAlerts: false,
});

/**
 * Rank other rooms as "next best" for a student. Pure function: no I/O, easy to unit test.
 *
 * @param {object[]} rooms          Room views (see server `roomView`).
 * @param {object}   options
 * @param {object}   options.prefs           Student preferences (DEFAULT_PREFS shape).
 * @param {string}   [options.currentRoomId] Room the student is in or looking at.
 * @param {string}   [options.reason]        "too_loud" | "too_quiet" | "full" | "closing" | "other".
 * @param {string[]} [options.favouriteRoomIds]
 * @param {number}   [options.limit=3]
 * @returns {{ room: object, score: number, reasons: string[] }[]}
 */
function rankRooms(rooms, { prefs = DEFAULT_PREFS, currentRoomId = null, reason = null, favouriteRoomIds = [], limit = 3 } = {}) {
  const current = rooms.find((r) => r.id === currentRoomId) || null;
  const minOpenMinutes = Math.min(prefs.stayMinutes, 60);

  const candidates = rooms.filter((room) => {
    if (room.id === currentRoomId || !room.open) return false;
    if (room.closesInMin < minOpenMinutes) return false;
    const seatSoon = room.soonestLeaveMin !== null && room.soonestLeaveMin <= 15;
    if (room.freeCount === 0 && !seatSoon) return false;
    if (prefs.roomType !== 'any' && room.type !== prefs.roomType) return false;
    if (prefs.needsOutlets && !room.outlets) return false;
    if (current && reason === 'too_loud' && vibeIndex(room.vibe) >= vibeIndex(current.vibe)) return false;
    if (current && reason === 'too_quiet' && vibeIndex(room.vibe) <= vibeIndex(current.vibe)) return false;
    return true;
  });

  return candidates
    .map((room) => {
      const reasons = [];
      let score = 0;

      const vibeDistance = Math.min(...prefs.vibes.map((v) => Math.abs(vibeIndex(v) - vibeIndex(room.vibe))));
      if (vibeDistance === 0) {
        score += 40;
        reasons.push('Matches your vibe');
      } else if (vibeDistance === 1) {
        score += 20;
      }

      score += Math.min(25, (room.freeCount + room.leavingSoonCount * 0.5) * 4);
      reasons.push(room.freeCount ? `${room.freeCount} free` : `Seat free in ~${room.soonestLeaveMin} min`);

      if (current && current.buildingId === room.buildingId && current.floor === room.floor) {
        score += 15;
        reasons.push('Same floor');
      } else if (current && current.buildingId === room.buildingId) {
        score += 10;
        reasons.push('Same building');
      } else {
        score += 5;
      }

      score += Math.min(10, (room.closesInMin / prefs.stayMinutes) * 10);
      reasons.push(`Open till ${room.closeLabel}`);

      if (favouriteRoomIds.includes(room.id)) {
        score += 10;
        reasons.push('Favourite');
      }
      return { room, score: Math.round(score), reasons };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

module.exports = { rankRooms, VIBES, DEFAULT_PREFS };
