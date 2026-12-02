// SeatSnap MVP: zero-dependency Node server with in-memory store + Server-Sent Events.
// Run: node server.js  → http://localhost:3000
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = process.env.PORT || 3000;
let devOffsetMs = 0; // dev fast-forward
const now = () => Date.now() + devOffsetMs;
const MIN = 60 * 1000;
const LEAVE_GRACE_MIN = 30;       // auto sign-out 30 min after leave alert
const MAX_SESSION_MIN = 180;      // safety net
const VIBES = ['silent', 'quiet', 'chatter', 'lively'];

// ---------- seed ----------
const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const start = new Date();
const allWeek = (iv) => ({ 0: iv, 1: iv, 2: iv, 3: iv, 4: iv, 5: iv, 6: iv });
const buildings = {
  lib: { id: 'lib', name: 'Main Library', lat: 0, lng: 0, radiusM: 80 },
  sci: { id: 'sci', name: 'Science Hall', lat: 0, lng: 0, radiusM: 80 },
};
const rooms = {};
function addRoom(r) {
  r.seats = {};
  const rowsL = 'ABCDEFGH';
  for (let i = 0; i < r.rows; i++) for (let j = 0; j < r.cols; j++) {
    const id = rowsL[i] + (j + 1);
    r.seats[id] = { id, label: id, sessionId: null, leavingAt: null };
  }
  rooms[r.id] = r;
}
addRoom({ id: 'lib-105', buildingId: 'lib', name: 'Room 105', floor: 1, type: 'study', intendedVibe: 'silent', outlets: true, rows: 3, cols: 4, hours: allWeek([{ open: '07:00', close: '02:00' }]) });
addRoom({ id: 'lib-204', buildingId: 'lib', name: 'Room 204', floor: 2, type: 'study', intendedVibe: 'quiet', outlets: false, rows: 4, cols: 4, hours: allWeek([{ open: '00:00', close: '23:59' }]) });
addRoom({ id: 'lib-lounge', buildingId: 'lib', name: 'Group Study Lounge', floor: 1, type: 'study', intendedVibe: 'lively', outlets: true, rows: 4, cols: 5, hours: allWeek([{ open: '00:00', close: '23:59' }]) });
// Lab 3 closes ~40 minutes after server start (demo "closing soon")
addRoom({ id: 'sci-lab3', buildingId: 'sci', name: 'Lab 3', floor: 3, type: 'lab', intendedVibe: 'chatter', outlets: true, rows: 3, cols: 4, hours: allWeek([{ open: '00:00', close: hm(new Date(start.getTime() + 40 * MIN)) }]) });
// Room 310 is closed today (demo "closed")
const r310Hours = allWeek([{ open: '08:00', close: '20:00' }]); r310Hours[start.getDay()] = [];
addRoom({ id: 'sci-310', buildingId: 'sci', name: 'Room 310', floor: 3, type: 'study', intendedVibe: 'quiet', outlets: true, rows: 3, cols: 3, hours: r310Hours });

const sessions = {};   // id -> session
const reports = [];    // {uid, roomId, question, answer, at}
const watches = {};    // uid -> [{roomId, seatId|null}]
const prefs = {};      // uid -> prefs
const userSession = {}; // uid -> sessionId
let seq = 1;

function createSession(uid, roomId, seatId) {
  const id = 's' + seq++;
  const t = now();
  sessions[id] = { id, uid, roomId, seatId, startedAt: t, lastConfirmedAt: t, maxUntil: t + MAX_SESSION_MIN * MIN, state: 'active', leftDetectedAt: null, stillHereAskedAt: null, closingWarned: false };
  rooms[roomId].seats[seatId].sessionId = id;
  rooms[roomId].seats[seatId].leavingAt = null;
  userSession[uid] = id;
  return sessions[id];
}
// pre-fill seats with fake students
const fill = { 'lib-105': ['A1', 'A2', 'B3', 'C1'], 'lib-204': ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'C1', 'C2', 'C3', 'C4', 'D1', 'D2'], 'lib-lounge': ['A1', 'A2', 'B1', 'B2', 'C3', 'D5'], 'sci-lab3': ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'C1', 'C2', 'C3', 'C4'] };
for (const [roomId, seats] of Object.entries(fill)) seats.forEach((s, i) => createSession(`bot-${roomId}-${i}`, roomId, s));
rooms['lib-204'].seats['D2'].leavingAt = now() + 15 * MIN;
rooms['sci-lab3'].seats['C4'].leavingAt = now() + 10 * MIN;
const seedReport = (roomId, answer, n) => { for (let i = 0; i < n; i++) reports.push({ uid: 'bot', roomId, question: 'noise', answer, at: now() - i * MIN }); };
seedReport('sci-lab3', 'lively', 4); seedReport('lib-105', 'silent', 3);

// ---------- hours ----------
const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
function openInfo(room, t = now()) {
  const d = new Date(t);
  const mins = d.getHours() * 60 + d.getMinutes();
  const today = room.hours[d.getDay()] || [];
  const yest = room.hours[(d.getDay() + 6) % 7] || [];
  const dayStart = new Date(d); dayStart.setHours(0, 0, 0, 0);
  for (const iv of today) {
    const o = toMin(iv.open), c = toMin(iv.close);
    const overnight = c <= o;
    if (mins >= o && (overnight || mins < c)) {
      const closeAt = dayStart.getTime() + (overnight ? c + 1440 : c) * MIN;
      return { open: true, closeAt, closeLabel: iv.close };
    }
  }
  for (const iv of yest) {
    const o = toMin(iv.open), c = toMin(iv.close);
    if (c <= o && mins < c) return { open: true, closeAt: dayStart.getTime() + c * MIN, closeLabel: iv.close };
  }
  // next opening
  for (let k = 0; k < 8; k++) {
    const day = room.hours[(d.getDay() + k) % 7] || [];
    for (const iv of day) if (k > 0 || toMin(iv.open) > mins) return { open: false, opensLabel: (k === 0 ? 'today ' : k === 1 ? 'tomorrow ' : '') + iv.open };
  }
  return { open: false, opensLabel: 'unknown' };
}

// ---------- vibe ----------
function liveNoise(roomId) {
  const recent = reports.filter((r) => r.roomId === roomId && r.question === 'noise' && now() - r.at < 30 * MIN);
  if (recent.length < 3) return { vibe: null, count: recent.length };
  const score = {};
  recent.forEach((r) => { const w = 1 - (now() - r.at) / (30 * MIN) * 0.5; score[r.answer] = (score[r.answer] || 0) + w; });
  return { vibe: Object.entries(score).sort((a, b) => b[1] - a[1])[0][0], count: recent.length };
}

// ---------- view ----------
function seatStatus(seat) {
  if (!seat.sessionId) return 'free';
  if (seat.leavingAt && seat.leavingAt > now() - 10 * MIN) return 'leaving_soon';
  return 'taken';
}
function roomView(r) {
  const seats = Object.values(r.seats).map((s) => ({ id: s.id, label: s.label, status: seatStatus(s), leavingInMin: s.leavingAt ? Math.max(0, Math.round((s.leavingAt - now()) / MIN)) : null }));
  const free = seats.filter((s) => s.status === 'free').length;
  const soon = seats.filter((s) => s.status === 'leaving_soon');
  const live = liveNoise(r.id);
  const oi = openInfo(r);
  return {
    id: r.id, name: r.name, buildingId: r.buildingId, buildingName: buildings[r.buildingId].name, floor: r.floor, type: r.type,
    outlets: r.outlets, rows: r.rows, cols: r.cols, seats, seatCount: seats.length, freeCount: free,
    leavingSoonCount: soon.length, soonestLeaveMin: soon.length ? Math.min(...soon.map((s) => s.leavingInMin)) : null,
    intendedVibe: r.intendedVibe, liveVibe: live.vibe, liveReports: live.count, vibe: live.vibe || r.intendedVibe,
    open: oi.open, closeLabel: oi.closeLabel, opensLabel: oi.opensLabel,
    closesInMin: oi.open ? Math.round((oi.closeAt - now()) / MIN) : null, hours: r.hours,
  };
}
function stateFor(uid) {
  const sid = userSession[uid];
  const s = sid && sessions[sid] && sessions[sid].state !== 'ended' ? sessions[sid] : null;
  return {
    now: now(), devOffsetMin: Math.round(devOffsetMs / MIN),
    rooms: Object.values(rooms).map(roomView),
    session: s && { ...s, roomName: rooms[s.roomId].name, autoSignOutAt: s.leftDetectedAt ? s.leftDetectedAt + LEAVE_GRACE_MIN * MIN : null },
    watches: watches[uid] || [], prefs: prefs[uid] || defaultPrefs(),
    alerts: (alerts[uid] || []).slice(-20),
  };
}
const defaultPrefs = () => ({ vibes: ['silent', 'quiet'], needsOutlets: false, roomType: 'any', stayMinutes: 120 });

// ---------- next best ----------
function rankRooms(uid, currentRoomId, reason) {
  const p = prefs[uid] || defaultPrefs();
  const cur = currentRoomId && rooms[currentRoomId] ? roomView(rooms[currentRoomId]) : null;
  const idx = (v) => VIBES.indexOf(v === 'loud' ? 'lively' : v);
  return Object.values(rooms).map(roomView).filter((r) => {
    if (r.id === currentRoomId || !r.open) return false;
    if (r.closesInMin < Math.min(p.stayMinutes, 60)) return false;
    if (r.freeCount === 0 && !(r.soonestLeaveMin !== null && r.soonestLeaveMin <= 15)) return false;
    if (p.roomType !== 'any' && r.type !== p.roomType) return false;
    if (p.needsOutlets && !r.outlets) return false;
    if (cur && reason === 'too_loud' && idx(r.vibe) >= idx(cur.vibe)) return false;
    if (cur && reason === 'too_quiet' && idx(r.vibe) <= idx(cur.vibe)) return false;
    return true;
  }).map((r) => {
    const reasons = [];
    let score = 0;
    const dist = Math.min(...p.vibes.map((v) => Math.abs(idx(v) - idx(r.vibe))));
    if (dist === 0) { score += 40; reasons.push('Matches your vibe'); } else if (dist === 1) score += 20;
    score += Math.min(25, (r.freeCount + r.leavingSoonCount * 0.5) * 4);
    reasons.push(r.freeCount ? `${r.freeCount} free` : `seat free in ~${r.soonestLeaveMin} min`);
    if (cur && cur.buildingId === r.buildingId && cur.floor === r.floor) { score += 15; reasons.push('Same floor'); }
    else if (cur && cur.buildingId === r.buildingId) { score += 10; reasons.push('Same building'); }
    else score += 5;
    score += Math.min(10, (r.closesInMin / p.stayMinutes) * 10);
    reasons.push(`Open till ${r.closeLabel}`);
    if ((watches[uid] || []).some((w) => w.roomId === r.id)) { score += 10; reasons.push('Favourite'); }
    return { room: r, score: Math.round(score), reasons };
  }).sort((a, b) => b.score - a.score).slice(0, 3);
}

// ---------- events / alerts ----------
const clients = new Set(); // {res, uid}
const alerts = {}; // uid -> []
function broadcast() { for (const c of clients) c.res.write(`event: update\ndata: {}\n\n`); }
function alertUser(uid, a) {
  if (uid.startsWith('bot')) return;
  a = { id: 'a' + seq++, at: now(), ...a };
  (alerts[uid] = alerts[uid] || []).push(a);
  for (const c of clients) if (c.uid === uid) c.res.write(`event: alert\ndata: ${JSON.stringify(a)}\n\n`);
}
function notifyWatchers(roomId, seatId, text, exceptUid) {
  for (const [uid, ws] of Object.entries(watches)) {
    if (uid === exceptUid) continue;
    if (!openInfo(rooms[roomId]).open) continue;
    const p = prefs[uid];
    if (ws.some((w) => w.roomId === roomId && (w.seatId === null || w.seatId === seatId))) {
      const vibe = roomView(rooms[roomId]).vibe;
      if (p && p.quietOnlyAlerts && !['silent', 'quiet'].includes(vibe)) continue;
      alertUser(uid, { kind: 'watch', text, roomId });
    }
  }
}
function endSession(s, reason) {
  if (!s || s.state === 'ended') return;
  s.state = 'ended'; s.endedReason = reason;
  const seat = rooms[s.roomId].seats[s.seatId];
  if (seat.sessionId === s.id) { seat.sessionId = null; seat.leavingAt = null; }
  if (userSession[s.uid] === s.id) delete userSession[s.uid];
  const msg = { auto_left: 'You were signed out automatically 30 min after leaving.', auto_timeout: 'You were signed out (no "still here" answer).', room_closed: 'The room closed, so you were signed out.' }[reason];
  if (msg) alertUser(s.uid, { kind: 'signed_out', text: msg });
  notifyWatchers(s.roomId, s.seatId, `Seat ${s.seatId} in ${rooms[s.roomId].name} is free now`, s.uid);
}

// ---------- scheduler ----------
function tick() {
  let changed = false;
  for (const s of Object.values(sessions)) {
    if (s.state === 'ended') continue;
    const oi = openInfo(rooms[s.roomId]);
    if (!oi.open) { endSession(s, 'room_closed'); changed = true; continue; }
    if (!s.closingWarned && oi.closeAt - now() <= 15 * MIN) { s.closingWarned = true; alertUser(s.uid, { kind: 'closing', text: `${rooms[s.roomId].name} closes at ${oi.closeLabel}.` }); }
    if (s.state === 'left_pending' && now() - s.leftDetectedAt >= LEAVE_GRACE_MIN * MIN) { endSession(s, 'auto_left'); changed = true; continue; }
    if (s.state === 'active' && !s.uid.startsWith('bot')) {
      if (!s.stillHereAskedAt && now() >= s.maxUntil - 10 * MIN) { s.stillHereAskedAt = now(); alertUser(s.uid, { kind: 'still_here', text: `Still at ${rooms[s.roomId].name}? Tap "I'm still here" or you'll be signed out.` }); changed = true; }
      if (now() >= s.maxUntil + LEAVE_GRACE_MIN * MIN) { endSession(s, 'auto_timeout'); changed = true; }
    }
  }
  // drop stale leavingAt
  for (const r of Object.values(rooms)) for (const seat of Object.values(r.seats)) if (seat.leavingAt && seat.leavingAt < now() - 10 * MIN) { seat.leavingAt = null; changed = true; }
  if (changed) broadcast();
}
setInterval(tick, 3000);
setInterval(broadcast, 30000); // refresh countdowns

// ---------- http ----------
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
function body(req) { return new Promise((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => { try { ok(JSON.parse(d || '{}')); } catch { ok({}); } }); }); }
const mySession = (uid) => { const s = sessions[userSession[uid]]; return s && s.state !== 'ended' ? s : null; };

const routes = {
  'POST /api/checkin': ({ uid, roomId, seatId }) => {
    const r = rooms[roomId]; if (!r || !r.seats[seatId]) return [404, { error: 'No such seat' }];
    if (!openInfo(r).open) return [409, { error: 'This room is closed right now' }];
    if (r.seats[seatId].sessionId) return [409, { error: 'Seat already taken' }];
    endSession(mySession(uid), 'moved');
    createSession(uid, roomId, seatId); return [200, { ok: true }];
  },
  'POST /api/checkout': ({ uid }) => { endSession(mySession(uid), 'manual'); return [200, { ok: true }]; },
  'POST /api/report': ({ uid, question, answer, roomId: rid }) => {
    const s = mySession(uid);
    const roomId = (s && s.roomId) || rid;
    if (!roomId) return [400, { error: 'Not checked in' }];
    if (question === 'leaving' && s) {
      const seat = rooms[s.roomId].seats[s.seatId];
      if (answer === 'staying') seat.leavingAt = null;
      else { const m = Number(answer); seat.leavingAt = now() + m * MIN; notifyWatchers(s.roomId, s.seatId, `Seat ${s.seatId} in ${rooms[s.roomId].name} frees up in ~${m} min`, uid); }
    }
    if (s) s.lastConfirmedAt = now();
    reports.push({ uid, roomId, question, answer, at: now() });
    return [200, { ok: true }];
  },
  'POST /api/not-for-me': ({ uid, roomId, reason }) => {
    if (reason === 'too_loud') reports.push({ uid, roomId, question: 'noise', answer: 'lively', at: now() });
    if (reason === 'too_quiet') reports.push({ uid, roomId, question: 'noise', answer: 'silent', at: now() });
    reports.push({ uid, roomId, question: 'not_for_me', answer: reason, at: now() });
    return [200, { suggestions: rankRooms(uid, roomId, reason) }];
  },
  'POST /api/best': ({ uid }) => [200, { suggestions: rankRooms(uid, mySession(uid) && mySession(uid).roomId, null) }],
  'POST /api/left': ({ uid }) => {
    const s = mySession(uid); if (!s) return [400, { error: 'Not checked in' }];
    if (s.state !== 'left_pending') {
      s.state = 'left_pending'; s.leftDetectedAt = now();
      alertUser(uid, { kind: 'left', text: `Looks like you left ${rooms[s.roomId].name}. Sign out? We'll do it for you in 30 min.` });
    }
    return [200, { ok: true }];
  },
  'POST /api/still-here': ({ uid }) => {
    const s = mySession(uid); if (!s) return [400, { error: 'Not checked in' }];
    s.state = 'active'; s.leftDetectedAt = null; s.lastConfirmedAt = now(); s.maxUntil = now() + MAX_SESSION_MIN * MIN; s.stillHereAskedAt = null;
    return [200, { ok: true }];
  },
  'POST /api/watch': ({ uid, roomId, seatId = null }) => {
    const ws = (watches[uid] = watches[uid] || []);
    const i = ws.findIndex((w) => w.roomId === roomId && w.seatId === seatId);
    if (i >= 0) ws.splice(i, 1); else ws.push({ roomId, seatId });
    return [200, { ok: true, watching: i < 0 }];
  },
  'POST /api/prefs': ({ uid, prefs: p }) => { prefs[uid] = { ...defaultPrefs(), ...p }; return [200, { ok: true }]; },
  'POST /api/dev/forward': ({ minutes }) => { devOffsetMs += Number(minutes) * MIN; tick(); return [200, { ok: true }]; },
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const c = { res, uid: url.searchParams.get('uid') || '' };
    clients.add(c); res.write('retry: 2000\n\n');
    req.on('close', () => clients.delete(c)); return;
  }
  if (url.pathname === '/api/state') return json(res, 200, stateFor(url.searchParams.get('uid') || ''));
  const handler = routes[`${req.method} ${url.pathname}`];
  if (handler) {
    const b = await body(req);
    if (!b.uid) return json(res, 400, { error: 'uid required' });
    const [code, out] = handler(b); json(res, code, out); broadcast(); return;
  }
  // static: SPA
  const file = url.pathname === '/' || url.pathname.startsWith('/r/') ? 'index.html' : url.pathname.slice(1);
  const fp = path.join(__dirname, 'public', path.normalize(file).replace(/^(\.\.[\/\\])+/, ''));
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[path.extname(fp)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type }); res.end(data);
  });
}).listen(PORT, () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log(`SeatSnap running: http://localhost:${PORT}`);
  ips.forEach((ip) => console.log(`  phones on same Wi-Fi: http://${ip}:${PORT}`));
});

module.exports = { rankRooms, openInfo };
