'use strict';

/**
 * SeatSnap MVP server.
 *
 * Zero dependencies: Node's http module, an in-memory store, and Server-Sent Events for live updates.
 * Run with `npm start` (or `node server.js`) and open http://localhost:3000.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { openInfo, MINUTE_MS } = require('./src/hours');
const { rankRooms, DEFAULT_PREFS } = require('./src/ranking');
const { createSeed } = require('./src/seed');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const LEAVE_GRACE_MIN = 30;   // auto sign-out this long after a leave alert
const MAX_SESSION_MIN = 180;  // safety net for students who never opted into leave detection
const STILL_HERE_LEAD_MIN = 10;
const CLOSING_WARNING_MIN = 15;
const LIVE_VIBE_WINDOW_MIN = 30;
const LIVE_VIBE_MIN_REPORTS = 3;
const LEAVING_STALE_MIN = 10;

// ---------------------------------------------------------------------------
// Clock (the demo controls can fast-forward it)
// ---------------------------------------------------------------------------
let clockOffsetMs = 0;
const now = () => Date.now() + clockOffsetMs;

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------
const seed = createSeed(Date.now());
const { buildings, rooms } = seed;
const sessions = {};      // sessionId → session
const userSession = {};   // uid → active sessionId
const reports = [];       // Quick Tap and "not for me" answers
const watches = {};       // uid → [{ roomId, seatId | null }]
const prefsByUser = {};   // uid → prefs
const alertsByUser = {};  // uid → recent alerts
let nextId = 1;

const isSimulated = (uid) => uid.startsWith('sim-');
const roomOpenInfo = (room, at = now()) => openInfo(room.hours, at);

function activeSession(uid) {
  const session = sessions[userSession[uid]];
  return session && session.state !== 'ended' ? session : null;
}

function createSession(uid, roomId, seatId) {
  const id = `s${nextId++}`;
  const startedAt = now();
  sessions[id] = {
    id, uid, roomId, seatId, startedAt,
    lastConfirmedAt: startedAt,
    maxUntil: startedAt + MAX_SESSION_MIN * MINUTE_MS,
    state: 'active',            // active | left_pending | ended
    leftDetectedAt: null,
    stillHereAskedAt: null,
    closingWarned: false,
  };
  const seat = rooms[roomId].seats[seatId];
  seat.sessionId = id;
  seat.leavingAt = null;
  userSession[uid] = id;
  return sessions[id];
}

const SIGN_OUT_MESSAGES = {
  auto_left: 'You were signed out automatically 30 min after leaving.',
  auto_timeout: 'You were signed out because we didn’t hear back.',
  room_closed: 'The room closed, so you were signed out.',
};

function endSession(session, reason) {
  if (!session || session.state === 'ended') return;
  session.state = 'ended';
  session.endedReason = reason;
  const seat = rooms[session.roomId].seats[session.seatId];
  if (seat.sessionId === session.id) {
    seat.sessionId = null;
    seat.leavingAt = null;
  }
  if (userSession[session.uid] === session.id) delete userSession[session.uid];
  if (SIGN_OUT_MESSAGES[reason]) alertUser(session.uid, { kind: 'signed_out', text: SIGN_OUT_MESSAGES[reason] });
  notifyWatchers(session.roomId, session.seatId, `Seat ${session.seatId} in ${rooms[session.roomId].name} is free now`, session.uid);
}

// Apply seed occupancy
for (const [roomId, seatIds] of Object.entries(seed.occupied)) {
  seatIds.forEach((seatId, i) => createSession(`sim-${roomId}-${i}`, roomId, seatId));
}
for (const { roomId, seatId, inMinutes } of seed.leavingSoon) {
  rooms[roomId].seats[seatId].leavingAt = now() + inMinutes * MINUTE_MS;
}
for (const { roomId, answer, count } of seed.noiseReports) {
  for (let i = 0; i < count; i++) reports.push({ uid: 'sim', roomId, question: 'noise', answer, at: now() - i * MINUTE_MS });
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------
function liveVibe(roomId) {
  const recent = reports.filter((r) => r.roomId === roomId && r.question === 'noise' && now() - r.at < LIVE_VIBE_WINDOW_MIN * MINUTE_MS);
  if (recent.length < LIVE_VIBE_MIN_REPORTS) return { vibe: null, count: recent.length };
  const weights = {};
  for (const r of recent) {
    const age = (now() - r.at) / (LIVE_VIBE_WINDOW_MIN * MINUTE_MS);
    const vibe = r.answer === 'loud' ? 'lively' : r.answer;
    weights[vibe] = (weights[vibe] || 0) + (1 - age * 0.5); // newer reports count more
  }
  const [vibe] = Object.entries(weights).sort((a, b) => b[1] - a[1])[0];
  return { vibe, count: recent.length };
}

function seatStatus(seat) {
  if (!seat.sessionId) return 'free';
  if (seat.leavingAt && seat.leavingAt > now() - LEAVING_STALE_MIN * MINUTE_MS) return 'leaving_soon';
  return 'taken';
}

function roomView(room) {
  const seats = Object.values(room.seats).map((seat) => ({
    id: seat.id,
    status: seatStatus(seat),
    leavingInMin: seat.leavingAt ? Math.max(0, Math.round((seat.leavingAt - now()) / MINUTE_MS)) : null,
  }));
  const leaving = seats.filter((s) => s.status === 'leaving_soon');
  const live = liveVibe(room.id);
  const hours = roomOpenInfo(room);
  return {
    id: room.id,
    name: room.name,
    buildingId: room.buildingId,
    buildingName: buildings[room.buildingId].name,
    floor: room.floor,
    type: room.type,
    outlets: room.outlets,
    rows: room.rows,
    cols: room.cols,
    seats,
    seatCount: seats.length,
    freeCount: seats.filter((s) => s.status === 'free').length,
    leavingSoonCount: leaving.length,
    soonestLeaveMin: leaving.length ? Math.min(...leaving.map((s) => s.leavingInMin)) : null,
    intendedVibe: room.intendedVibe,
    liveVibe: live.vibe,
    liveReports: live.count,
    vibe: live.vibe || room.intendedVibe,
    open: hours.open,
    closeLabel: hours.closeLabel,
    opensLabel: hours.opensLabel,
    closesInMin: hours.open ? Math.round((hours.closeAt - now()) / MINUTE_MS) : null,
    hours: room.hours,
  };
}

const allRoomViews = () => Object.values(rooms).map(roomView);
const prefsFor = (uid) => prefsByUser[uid] || { ...DEFAULT_PREFS };

function stateFor(uid) {
  const session = activeSession(uid);
  return {
    now: now(),
    clockOffsetMin: Math.round(clockOffsetMs / MINUTE_MS),
    rooms: allRoomViews(),
    session: session && {
      ...session,
      roomName: rooms[session.roomId].name,
      autoSignOutAt: session.leftDetectedAt ? session.leftDetectedAt + LEAVE_GRACE_MIN * MINUTE_MS : null,
    },
    watches: watches[uid] || [],
    prefs: prefsFor(uid),
  };
}

function suggestionsFor(uid, currentRoomId, reason) {
  return rankRooms(allRoomViews(), {
    prefs: prefsFor(uid),
    currentRoomId,
    reason,
    favouriteRoomIds: (watches[uid] || []).map((w) => w.roomId),
  });
}

// ---------------------------------------------------------------------------
// Live updates and alerts (Server-Sent Events)
// ---------------------------------------------------------------------------
const clients = new Set();

function broadcastUpdate() {
  for (const client of clients) client.res.write('event: update\ndata: {}\n\n');
}

function alertUser(uid, alert) {
  if (isSimulated(uid)) return;
  const full = { id: `a${nextId++}`, at: now(), ...alert };
  (alertsByUser[uid] = alertsByUser[uid] || []).push(full);
  alertsByUser[uid] = alertsByUser[uid].slice(-20);
  for (const client of clients) {
    if (client.uid === uid) client.res.write(`event: alert\ndata: ${JSON.stringify(full)}\n\n`);
  }
}

function notifyWatchers(roomId, seatId, text, exceptUid) {
  if (!roomOpenInfo(rooms[roomId]).open) return; // never alert about closed rooms
  for (const [uid, list] of Object.entries(watches)) {
    if (uid === exceptUid) continue;
    if (!list.some((w) => w.roomId === roomId && (w.seatId === null || w.seatId === seatId))) continue;
    if (prefsFor(uid).quietOnlyAlerts && !['silent', 'quiet'].includes(roomView(rooms[roomId]).vibe)) continue;
    alertUser(uid, { kind: 'watch', text, roomId });
  }
}

// ---------------------------------------------------------------------------
// Scheduler: closing time, leave grace period, safety net, stale "leaving soon"
// ---------------------------------------------------------------------------
function tick() {
  let changed = false;
  for (const session of Object.values(sessions)) {
    if (session.state === 'ended') continue;
    const room = rooms[session.roomId];
    const hours = roomOpenInfo(room);

    if (!hours.open) {
      endSession(session, 'room_closed');
      changed = true;
      continue;
    }
    if (!session.closingWarned && hours.closeAt - now() <= CLOSING_WARNING_MIN * MINUTE_MS) {
      session.closingWarned = true;
      alertUser(session.uid, { kind: 'closing', text: `${room.name} closes at ${hours.closeLabel}.` });
    }
    if (session.state === 'left_pending' && now() - session.leftDetectedAt >= LEAVE_GRACE_MIN * MINUTE_MS) {
      endSession(session, 'auto_left');
      changed = true;
      continue;
    }
    if (session.state === 'active' && !isSimulated(session.uid)) {
      if (!session.stillHereAskedAt && now() >= session.maxUntil - STILL_HERE_LEAD_MIN * MINUTE_MS) {
        session.stillHereAskedAt = now();
        alertUser(session.uid, { kind: 'still_here', text: `Still at ${room.name}? Let us know or we’ll free your seat.` });
        changed = true;
      }
      if (now() >= session.maxUntil + LEAVE_GRACE_MIN * MINUTE_MS) {
        endSession(session, 'auto_timeout');
        changed = true;
      }
    }
  }
  for (const room of Object.values(rooms)) {
    for (const seat of Object.values(room.seats)) {
      if (seat.leavingAt && seat.leavingAt < now() - LEAVING_STALE_MIN * MINUTE_MS) {
        seat.leavingAt = null;
        changed = true;
      }
    }
  }
  if (changed) broadcastUpdate();
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
const fail = (status, error, extra = {}) => [status, { error, ...extra }];

function validateSeatTarget(roomId, seatId) {
  const room = rooms[roomId];
  if (!room || !room.seats[seatId]) return fail(404, 'That seat doesn’t exist.');
  if (!roomOpenInfo(room).open) return fail(409, 'This room is closed right now.');
  if (room.seats[seatId].sessionId) return fail(409, 'That seat is already taken.');
  return null;
}

const routes = {
  // One seat per student: a student with a seat must switch, and only to a free seat.
  'POST /api/checkin': ({ uid, roomId, seatId }) => {
    const invalid = validateSeatTarget(roomId, seatId);
    if (invalid) return invalid;
    const current = activeSession(uid);
    if (current) {
      return fail(409, `You already have seat ${current.seatId} in ${rooms[current.roomId].name}. Switch seats instead.`, { code: 'has_seat' });
    }
    createSession(uid, roomId, seatId);
    return [200, { ok: true }];
  },

  'POST /api/switch': ({ uid, roomId, seatId }) => {
    const current = activeSession(uid);
    if (!current) return fail(409, 'You don’t have a seat to switch from.');
    if (current.roomId === roomId && current.seatId === seatId) return fail(409, 'That’s already your seat.');
    const invalid = validateSeatTarget(roomId, seatId);
    if (invalid) return invalid;
    endSession(current, 'switched');
    createSession(uid, roomId, seatId);
    return [200, { ok: true }];
  },

  'POST /api/checkout': ({ uid }) => {
    endSession(activeSession(uid), 'manual');
    return [200, { ok: true }];
  },

  'POST /api/report': ({ uid, question, answer, roomId: requestedRoomId }) => {
    const session = activeSession(uid);
    const roomId = (session && session.roomId) || requestedRoomId;
    if (!rooms[roomId]) return fail(400, 'Check in first to answer.');
    if (question === 'leaving' && session) {
      const seat = rooms[session.roomId].seats[session.seatId];
      if (answer === 'staying') {
        seat.leavingAt = null;
      } else {
        const minutes = Number(answer);
        seat.leavingAt = now() + minutes * MINUTE_MS;
        notifyWatchers(session.roomId, session.seatId, `Seat ${session.seatId} in ${rooms[session.roomId].name} frees up in ~${minutes} min`, uid);
      }
    }
    if (session) session.lastConfirmedAt = now();
    reports.push({ uid, roomId, question, answer, at: now() });
    return [200, { ok: true }];
  },

  'POST /api/not-for-me': ({ uid, roomId, reason }) => {
    if (!rooms[roomId]) return fail(404, 'Unknown room.');
    const implied = { too_loud: 'lively', too_quiet: 'silent' }[reason];
    if (implied) reports.push({ uid, roomId, question: 'noise', answer: implied, at: now() });
    reports.push({ uid, roomId, question: 'not_for_me', answer: reason, at: now() });
    return [200, { suggestions: suggestionsFor(uid, roomId, reason) }];
  },

  'POST /api/best': ({ uid }) => {
    const session = activeSession(uid);
    return [200, { suggestions: suggestionsFor(uid, session && session.roomId, null) }];
  },

  'POST /api/left': ({ uid }) => {
    const session = activeSession(uid);
    if (!session) return fail(409, 'You’re not checked in.');
    if (session.state !== 'left_pending') {
      session.state = 'left_pending';
      session.leftDetectedAt = now();
      alertUser(uid, { kind: 'left', text: `Looks like you left ${rooms[session.roomId].name}. Sign out? We’ll do it for you in 30 min.` });
    }
    return [200, { ok: true }];
  },

  'POST /api/still-here': ({ uid }) => {
    const session = activeSession(uid);
    if (!session) return fail(409, 'You’re not checked in.');
    Object.assign(session, {
      state: 'active',
      leftDetectedAt: null,
      lastConfirmedAt: now(),
      maxUntil: now() + MAX_SESSION_MIN * MINUTE_MS,
      stillHereAskedAt: null,
    });
    return [200, { ok: true }];
  },

  'POST /api/watch': ({ uid, roomId, seatId = null }) => {
    if (!rooms[roomId]) return fail(404, 'Unknown room.');
    const list = (watches[uid] = watches[uid] || []);
    const index = list.findIndex((w) => w.roomId === roomId && w.seatId === seatId);
    if (index >= 0) list.splice(index, 1);
    else list.push({ roomId, seatId });
    return [200, { ok: true, watching: index < 0 }];
  },

  'POST /api/prefs': ({ uid, prefs }) => {
    prefsByUser[uid] = { ...DEFAULT_PREFS, ...prefs };
    return [200, { ok: true }];
  },

  // Demo control: fast-forward the server clock.
  'POST /api/dev/forward': ({ minutes }) => {
    clockOffsetMs += Number(minutes) * MINUTE_MS;
    tick();
    return [200, { ok: true }];
  },
};

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
const CONTENT_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); }
    });
  });
}

function serveStatic(pathname, res) {
  // Every non-file route (/, /r/:roomId) is the single-page app.
  const relative = path.extname(pathname) ? pathname : '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(relative));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': CONTENT_TYPES[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    const client = { res, uid: url.searchParams.get('uid') || '' };
    clients.add(client);
    req.on('close', () => clients.delete(client));
    return;
  }

  if (url.pathname === '/api/state') return sendJson(res, 200, stateFor(url.searchParams.get('uid') || ''));

  const handler = routes[`${req.method} ${url.pathname}`];
  if (handler) {
    const body = await readJson(req);
    if (!body.uid) return sendJson(res, 400, { error: 'Missing user id.' });
    const [status, payload] = handler(body);
    sendJson(res, status, payload);
    broadcastUpdate();
    return;
  }

  serveStatic(url.pathname, res);
});

if (require.main === module) {
  setInterval(tick, 3000);
  setInterval(broadcastUpdate, 30 * 1000); // keep countdowns fresh
  server.listen(PORT, () => {
    console.log(`SeatSnap is running at http://localhost:${PORT}`);
    const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal);
    lan.forEach((i) => console.log(`  On your phone (same Wi-Fi): http://${i.address}:${PORT}`));
  });
}

module.exports = { server };
