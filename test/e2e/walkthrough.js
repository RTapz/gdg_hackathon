'use strict';

/**
 * End-to-end walkthrough: clicks every button the way a student would, in two browsers at once.
 *
 *   npm i --no-save playwright && npx playwright install chromium
 *   npm run test:e2e
 *
 * Starts its own server on a spare port. Set SCREENSHOTS=1 to save phone-sized screenshots to ./screenshots.
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const PORT = Number(process.env.E2E_PORT) || 3199;
const BASE = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..', '..');

let passed = 0;
const failures = [];
function check(name, condition) {
  if (condition) passed++;
  else failures.push(name);
  console.log(`${condition ? '✓' : '✗'} ${name}`);
}

async function main() {
  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
  await new Promise((resolve) => server.stdout.once('data', resolve));

  const browser = await chromium.launch();
  const pageErrors = [];
  const newStudent = async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('dialog', (d) => { pageErrors.push(`unexpected dialog: ${d.message()}`); d.dismiss(); });
    return page;
  };
  const shotsDir = path.join(ROOT, 'screenshots');
  const shot = async (page, name) => {
    if (!process.env.SCREENSHOTS) return;
    fs.mkdirSync(shotsDir, { recursive: true });
    await page.screenshot({ path: path.join(shotsDir, `${name}.png`), fullPage: true });
  };

  const A = await newStudent();
  const B = await newStudent();

  const text = (page) => page.textContent('body');
  const toast = (page, t, timeout = 4000) => page.waitForSelector(`.toast:has-text("${t}")`, { timeout }).then(() => true, () => false);
  const clearToasts = (page) => page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  const session = (page) => page.evaluate(() => S.session);
  const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 4000 }).then(() => true, () => false);
  const post = (page, route, data) => page.evaluate(async ([route, data]) => {
    const res = await fetch('/api/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uid: localStorage.getItem('uid'), ...data }) });
    return [res.status, await res.json()];
  }, [route, data]);
  const noHorizontalScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

  try {
    // ---- Rooms list, tabs, filters ----
    await A.goto(`${BASE}/?dev=1`);
    await A.waitForSelector('article[data-room]');
    await shot(A, '01-rooms');
    check('rooms list fits a phone screen', await noHorizontalScroll(A));
    for (const tab of ['Rooms', 'For you', 'My seat', 'Prefs', 'QR']) {
      await A.click(`.tab:has-text("${tab}")`);
      check(`tab "${tab}" becomes active`, await until(A, (t) => document.querySelector('.tab.on')?.textContent.includes(t), tab));
    }
    await A.click('.tab:has-text("Rooms")');
    await A.waitForSelector('article[data-room]');

    for (const vibe of ['silent', 'quiet', 'chatter', 'lively']) {
      await A.click(`[data-action=filter-vibe][data-vibe=${vibe}]`);
      const ok = await A.evaluate((v) => [...document.querySelectorAll('article[data-room]')].every((c) => S.rooms.find((r) => r.id === c.dataset.room).vibe === v), vibe);
      const count = await A.$$eval('article[data-room]', (c) => c.length);
      const empty = await A.$('.empty');
      check(`vibe filter "${vibe}" shows only matching rooms (${count}) or an empty state`, ok && (count > 0 || !!empty));
    }
    await A.click('[data-action=filter-all]');
    await A.click('[data-action=filter-open]');
    check('"Open now" hides the closed room', !(await text(A)).includes('Room 310'));
    await A.click('[data-action=filter-open]');
    check('"Open now" toggles back off', (await text(A)).includes('Room 310'));

    await A.click('article[data-room="lib-204"] [data-action=watch-room]');
    check('star a room from the list', await toast(A, 'Added to favourites'));
    check('star shows as filled', (await A.textContent('article[data-room="lib-204"] [data-action=watch-room]')).includes('★'));
    await A.click('article[data-room="lib-204"] [data-action=watch-room]');
    check('unstar a room', await toast(A, 'Removed from favourites'));
    await A.click('article[data-room="lib-105"] .card-title');
    check('tapping a room card opens the room', await until(A, () => location.hash === '#/room/lib-105'));

    // ---- Closed room ----
    await A.goto(`${BASE}/#/room/sci-310`);
    await A.waitForSelector('.seat');
    await A.click('.seat.free >> nth=0');
    check('closed room refuses check-in', await toast(A, 'closed right now'));

    // ---- Check in via QR link ----
    await clearToasts(A);
    await A.goto(`${BASE}/r/lib-105`);
    await A.waitForSelector('.seat');
    await shot(A, '02-room');
    check('QR link opens the room page', (await A.textContent('#title')) === 'Room 105');
    await A.click('.seat.free >> nth=0');
    check('check-in opens My seat', await until(A, () => location.hash === '#/me' && !!S.session));
    const firstSeat = (await session(A)).seatId;
    check('My seat tab shows a live dot', !!(await A.$('.tab .live-dot')));
    await shot(A, '03-my-seat');

    // ---- One seat per student ----
    let [status, body] = await post(A, 'checkin', { roomId: 'lib-204', seatId: 'D3' });
    check('server refuses a second check-in', status === 409 && body.code === 'has_seat');
    [status] = await post(A, 'switch', { roomId: 'lib-105', seatId: 'A1' });
    check('server refuses switching to a taken seat', status === 409);
    [status] = await post(A, 'switch', { roomId: 'sci-310', seatId: 'A1' });
    check('server refuses switching into a closed room', status === 409);

    await A.goto(`${BASE}/#/room/lib-105`);
    await A.waitForSelector('.seat');
    check('room page explains the one-seat rule', (await text(A)).includes('one seat at a time'));
    await A.click('.seat.taken:not(.mine) >> nth=0');
    check('tapping a taken seat watches it', await toast(A, 'We’ll let you know'));
    await A.click('.seat.taken:not(.mine) >> nth=0');
    check('tapping it again stops watching', await toast(A, 'Stopped watching'));
    await A.click('.seat.mine');
    check('tapping your own seat opens My seat', await until(A, () => location.hash === '#/me'));

    await clearToasts(A);
    await A.goto(`${BASE}/#/room/lib-204`);
    await A.waitForSelector('.seat');
    await A.click('.seat.free >> nth=0');
    check('tapping a free seat while seated asks to switch', await toast(A, 'You can only hold one seat'));
    await A.click('.toast button:has-text("Cancel")');
    const kept = await session(A);
    check('cancel keeps the original seat', kept.roomId === 'lib-105' && kept.seatId === firstSeat);
    await A.click('.seat.free >> nth=0');
    await A.click('.toast button:has-text("Switch seat")');
    check('switch moves the student to the new seat', await until(A, () => S.session && S.session.roomId === 'lib-204'));
    check('the old seat is freed', await A.evaluate((id) => S.rooms.find((r) => r.id === 'lib-105').seats.find((s) => s.id === id).status === 'free', firstSeat));
    const held = await A.evaluate(() => S.rooms.flatMap((r) => r.seats.filter((s) => s.status !== 'free' && S.session && r.id === S.session.roomId && s.id === S.session.seatId)).length);
    check('the student holds exactly one seat', held === 1);

    // ---- Banner on other pages ----
    await A.click('.tab:has-text("Rooms")');
    await A.waitForSelector('.banner');
    check('check-in banner shows on Rooms', (await A.textContent('.banner')).includes('Room 204'));
    await A.click('.banner a:has-text("Open")');
    check('banner opens My seat', await until(A, () => location.hash === '#/me'));

    // ---- Quick Tap + favourites alerts ----
    await A.waitForSelector('[data-q=noise]');
    await A.click('[data-action=quick][data-q=noise][data-a=quiet]');
    check('Quick Tap: noise answer', await until(A, () => !document.querySelector('[data-q=noise]')));
    await A.click('[data-action=quick][data-q=outlets][data-a=yes]');
    check('Quick Tap: outlets answer', await until(A, () => !document.querySelector('[data-q=outlets]')));

    const mySeat = (await session(A)).seatId;
    await B.goto(`${BASE}/#/room/lib-204`);
    await B.waitForSelector('.seat');
    await B.click(`.seat[data-seat="${mySeat}"]`);
    await toast(B, 'We’ll let you know');
    await clearToasts(B);
    await A.click('[data-action=quick][data-q=leaving][data-a="30"]');
    check('watcher is told the seat frees up in ~30 min', await toast(B, 'frees up in ~30 min'));
    check('the seat shows as leaving soon', await until(B, (s) => !!document.querySelector(`.seat.leaving_soon[data-seat="${s}"]`), mySeat));
    await B.click('.toast button:has-text("Open room")');
    check('"Open room" on an alert opens that room', await until(B, () => location.hash === '#/room/lib-204'));

    // ---- My seat buttons ----
    await A.click('main [data-action=still-here]');
    check('"I’m still here" confirms', await toast(A, 'keep your seat'));
    await A.click('main a:has-text("View room")');
    check('"View room" opens the room', await until(A, () => location.hash === '#/room/lib-204'));
    await A.goto(`${BASE}/#/me`);
    await A.waitForSelector('[data-action=toggle-tracking]');

    await A.context().grantPermissions(['geolocation']);
    await A.context().setGeolocation({ latitude: 51.5, longitude: -0.1 });
    await A.click('[data-action=toggle-tracking]');
    check('leave detection turns on', await toast(A, 'Leave detection is on'));
    await A.click('[data-action=toggle-tracking]');
    check('leave detection turns off', (await A.textContent('[data-action=toggle-tracking]')).includes('Turn on'));

    // ---- Leaving, grace period, auto sign-out ----
    await clearToasts(A);
    await clearToasts(B);
    await A.click('[data-action=dev-left]');
    check('leaving triggers "did you leave?"', await toast(A, 'Looks like you left'));
    await A.click('.toast button:has-text("I’m still here")');
    check('"I’m still here" on the alert keeps the seat', await until(A, () => S.session && S.session.state === 'active'));
    await A.click('[data-action=dev-left]');
    await A.waitForSelector('.banner.warn');
    check('banner shows the 30-minute countdown', (await A.textContent('.banner.warn')).includes('in 30 min'));
    await A.click('[data-action=dev-forward][data-min="10"]');
    check('+10 min: 20 minutes left', await until(A, () => document.querySelector('.banner.warn')?.textContent.includes('in 20 min')));
    await A.click('[data-action=dev-forward][data-min="30"]');
    check('auto sign-out after 30 minutes', await toast(A, 'signed out automatically', 6000));
    check('watcher is told the seat is free', await toast(B, 'is free now', 6000));
    check('My seat shows "not checked in"', await until(A, () => !S.session));

    // ---- Sign out from banner and from My seat ----
    await A.goto(`${BASE}/#/room/lib-lounge`);
    await A.waitForSelector('.seat');
    await A.click('.seat.free >> nth=0');
    await until(A, () => !!S.session);
    await A.click('.tab:has-text("Rooms")');
    await A.click('.banner a:has-text("Open")');
    await A.click('main .btn.danger[data-action=checkout]');
    check('sign out from My seat', await toast(A, 'Signed out'));

    // ---- Safety net ----
    await A.goto(`${BASE}/#/room/lib-105`);
    await A.waitForSelector('.seat');
    await A.click('.seat.free >> nth=0');
    await until(A, () => !!S.session);
    await clearToasts(A);
    await A.click('[data-action=dev-forward][data-min="180"]');
    check('after 3 h we ask "still here?"', await toast(A, 'Still at', 6000));
    await A.click('.toast button:has-text("I’m still here")');
    check('answering keeps the seat', !!(await session(A)));
    await A.click('main .btn.danger[data-action=checkout]');
    await toast(A, 'Signed out');

    // ---- Preferences and favourites ----
    await A.click('.tab:has-text("Prefs")');
    await A.waitForSelector('[data-action=pref]');
    await shot(A, '04-prefs');
    const prefButtons = [
      ['vibes', 'lively'], ['roomType', 'lab'], ['stayMinutes', '180'], ['needsOutlets', null], ['quietOnlyAlerts', null],
    ];
    for (const [key, value] of prefButtons) {
      const sel = `[data-action=pref][data-key=${key}]${value ? `[data-value="${value}"]` : ''}`;
      await A.click(sel);
      check(`preference ${key}${value ? `=${value}` : ''} turns on`, await until(A, (s) => document.querySelector(s)?.classList.contains('on'), sel));
    }
    for (const [key, value] of [['vibes', 'lively'], ['roomType', 'any'], ['stayMinutes', '120']]) await A.click(`[data-action=pref][data-key=${key}][data-value="${value}"]`);
    await A.click('[data-action=pref][data-key=needsOutlets]');
    await A.click('[data-action=pref][data-key=quietOnlyAlerts]');
    check('preferences reset', await until(A, () => !S.prefs.needsOutlets && S.prefs.roomType === 'any' && !S.prefs.vibes.includes('lively')));
    const watchCount = await A.$$eval('[data-action=unwatch]', (b) => b.length);
    if (watchCount) {
      await A.click('[data-action=unwatch] >> nth=0');
      check('remove a favourite', await until(A, (n) => document.querySelectorAll('[data-action=unwatch]').length === n - 1, watchCount));
    }

    // ---- Best for you ----
    await A.click('.tab:has-text("For you")');
    check('"For you" lists suggestions', await A.waitForSelector('[data-action=open-room]:has-text("Go here")', { timeout: 4000 }).then(() => true, () => false));
    await shot(A, '05-for-you');
    await A.click('[data-action=open-room]:has-text("Go here") >> nth=0');
    check('"Go here" opens the room', await until(A, () => location.hash.startsWith('#/room/')));

    // ---- Not for me ----
    for (const [reason, label] of [['too_loud', 'Too loud'], ['too_quiet', 'Too quiet'], ['full', 'Full'], ['closing', 'Closing soon'], ['other', 'Other']]) {
      await A.goto(`${BASE}/#/room/lib-lounge`);
      await A.waitForSelector('.seat');
      await A.click(`[data-action=not-for-me][data-reason=${reason}]`);
      check(`"Not for me: ${label}" shows options`, await until(A, () => document.body.textContent.includes('Try one of these instead')));
      if (reason === 'too_loud') {
        const t = await text(A);
        check('"Too loud" never suggests the closed room', !t.includes('Room 310'));
        await shot(A, '06-not-for-me');
      }
    }

    // ---- Room favourite, QR, misc ----
    await A.goto(`${BASE}/#/room/lib-105`);
    await A.waitForSelector('.seat');
    await A.click('main [data-action=watch-room]');
    check('star a room from its page', await toast(A, 'Added to favourites'));
    await A.click('.tab:has-text("QR")');
    check('QR page lists every room', await until(A, () => document.querySelectorAll('.qr-row').length === 5));
    await A.click('a[href="/r/lib-204"]');
    check('QR link opens the right room', await until(A, () => location.hash === '#/room/lib-204'));
    await A.goto(`${BASE}/#/me`);
    await A.click('[data-action=notify]');
    check('notifications button responds', await toast(A, 'Notifications'));
    await A.goto(`${BASE}/#/room/nope`);
    check('unknown room shows a friendly message', await until(A, () => document.body.textContent.includes('couldn’t find that room')));

    check('no page errors', pageErrors.length === 0);
    if (pageErrors.length) console.log(pageErrors);
  } finally {
    await browser.close();
    server.kill();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('Failed:\n - ' + failures.join('\n - '));
    process.exit(1);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
