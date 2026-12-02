'use strict';

/* SeatSnap web client: hash-routed single page, live updates over Server-Sent Events. */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const VIBE_LABELS = { silent: 'Super quiet', quiet: 'Quiet', chatter: 'Some chatter', lively: 'Lively', loud: 'Lively' };
const VIBE_ICONS = { silent: '🤫', quiet: '📖', chatter: '💬', lively: '🗣️', loud: '🗣️' };
const VIBE_ORDER = ['silent', 'quiet', 'chatter', 'lively'];
const NOT_FOR_ME = [['too_loud', 'Too loud'], ['too_quiet', 'Too quiet'], ['full', 'Full'], ['closing', 'Closing soon'], ['other', 'Other']];
const QUICK_TAP = [
  { key: 'leaving', prompt: 'Are you leaving soon?', options: [['15', '15 min'], ['30', '30 min'], ['60', '1 hr'], ['staying', 'Staying a while']] },
  { key: 'noise', prompt: 'How loud is it here?', options: [['silent', 'Silent'], ['quiet', 'Quiet'], ['chatter', 'Some chatter'], ['lively', 'Loud']] },
  { key: 'outlets', prompt: 'Any free power outlets near you?', options: [['yes', 'Yes'], ['no', 'No']] },
];
const TABS = [
  { route: 'home', href: '#/', label: 'Rooms', icon: '<path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>' },
  { route: 'best', href: '#/best', label: 'For you', icon: '<path d="m12 3 2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.5 6.7 19.4l1.2-6L3.4 9.3l6-.7z"/>' },
  { route: 'me', href: '#/me', label: 'My seat', icon: '<path d="M6 11V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v5M4 11h16v4H4zM6 15v5M18 15v5"/>' },
  { route: 'prefs', href: '#/prefs', label: 'Prefs', icon: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>' },
  { route: 'qr', href: '#/qr', label: 'QR', icon: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2"/>' },
];
const TITLES = { home: 'Find a seat', room: 'Room', best: 'Best for you', me: 'My seat', prefs: 'Preferences', qr: 'QR codes' };

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const store = (() => {
  try { return window.localStorage; } catch { return null; }
})();
let uid = store && store.getItem('uid');
if (!uid) {
  uid = 'u' + Math.random().toString(36).slice(2, 10);
  try { store && store.setItem('uid', uid); } catch { /* private mode: id lives for this tab only */ }
}

// Demo controls are shown with ?dev=1 (remembered for this tab).
const devMode = (() => {
  const on = new URLSearchParams(location.search).get('dev') === '1';
  try {
    if (on) sessionStorage.setItem('dev', '1');
    return on || sessionStorage.getItem('dev') === '1';
  } catch { return on; }
})();

let S = null;                       // server state
const filters = { vibe: null, openOnly: false };
let suggestions = null;             // { forRoom: roomId | '*', list }
const answered = new Set();         // Quick Tap questions answered this session
let geoWatchId = null;

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const roomById = (id) => S.rooms.find((r) => r.id === id);
const isWatching = (roomId, seatId = null) => S.watches.some((w) => w.roomId === roomId && w.seatId === seatId);

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
async function api(path, body = {}) {
  try {
    const res = await fetch('/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid, ...body }),
    });
    const json = await res.json();
    if (!res.ok) toast({ text: json.error || 'Something went wrong.' });
    return json;
  } catch {
    toast({ text: 'Can’t reach the server. Check your connection.' });
    return {};
  }
}

async function load() {
  try {
    S = await (await fetch('/api/state?uid=' + encodeURIComponent(uid))).json();
    render();
  } catch {
    $('#app').innerHTML = '<div class="glass empty">Can’t reach the server. Retrying…</div>';
  }
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------
function hoursBadge(room) {
  if (!room.open) return `<span class="badge closed"><span class="dot"></span>Closed · opens ${esc(room.opensLabel)}</span>`;
  if (room.closesInMin <= 30) return `<span class="badge soon"><span class="dot"></span>Closes in ${room.closesInMin} min</span>`;
  return `<span class="badge open"><span class="dot"></span>Open · till ${esc(room.closeLabel)}</span>`;
}
const vibeBadge = (vibe, live) => `<span class="badge">${VIBE_ICONS[vibe]} ${VIBE_LABELS[vibe]}${live ? ' · live' : ''}</span>`;

function statBlock(room) {
  const soon = room.open && room.leavingSoonCount ? `~${room.soonestLeaveMin}m` : '–';
  return `<div class="stats">
    <div class="stat"><b class="free-num">${room.open ? room.freeCount : '–'}<span class="muted">/${room.seatCount}</span></b><span>Seats free</span></div>
    <div class="stat"><b>${soon}</b><span>Next free</span></div>
    <div class="stat"><b>${room.outlets ? 'Yes' : 'No'}</b><span>Outlets</span></div>
  </div>`;
}

function sessionBanner() {
  const s = S.session;
  if (s.state === 'left_pending') {
    const mins = Math.max(0, Math.round((s.autoSignOutAt - S.now) / 60000));
    return `<div class="glass banner warn">
      <b>Looks like you left ${esc(s.roomName)}.</b>
      <div class="muted">We’ll sign you out in ${mins} min so others can use the seat.</div>
      <div class="row" style="margin-top:12px">
        <button class="btn danger" data-action="checkout">Sign out</button>
        <button class="btn" data-action="still-here">I’m still here</button>
      </div></div>`;
  }
  return `<div class="glass banner row">
    <div style="flex:1"><div class="kicker">You’re checked in</div><b>${esc(s.roomName)} · seat ${esc(s.seatId)}</b></div>
    <a class="btn" href="#/me">Open</a>
  </div>`;
}

function render() {
  const [route = 'home', param] = (location.hash || '#/').slice(2).split('/');
  const page = TITLES[route] ? route : 'home';

  $('#title').textContent = page === 'room' && roomById(param) ? roomById(param).name : TITLES[page];
  $('#clock').textContent = new Date(S.now).toLocaleDateString([], { weekday: 'long' }) + ' · ' + fmtTime(S.now) + (S.clockOffsetMin ? ` (+${S.clockOffsetMin}m demo)` : '');
  $('#tabbar').innerHTML = TABS.map((t) => `<a class="tab ${t.route === page || (page === 'room' && t.route === 'home') ? 'on' : ''}" href="${t.href}">
      ${t.route === 'me' && S.session ? '<span class="live-dot"></span>' : ''}
      <svg viewBox="0 0 24 24" aria-hidden="true">${t.icon}</svg>${t.label}</a>`).join('');

  const views = { home: viewHome, room: () => viewRoom(param), best: viewBest, me: viewMe, prefs: viewPrefs, qr: viewQR };
  const showBanner = S.session && page !== 'me';
  $('#app').innerHTML = (showBanner ? sessionBanner() : '') + views[page]();
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------
function viewHome() {
  let list = S.rooms.slice();
  if (filters.vibe) list = list.filter((r) => r.vibe === filters.vibe);
  if (filters.openOnly) list = list.filter((r) => r.open);
  list.sort((a, b) => (b.open - a.open) || (b.freeCount - a.freeCount));

  const filterBar = `<div class="segmented">
      <button class="pill ${!filters.vibe && !filters.openOnly ? 'on' : ''}" data-action="filter-all">All</button>
      <button class="pill ${filters.openOnly ? 'on' : ''}" data-action="filter-open">Open now</button>
      ${VIBE_ORDER.map((v) => `<button class="pill ${filters.vibe === v ? 'on' : ''}" data-action="filter-vibe" data-vibe="${v}">${VIBE_ICONS[v]} ${VIBE_LABELS[v]}</button>`).join('')}
    </div>`;

  const cards = list.map((r) => `
    <article class="glass clickable ${r.open ? '' : 'dim'}" data-action="open-room" data-room="${r.id}">
      <div class="card-head">
        <div class="grow">
          <div class="kicker">${esc(r.buildingName)} · Floor ${r.floor} · ${r.type === 'lab' ? 'Lab' : 'Study room'}</div>
          <h2 class="card-title">${esc(r.name)}</h2>
        </div>
        <button class="icon-btn ${isWatching(r.id) ? 'on' : ''}" data-action="watch-room" data-room="${r.id}" aria-label="Favourite ${esc(r.name)}">${isWatching(r.id) ? '★' : '☆'}</button>
      </div>
      <div class="row" style="margin-top:10px">${hoursBadge(r)}${vibeBadge(r.vibe, !!r.liveVibe)}</div>
      ${statBlock(r)}
    </article>`).join('');

  return filterBar + '<div class="section-title">Live now</div>' + (cards || '<div class="glass empty">No rooms match this filter right now.</div>');
}

function viewRoom(roomId) {
  const r = roomById(roomId);
  if (!r) return '<div class="glass empty">We couldn’t find that room. <a href="#/">See all rooms</a></div>';
  const mine = S.session && S.session.roomId === r.id ? S.session.seatId : null;
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const today = new Date(S.now).getDay();
  const todayHours = (r.hours[today] || []).map((i) => `${i.open}–${i.close}`).join(', ') || 'Closed';

  const seats = r.seats.map((s) => {
    const label = s.id === mine ? 'You' : s.status === 'leaving_soon' ? `~${s.leavingInMin}m` : s.status === 'free' ? 'Free' : '';
    return `<button class="seat ${s.status} ${s.id === mine ? 'mine' : ''}" data-action="seat" data-room="${r.id}" data-seat="${s.id}" data-status="${s.status}" aria-label="Seat ${s.id}, ${s.status.replace('_', ' ')}">
      ${isWatching(r.id, s.id) ? '<span class="star">★</span>' : ''}${s.id}<small>${label}</small></button>`;
  }).join('');

  const hint = S.session
    ? `You have seat <b>${esc(S.session.seatId)}</b> in ${esc(S.session.roomName)}. Tap a free seat to switch. You can hold one seat at a time.`
    : 'Tap a free seat to check in.';

  const suggestionHtml = suggestions && suggestions.forRoom === r.id ? suggestionList(suggestions.list, 'Try one of these instead') : '';

  return `<section class="glass ${r.open ? '' : 'dim'}">
      <div class="card-head">
        <div class="grow">
          <div class="kicker">${esc(r.buildingName)} · Floor ${r.floor} · ${r.type === 'lab' ? 'Lab' : 'Study room'}</div>
          <div class="row" style="margin-top:8px">${hoursBadge(r)}${vibeBadge(r.vibe, !!r.liveVibe)}</div>
        </div>
        <button class="icon-btn ${isWatching(r.id) ? 'on' : ''}" data-action="watch-room" data-room="${r.id}" aria-label="Favourite room">${isWatching(r.id) ? '★' : '☆'}</button>
      </div>
      ${statBlock(r)}
      <div class="seats" style="grid-template-columns:repeat(${r.cols}, minmax(0, 1fr))">${seats}</div>
      <div class="legend"><span><i style="background:var(--free)"></i>Free</span><span><i style="background:var(--soon)"></i>Leaving soon</span><span><i style="background:rgba(255,255,255,.25)"></i>Taken</span></div>
      <p class="muted">${hint} Tap a taken seat to get an alert when it frees up.</p>
    </section>

    <section class="glass">
      <div class="kicker">Vibe</div>
      <p style="margin:4px 0 0">Usually ${VIBE_ICONS[r.intendedVibe]} ${VIBE_LABELS[r.intendedVibe]}. Right now: ${r.liveVibe ? `${VIBE_ICONS[r.liveVibe]} ${VIBE_LABELS[r.liveVibe]} (${r.liveReports} reports in 30 min)` : 'not enough recent reports'}.</p>
      <div class="kicker" style="margin-top:12px">Hours</div>
      <p style="margin:4px 0 0">Today ${esc(todayHours)}</p>
      <p class="muted" style="margin:2px 0 0">${[1, 2, 3, 4, 5, 6, 0].map((d) => `${days[d]} ${(r.hours[d] || []).map((i) => `${i.open}–${i.close}`).join(', ') || 'closed'}`).join(' · ')}</p>
    </section>

    <section class="glass">
      <b>Not what you hoped for?</b>
      <p class="muted" style="margin:4px 0 10px">Tell us why and we’ll find the next best room.</p>
      <div class="pills">${NOT_FOR_ME.map(([k, t]) => `<button class="pill" data-action="not-for-me" data-room="${r.id}" data-reason="${k}">${t}</button>`).join('')}</div>
    </section>` + suggestionHtml;
}

function suggestionList(list, title) {
  if (!list.length) return `<div class="section-title">${title}</div><div class="glass empty">No other open room fits right now. Try loosening your <a href="#/prefs">preferences</a>.</div>`;
  return `<div class="section-title">${title}</div>` + list.map((x, i) => `
    <article class="glass">
      <div class="card-head">
        <span class="rank">${i + 1}</span>
        <div class="grow"><div class="kicker">${esc(x.room.buildingName)} · Floor ${x.room.floor}</div><h2 class="card-title">${esc(x.room.name)}</h2></div>
        <span class="badge">${x.score}% match</span>
      </div>
      <div class="row" style="margin-top:10px">${vibeBadge(x.room.vibe, false)}${x.reasons.map((t) => `<span class="badge">${esc(t)}</span>`).join('')}</div>
      <button class="btn primary block" style="margin-top:14px" data-action="open-room" data-room="${x.room.id}">Go here</button>
    </article>`).join('');
}

function viewBest() {
  if (!suggestions || suggestions.forRoom !== '*') {
    api('best').then((j) => { suggestions = { forRoom: '*', list: j.suggestions || [] }; render(); });
    return '<div class="glass empty">Finding rooms for you…</div>';
  }
  return `<p class="muted" style="margin:0 4px">Ranked by your <a href="#/prefs">study style</a>, free seats, distance and opening hours.</p>` + suggestionList(suggestions.list, 'Top picks right now');
}

function viewMe() {
  const s = S.session;
  if (!s) {
    return `<div class="glass empty"><p style="font-size:17px;color:var(--text);margin:0 0 6px"><b>You’re not checked in</b></p>
      Scan the QR code on a room door, or pick a room.<div style="margin-top:14px"><a class="btn primary" href="#/">Find a seat</a></div></div>` + devPanel();
  }
  const questions = QUICK_TAP.map((q) => `<div class="question">
      <p>${q.prompt}</p>
      ${answered.has(q.key) ? '<span class="thanks">✓ Thanks</span>' : `<div class="pills">${q.options.map(([v, t]) => `<button class="pill" data-action="quick" data-q="${q.key}" data-a="${v}">${t}</button>`).join('')}</div>`}
    </div>`).join('');

  return (s.state === 'left_pending' ? sessionBanner() : '') + `
    <section class="glass">
      <div class="kicker">Checked in at ${fmtTime(s.startedAt)}</div>
      <h2 class="card-title">${esc(s.roomName)} · Seat ${esc(s.seatId)}</h2>
      <p class="muted" style="margin:6px 0 0">We’ll check you’re still here around ${fmtTime(s.maxUntil - 600000)}.</p>
      <div class="row" style="margin-top:14px">
        <button class="btn danger" data-action="checkout">Sign out</button>
        <button class="btn" data-action="still-here">I’m still here</button>
        <a class="btn" href="#/room/${s.roomId}">View room</a>
      </div>
    </section>

    <section class="glass">
      <div class="row"><b>Quick Tap</b><span class="muted">· all optional</span></div>
      <div style="margin-top:12px">${questions}</div>
    </section>

    <section class="glass">
      <b>Notice when I leave</b>
      <p class="muted" style="margin:6px 0 12px">Optional. While this page is open we check whether you’re still near the room, so your seat frees up if you leave. Your location is checked on your phone and is never sent or stored.</p>
      <button class="btn ${geoWatchId !== null ? '' : 'primary'}" data-action="toggle-tracking">${geoWatchId !== null ? 'Turn off leave detection' : 'Turn on leave detection'}</button>
    </section>` + devPanel();
}

function devPanel() {
  if (!devMode) return '';
  return `<section class="glass">
    <b>Demo controls</b>
    <p class="muted" style="margin:4px 0 10px">For presenting. Fakes leaving and moves the clock forward.</p>
    <div class="pills">
      <button class="pill" data-action="dev-left">Simulate leaving</button>
      <button class="pill" data-action="dev-forward" data-min="10">+10 min</button>
      <button class="pill" data-action="dev-forward" data-min="30">+30 min</button>
      <button class="pill" data-action="dev-forward" data-min="180">+3 h</button>
      <button class="pill" data-action="notify">Enable notifications</button>
    </div></section>`;
}

function viewPrefs() {
  const p = S.prefs;
  const pill = (on, attrs, label) => `<button class="pill ${on ? 'on' : ''}" ${attrs}>${label}</button>`;
  const watched = S.watches.map((w) => {
    const r = roomById(w.roomId);
    return `<div class="row" style="justify-content:space-between;padding:8px 0">
      <span>${esc(r.name)}${w.seatId ? ` · seat ${esc(w.seatId)}` : ' · whole room'}</span>
      <button class="btn" data-action="unwatch" data-room="${w.roomId}" data-seat="${w.seatId || ''}">Remove</button></div>`;
  }).join('');

  return `<section class="glass stack">
      <div><b>My study style</b><p class="muted" style="margin:2px 0 0">Used to pick your next best room and filter alerts.</p></div>
      <div><div class="kicker" style="margin-bottom:8px">Preferred vibe</div><div class="pills">${VIBE_ORDER.map((v) => pill(p.vibes.includes(v), `data-action="pref" data-key="vibes" data-value="${v}"`, `${VIBE_ICONS[v]} ${VIBE_LABELS[v]}`)).join('')}</div></div>
      <div><div class="kicker" style="margin-bottom:8px">Room type</div><div class="segmented">${[['any', 'Any'], ['study', 'Study room'], ['lab', 'Lab']].map(([v, t]) => pill(p.roomType === v, `data-action="pref" data-key="roomType" data-value="${v}"`, t)).join('')}</div></div>
      <div><div class="kicker" style="margin-bottom:8px">How long are you staying?</div><div class="segmented">${[60, 120, 180].map((v) => pill(p.stayMinutes === v, `data-action="pref" data-key="stayMinutes" data-value="${v}"`, `${v / 60} h`)).join('')}</div></div>
      <div class="pills">
        ${pill(p.needsOutlets, 'data-action="pref" data-key="needsOutlets"', '🔌 Need outlets')}
        ${pill(p.quietOnlyAlerts, 'data-action="pref" data-key="quietOnlyAlerts"', 'Only alert me for quiet rooms')}
      </div>
    </section>
    <section class="glass">
      <b>Favourites and alerts</b>
      ${watched || '<p class="muted" style="margin:6px 0 0">Star a room, or tap a taken seat, to get an alert when it frees up.</p>'}
    </section>`;
}

function viewQR() {
  return `<p class="muted" style="margin:0 4px 12px">Print one per door. Scanning opens that room’s check-in page.</p>` + S.rooms.map((r) => {
    const url = `${location.origin}/r/${r.id}`;
    return `<div class="glass qr-row">
      <img alt="QR code for ${esc(r.name)}" src="https://api.qrserver.com/v1/create-qr-code/?size=160x160&margin=0&data=${encodeURIComponent(url)}">
      <div><b>${esc(r.name)}</b><div class="kicker">${esc(r.buildingName)}</div><a href="/r/${r.id}">${esc(url)}</a></div>
    </div>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
async function onSeat(roomId, seatId, status) {
  const mine = S.session && S.session.roomId === roomId && S.session.seatId === seatId;
  if (mine) { location.hash = '#/me'; return; }

  if (status !== 'free') {
    const j = await api('watch', { roomId, seatId });
    if (j.ok) toast({ text: j.watching ? `We’ll let you know when seat ${seatId} frees up.` : `Stopped watching seat ${seatId}.` });
    return;
  }

  if (S.session) {
    const room = roomById(roomId);
    toast({
      kind: 'confirm',
      text: `You can only hold one seat. Move from ${S.session.roomName} seat ${S.session.seatId} to ${room.name} seat ${seatId}?`,
      actions: [
        ['Switch seat', 'primary', async () => {
          const j = await api('switch', { roomId, seatId });
          if (j.ok) { answered.clear(); location.hash = '#/me'; toast({ text: `Moved to seat ${seatId}. Your old seat is free for others.` }); }
        }],
        ['Cancel', '', () => {}],
      ],
    });
    return;
  }

  const j = await api('checkin', { roomId, seatId });
  if (j.ok) { answered.clear(); location.hash = '#/me'; toast({ text: `You’re in seat ${seatId}. Got a second for Quick Tap?` }); }
}

async function toggleWatch(roomId, seatId = null) {
  const j = await api('watch', { roomId, seatId });
  if (j.ok) toast({ text: j.watching ? 'Added to favourites. We’ll alert you when seats free up.' : 'Removed from favourites.' });
}

async function checkout() {
  const j = await api('checkout');
  if (j.ok) { stopTracking(); answered.clear(); toast({ text: 'Signed out. Your seat is free for others.' }); }
}

async function stillHere() {
  const j = await api('still-here');
  if (j.ok) toast({ text: 'Thanks! We’ll keep your seat.' });
}

async function setPref(key, value) {
  const p = { ...S.prefs };
  if (key === 'vibes') p.vibes = p.vibes.includes(value) ? p.vibes.filter((v) => v !== value) : [...p.vibes, value];
  else if (value === undefined) p[key] = !p[key];
  else p[key] = key === 'stayMinutes' ? Number(value) : value;
  suggestions = null;
  await api('prefs', { prefs: p });
}

// Leave detection: an on-device geofence around where you checked in. Coordinates never leave the phone.
let fence = null;
let outsideSince = [];

function startTracking() {
  if (!navigator.geolocation) { toast({ text: 'Location isn’t available in this browser.' }); return; }
  geoWatchId = navigator.geolocation.watchPosition((pos) => {
    const { latitude, longitude, accuracy } = pos.coords;
    if (!fence) { fence = { lat: latitude, lng: longitude, radius: 80 }; return; }
    if (accuracy > fence.radius) return; // too noisy indoors to trust
    const rad = Math.PI / 180;
    const distance = 6371000 * 2 * Math.asin(Math.sqrt(
      Math.sin((latitude - fence.lat) * rad / 2) ** 2 +
      Math.cos(latitude * rad) * Math.cos(fence.lat * rad) * Math.sin((longitude - fence.lng) * rad / 2) ** 2));
    if (distance <= fence.radius) { outsideSince = []; return; }
    outsideSince.push(Date.now());
    // Two readings outside, at least 3 minutes apart, before we say you left.
    if (outsideSince.length >= 2 && outsideSince[outsideSince.length - 1] - outsideSince[0] >= 3 * 60000) api('left');
  }, () => {
    stopTracking();
    toast({ text: 'Location permission was denied, so leave detection is off.' });
    render();
  }, { enableHighAccuracy: false, maximumAge: 60000 });
  toast({ text: 'Leave detection is on. Your location stays on your phone.' });
}

function stopTracking() {
  if (geoWatchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(geoWatchId);
  geoWatchId = null;
  fence = null;
  outsideSince = [];
}

const actions = {
  'filter-all': () => { filters.vibe = null; filters.openOnly = false; render(); },
  'filter-open': () => { filters.openOnly = !filters.openOnly; render(); },
  'filter-vibe': (d) => { filters.vibe = filters.vibe === d.vibe ? null : d.vibe; render(); },
  'open-room': (d) => { location.hash = `#/room/${d.room}`; },
  'watch-room': (d) => toggleWatch(d.room),
  unwatch: (d) => toggleWatch(d.room, d.seat || null),
  seat: (d) => onSeat(d.room, d.seat, d.status),
  'not-for-me': async (d) => {
    const j = await api('not-for-me', { roomId: d.room, reason: d.reason });
    suggestions = { forRoom: d.room, list: j.suggestions || [] };
    render();
    const anchor = document.querySelectorAll('.section-title');
    if (anchor.length) anchor[anchor.length - 1].scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  quick: async (d) => {
    const j = await api('report', { question: d.q, answer: d.a });
    if (j.ok) { answered.add(d.q); render(); }
  },
  checkout,
  'still-here': stillHere,
  'toggle-tracking': () => { if (geoWatchId !== null) stopTracking(); else startTracking(); render(); },
  pref: (d) => setPref(d.key, d.value),
  'dev-left': () => api('left'),
  'dev-forward': (d) => api('dev/forward', { minutes: Number(d.min) }),
  notify: () => {
    if (!('Notification' in window)) { toast({ text: 'This browser doesn’t support notifications.' }); return; }
    Notification.requestPermission().then((p) => toast({ text: p === 'granted' ? 'Notifications are on.' : 'Notifications are blocked.' }));
  },
};

document.addEventListener('click', (event) => {
  const el = event.target.closest('[data-action]');
  if (!el || !actions[el.dataset.action]) return;
  event.stopPropagation();
  actions[el.dataset.action](el.dataset);
});

// ---------------------------------------------------------------------------
// Toasts and alerts
// ---------------------------------------------------------------------------
function toast(alert) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = alert.text;

  let buttons = alert.actions || [];
  if (alert.kind === 'left' || alert.kind === 'still_here') buttons = [['Sign out', 'danger', checkout], ['I’m still here', '', stillHere]];
  if (alert.kind === 'watch' && alert.roomId) buttons = [['Open room', 'primary', () => { location.hash = `#/room/${alert.roomId}`; }]];

  if (buttons.length) {
    const row = document.createElement('div');
    row.className = 'row';
    for (const [label, cls, fn] of buttons) {
      const b = document.createElement('button');
      b.className = `btn ${cls}`;
      b.textContent = label;
      b.addEventListener('click', () => { el.remove(); fn(); });
      row.appendChild(b);
    }
    el.appendChild(row);
  }
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), buttons.length ? 15000 : 3500);
}

function onServerAlert(alert) {
  if (alert.kind === 'signed_out') {
    stopTracking();
    answered.clear();
    document.querySelectorAll('.toast').forEach((t) => t.remove()); // earlier "did you leave?" prompts are now moot
  }
  toast(alert);
  try {
    if (document.hidden && Notification.permission === 'granted') new Notification('SeatSnap', { body: alert.text });
  } catch { /* notifications unsupported */ }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
if (location.pathname.startsWith('/r/')) {
  // QR deep link: /r/:roomId → room page
  history.replaceState(null, '', `/${location.search}#/room/${location.pathname.split('/')[2]}`);
}

const events = new EventSource('/events?uid=' + encodeURIComponent(uid));
events.addEventListener('update', load);
events.addEventListener('alert', (e) => onServerAlert(JSON.parse(e.data)));

window.addEventListener('hashchange', () => {
  if (location.hash === '#/best') suggestions = null;
  window.scrollTo(0, 0);
  if (S) render();
});

load();
