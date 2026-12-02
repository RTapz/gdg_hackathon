'use strict';

const MINUTE_MS = 60 * 1000;

/** "HH:MM" → minutes since midnight. */
function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/**
 * Work out whether a room is open at a given time.
 *
 * `hours` maps a weekday (0 = Sunday) to a list of `{ open, close }` intervals in local "HH:MM".
 * A close time at or before the open time means the room closes after midnight (e.g. 07:00–02:00).
 *
 * @returns {{ open: true, closeAt: number, closeLabel: string } | { open: false, opensLabel: string }}
 */
function openInfo(hours, at) {
  const date = new Date(at);
  const minutes = date.getHours() * 60 + date.getMinutes();
  const weekday = date.getDay();
  const dayStart = new Date(date);
  dayStart.setHours(0, 0, 0, 0);

  for (const interval of hours[weekday] || []) {
    const open = toMinutes(interval.open);
    const close = toMinutes(interval.close);
    const overnight = close <= open;
    if (minutes >= open && (overnight || minutes < close)) {
      const closeAt = dayStart.getTime() + (overnight ? close + 1440 : close) * MINUTE_MS;
      return { open: true, closeAt, closeLabel: interval.close };
    }
  }

  // Still inside yesterday's overnight interval?
  for (const interval of hours[(weekday + 6) % 7] || []) {
    const open = toMinutes(interval.open);
    const close = toMinutes(interval.close);
    if (close <= open && minutes < close) {
      return { open: true, closeAt: dayStart.getTime() + close * MINUTE_MS, closeLabel: interval.close };
    }
  }

  for (let offset = 0; offset < 8; offset++) {
    for (const interval of hours[(weekday + offset) % 7] || []) {
      if (offset > 0 || toMinutes(interval.open) > minutes) {
        const day = offset === 0 ? 'today ' : offset === 1 ? 'tomorrow ' : '';
        return { open: false, opensLabel: day + interval.open };
      }
    }
  }
  return { open: false, opensLabel: 'not scheduled' };
}

module.exports = { openInfo, toMinutes, MINUTE_MS };
