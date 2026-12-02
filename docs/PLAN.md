# Study Room Finder: Plan

> Working name: **SeatSnap** (rename freely).
> One-line pitch: scan the QR code on the door, tap your seat, and everyone on campus sees what's free right now.

---

## 0. Assumptions (check these first)

Anything marked **[A]** in this doc is an assumption, not a decision. Confirm or change it before building.

| # | Assumption | Why it matters |
|---|---|---|
| A1 | Team of 3–4, about 24–36 hours of build time, ending in a 3–5 minute live demo. | Drives MVP cut. |
| A2 | It's a **website (PWA)**, not a native app. QR opens a URL, no install needed. | Browsers limit background location (see §5). |
| A3 | Stack is **Firebase** (Hosting, Firestore, Auth, Cloud Functions, Cloud Messaging) + **React + Vite + TypeScript**. | Google tech, real-time out of the box, free tier is enough. |
| A4 | Demo covers **one building, 3–5 rooms, ~10–20 seats each**, using seeded data. | No campus booking system integration. |
| A5 | No university login. Users get **Firebase Anonymous Auth**, with optional Google sign-in to keep favourites across devices. | Zero-friction scan-to-check-in. |
| A6 | One QR code **per room** (on the door). The user then picks a seat on a simple grid. Per-seat QR is a stretch goal. | Fewer codes to print, faster setup. |
| A7 | The "30 minutes" in the sign-out rule is counted **from the moment we detect the user left** (not from check-in). | Core business rule. |
| A8 | Opening hours are **entered by hand** (seed data / admin page), as a weekly schedule plus date overrides for exam week. No campus API. | Hours are only as good as what we type in. |
| A9 | A room's **vibe** has two layers: a fixed *intended* vibe set by us (e.g. "silent study zone") and a *live* vibe from recent Quick Tap noise reports. Live wins when there are enough recent reports. | Lets a room show a vibe even before anyone reports. |
| A10 | "Next best" ranks only **other rooms that are open and have a free seat**, within the same building first, then nearby buildings. | Keeps the suggestion actually usable. |

---

## 1. Problem and goal

The week before exams, students walk whole buildings looking for a free study room or lab, and often find every room taken. Nobody knows what's free until they open the door.

**Goal:** show live availability per room and per seat, kept accurate by the people sitting in them, with as little effort from them as possible.

**Success in the demo:** a judge scans a QR code on their phone, checks into a seat, and the big-screen map updates within about 1 second. Then they tap "Leaving in 15 min" and a second phone that's watching that seat gets a notification.

---

## 2. Users and core flows

### Flow 1: Check in (the QR flow)
1. User scans the QR code on the room door → opens `https://<app>/r/{roomId}`.
2. Page shows the room name and a seat grid (free / taken / leaving soon).
3. User taps their seat → **Check in**. Signed in anonymously in the background.
4. Optional, one screen: "Let us notice if you leave?" (location permission + notification permission). Skippable.
5. Confirmation screen with **Sign out** button and a Quick Tap card.

### Flow 2: Find a free spot
1. Home page `/` lists buildings → rooms, each with:
   - a live count (e.g. "7 / 20 free") and "2 seats free in ~15 min",
   - **opening hours and status**: `Open · closes 22:00`, `Closes in 25 min` (amber), or `Closed · opens 08:00` (greyed out, sorted last),
   - a **vibe badge**: 🤫 Super quiet · 📖 Quiet · 💬 Some chatter · 🗣️ Lively / group work.
2. Tap a room to see its seat grid, full weekly hours, and a vibe breakdown ("Intended: silent zone · Right now: quiet, 6 reports in 30 min").
3. Filter by vibe ("only super quiet"), open now, has outlets, room type (study / lab). Sort by best match for me (uses preferences, see Flow 6), most free seats, nearest (stretch).

### Flow 6: "Not what I hoped" → next best room
1. User arrives (or is on the room page) and it isn't right: too loud, too full, or closing soon.
2. They tap **"Not for me"** and pick a reason in one tap: `Too loud` · `Too quiet` · `Full` · `Closing soon` · `Other`.
   - A `Too loud` / `Too quiet` tap also counts as a noise report for that room (it feeds the live vibe).
3. App shows the **top 3 next-best rooms right now**, each with: vibe, free seats, open-until time, walking hint ("same floor", "Building B"), and a one-tap **Go here** that opens that room's page.
4. If the user is checked in here, offer to sign out of this seat when they pick a new room.
5. Same list is reachable anytime from the home page as **"Best for me now"**.

**Preferences** (set once on `/favourites` → "My study style", all optional):
- Preferred vibe(s): super quiet / quiet / some chatter / lively
- Needs outlets · Prefers labs / study rooms
- Favourite buildings/rooms (from Flow 5)
- How long they plan to stay (default 2 h). Used to skip rooms closing too soon.

### Flow 3: Quick Tap (like Google Maps' quick questions)
- While checked in, the user sees a card with **up to 3 one-tap questions at once**. Each question is answerable with a single tap, and skippable.
- Example set:
  1. "Are you leaving soon?" → `15 min` · `30 min` · `1 hr` · `Staying a while`
  2. "How loud is it here?" → `Silent` · `Quiet` · `Some chatter` · `Loud`
  3. "Any free power outlets near you?" → `Yes` · `No`
- Shown on check-in, then again on a timer (e.g. every 45 min, **[A]**), and via push notification if they've opted in.
- Answers feed: seat `leavingAt` time, room noise level, and room amenity hints.

### Flow 4: Leave
- **Manual:** tap **Sign out**. Seat frees immediately.
- **Detected leave** (opt-in): we notice the user left the building → push notification "Looks like you left Room 204. Sign out?" with **Sign out** / **I'm still here**.
- **Auto sign-out:** if they don't respond within **30 minutes** of the leave alert, the server signs them out.
- **Safety net (everyone, even without location):** every session has a max duration (e.g. 3 hrs, **[A]**). Near the limit we ask "Still here?". No answer in 30 min → auto sign-out. This stops ghost seats from people who never opted into tracking.

### Flow 5: Favourites and alerts
- User stars rooms and/or specific seats ("my spot").
- They get a notification when:
  - a starred seat/room goes from taken → **free**, or
  - someone in a starred seat says they're **leaving in X min** ("Your seat in Lab 3 frees up in ~15 min").
- Optional quiet filter: only notify if the room noise is `Silent`/`Quiet`.

---

## 3. Architecture

```
 Phone (QR scan)            Big screen / laptop
   │  React PWA (Vite + TS)      │
   │  - Firestore live listeners │
   │  - Geolocation (opt-in)     │
   │  - FCM web push             │
   ▼                             ▼
 Firebase Hosting ──── serves the PWA
 Firebase Auth ─────── anonymous (+ optional Google)
 Cloud Firestore ───── rooms, seats, sessions, reports, watches (real-time)
 Cloud Functions ───── triggers + scheduler:
   • onSessionWrite → update seat + room counters, fan out favourite alerts
   • onReportWrite  → recompute room noise
   • every 1 min    → auto sign-out expired / unconfirmed sessions
 Firebase Cloud Messaging ── push notifications
```

**Why this shape**
- Firestore snapshot listeners give "live" for free. No custom WebSocket server.
- All seat state changes go through **Cloud Functions or Security Rules-checked writes**, so one user can't free someone else's seat.
- The scheduler handles the 30-minute rule even when the user's phone is off.

**Key routes**
| Route | Purpose |
|---|---|
| `/` | All buildings/rooms with live counts |
| `/r/:roomId` | Room page and seat picker (QR target) |
| `/me` | Current session, Quick Tap, sign out |
| `/favourites` | Starred rooms/seats, alert settings |
| `/admin` (stretch) | Create rooms, print QR codes |
| `/display/:buildingId` | Big-screen view for the demo / building lobby |

---

## 4. Data model (Firestore)

```
buildings/{buildingId}
  name, lat, lng, geofenceRadiusM (default 80)

rooms/{roomId}
  buildingId, name, floor, type: "study" | "lab"
  seatCount, freeCount            // maintained by Functions
  intendedVibe: "silent"|"quiet"|"chatter"|"lively"   // fixed label
  noise: "silent"|"quiet"|"chatter"|"loud"|null, noiseUpdatedAt, noiseReportCount  // live, from reports
  amenities: { outlets?: boolean, whiteboard?: boolean }
  layout: { rows, cols }          // for the seat grid
  timezone: "Europe/..."          // campus timezone
  hours: {                        // weekly schedule, local time, "HH:MM"
    mon: [{ open: "08:00", close: "22:00" }], ..., sun: []   // [] = closed
  }
  hourOverrides: { "2026-12-14": [{ open: "07:00", close: "02:00" }] }  // exam-week / holidays
  // Effective vibe (computed in client, not stored):
  //   live noise if noiseReportCount >= 3 in last 30 min, else intendedVibe

rooms/{roomId}/seats/{seatId}
  label ("A3"), row, col
  status: "free" | "taken" | "leaving_soon"
  sessionId | null
  leavingAt: Timestamp | null     // from Quick Tap
  updatedAt

sessions/{sessionId}
  uid, roomId, seatId
  startedAt, lastConfirmedAt
  maxUntil                         // safety-net expiry
  trackingOptIn: boolean
  leftDetectedAt: Timestamp | null // set when client reports "left geofence"
  state: "active" | "left_pending" | "ended"
  endedReason: "manual" | "auto_left" | "auto_timeout" | null

reports/{reportId}                 // Quick Tap answers
  uid, roomId, seatId, sessionId
  question: "leaving" | "noise" | "outlets"
  answer, createdAt

users/{uid}
  fcmTokens: string[]
  activeSessionId | null
  prefs: {
    vibes: ("silent"|"quiet"|"chatter"|"lively")[]
    needsOutlets: boolean
    roomType: "study" | "lab" | "any"
    stayMinutes: number            // default 120
    quietOnlyAlerts: boolean
  }

reports/{reportId}  (extra question type)
  question: "not_for_me", answer: "too_loud"|"too_quiet"|"full"|"closing"|"other"

watches/{watchId}                  // favourites + alerts
  uid, roomId, seatId | null (null = whole room)
  notifyOn: ["free", "leaving_soon"]
```

**Rules of thumb**
- One active session per user (`users.activeSessionId`). Checking in elsewhere ends the old one.
- Noise for a room = most common answer in the last 30 min, weighted toward the newest. Older than 30 min shows "no recent reports".
- `leavingAt` older than now + 10 min with the seat still taken → fall back to `taken` (they didn't leave after all).
- **Open/closed** is computed in the client from `hours` + `hourOverrides` in the room's timezone, via one shared `isOpenAt(room, date)` helper (also used by Functions). Handle closing times past midnight (e.g. 07:00–02:00).
- **Closing time:** 15 min before close, checked-in users get "Room closes at 22:00". At close, the scheduler ends remaining sessions with `endedReason: "room_closed"`. Favourite alerts are not sent for closed rooms.

### Next-best ranking (pure function, client-side)
`rankRooms(rooms, prefs, currentRoomId, now) → top 3`

1. **Filter out:** current room, closed rooms, rooms closing before `now + min(prefs.stayMinutes, 60)`, rooms with no free seat *and* nothing leaving within 15 min, labs/study rooms that don't match `prefs.roomType`, and rooms without outlets if `needsOutlets`.
2. **Score** (0–100, weights are **[A]**, tune in testing):
   - Vibe match: 40 if effective vibe is in `prefs.vibes`, 20 if one step away (quiet ↔ silent), 0 otherwise. If the user just said "too loud", rooms louder than the current one score 0.
   - Availability: up to 25, scaled by free seats (a seat leaving in ≤15 min counts as half).
   - Distance: 15 same floor, 10 same building, 5 other building.
   - Time left open: up to 10, full if open ≥ `stayMinutes`.
   - Favourite room: +10.
3. Show the score's top reasons as chips ("Super quiet", "6 free", "Same floor", "Open till 2 am") so the pick feels explainable.

---

## 5. Background tracking, privacy and consent

### What a website can and can't do (be honest in the demo)
- A web page can read location **only while it's open** (foreground, or briefly in background on Android Chrome). **No browser allows true background geolocation once the tab is closed.**
- Web push works on Android Chrome and desktop. On **iPhone it only works if the user adds the site to their Home Screen** (iOS 16.4+).
- So in the MVP, "background tracking" means: **while the page is open or recently backgrounded, we watch whether you're still inside the building geofence.** Plus the server-side safety net catches everyone else.
- Stretch: wrap the same app in a native shell (Flutter or a Trusted Web Activity on Android) for real OS geofencing.

### Privacy design (non-negotiable)
1. **Opt-in only.** Separate, clear prompt after check-in: "Let us notice if you leave so your seat frees up for others. We only check whether you're inside the building, and we never store where you are." Skipping must not block anything.
2. **Location never leaves the phone.** The geofence check runs on the device. The only thing sent to the server is a single event: `leftDetectedAt`. No coordinates are stored or transmitted.
3. **Tracking stops when the session ends**, manual or automatic. `watchPosition` is cleared.
4. **Easy off switch** visible on `/me` at all times.
5. **Minimal retention:** sessions and reports are deleted (or aggregated into anonymous room stats) after 24 hours. Anonymous auth means no names or emails unless the user chooses Google sign-in.
6. **No individual history is shown to anyone.** Other users only see "seat taken", never who.
7. Write a short plain-language **privacy note** page and link it from the consent prompt.

### Leave detection logic (client)
- `navigator.geolocation.watchPosition` with low accuracy.
- Ignore readings with accuracy worse than the geofence radius (indoor GPS is noisy).
- Count as "left" only after **2 consecutive readings outside the geofence, at least 3 minutes apart**, to avoid false alarms.
- On "left": write `sessions/{id}.leftDetectedAt = serverTimestamp()`, state `left_pending`. A Function sends the push.
- If the user taps "I'm still here", clear `leftDetectedAt` and set state back to `active`.

### Auto sign-out (server, every minute)
- `state == "left_pending"` and `leftDetectedAt` older than 30 min → end with `auto_left`.
- `state == "active"` and `now > maxUntil + 30 min` with no confirmation → end with `auto_timeout`.

---

## 6. MVP vs stretch

### MVP (must work in the demo)
- [ ] Seeded building with 3–5 rooms and seats.
- [ ] QR → room page → pick seat → check in (anonymous auth).
- [ ] Live room list and seat grid (Firestore listeners).
- [ ] Manual sign out.
- [ ] Quick Tap card with 3 questions; `leavingAt` and noise shown on the room list.
- [ ] Favourites (room + seat) with in-app alerts, plus **web push** on Android/desktop.
- [ ] Opt-in leave detection (foreground geofence) → push → 30-min auto sign-out via scheduled Function.
- [ ] Safety-net max-session timeout.
- [ ] Consent screen and privacy note.
- [ ] Opening hours per room (weekly + exam-week overrides), open/closing-soon/closed badges, auto sign-out at closing.
- [ ] Vibe per room (intended + live from reports), vibe badge and vibe filter.
- [ ] Study-style preferences and **"Not for me" → top 3 next-best rooms**.
- [ ] `/display/:buildingId` big-screen view for the demo.

### Stretch (only after MVP is demo-ready)
- Per-seat QR codes and a printable QR sheet from `/admin`.
- **Gemini** (via Firebase AI Logic / Vertex AI): "Find me a quiet spot with outlets for 2 hours" natural-language search over live room data. Natural fit: turn the sentence into `prefs` and reuse `rankRooms`.
- Push "your preferred vibe is available now" when a room matching the user's prefs opens up.
- Import opening hours from a campus website or Google Calendar instead of typing them.
- Busy-ness forecast per room from past sessions ("usually frees up around 4 pm").
- Google Maps indoor/campus map view with room pins.
- Native Android shell for true background geofencing.
- Check-in verification (rotating QR token so people can't reserve seats remotely).
- Leaderboard / karma for people who answer Quick Taps (drives data quality).

### Explicitly out of scope
- Room booking/reservations, university SSO, integration with campus timetable systems, iOS native app.

---

## 7. Build order (about 24 hours **[A]**)

| Phase | Time | Deliverable | Who [A] |
|---|---|---|---|
| 0. Setup | 0–1h | Firebase project, Vite+React+TS repo, Hosting deploy of "hello", Firestore emulator, seed script | 1 person |
| 1. Live map | 1–5h | Seed data (incl. hours, intended vibe), room list with live `freeCount`, open/closed and vibe badges, `isOpenAt` helper + tests, seat grid, `/display` view | FE |
| 2. Check-in | 3–7h | `/r/:roomId`, anonymous auth, check in/out, one-session rule, security rules | FE + BE |
| 3. Functions | 5–9h | `onSessionWrite` counters, scheduled auto-sign-out, safety-net timeout | BE |
| 4. Quick Tap | 7–11h | 3-question card, `reports`, noise aggregation, `leavingAt` | FE |
| 5. Push + favourites | 9–14h | FCM setup, `watches`, alert fan-out on free / leaving soon | BE |
| 6. Leave detection | 12–16h | Consent screen, geofence watcher, `left_pending` push, "I'm still here" | FE |
| 6b. Next best | 11–16h | Prefs screen, `rankRooms` + unit tests, "Not for me" sheet, "Best for me now" list, closing-time warning + sign-out | FE + BE |
| 7. Polish | 16–20h | Mobile styling, empty/error states, privacy note, QR codes printed | All |
| 8. Demo prep | 20–24h | Scripted demo, 2 phones + laptop, backup video, slides | All |

**Freeze rule:** at hour ~18, no new features. Only fixes and demo polish.

---

## 8. Demo script (3 minutes)

1. Show the problem: "Exam week. Every room looks full from the hallway."
2. Laptop shows `/display`: Room 204 has 2 seats free, Lab 3 is full.
3. Judge scans the Room 204 QR → checks into seat B2 → laptop updates live.
4. Judge answers Quick Tap: "Leaving in 15 min", "Quiet".
4b. Phone 2 scans Lab 3, which is lively → taps **Not for me → Too loud** → gets "Room 105 · Super quiet · 4 free · Open till 2 am". Point out the closed room greyed out at the bottom of the list.
5. Phone 2 has Seat B2 starred → gets "Your seat frees up in ~15 min".
6. Simulate leaving (dev toggle that fakes a location outside the geofence) → "Did you leave?" push → fast-forward the 30-min timer (dev toggle) → seat frees on the laptop.
7. Close on privacy: "Location never leaves your phone."

Build the **dev toggles** (fake location, fast-forward timers) early. Indoor GPS won't cooperate on stage.

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| Indoor GPS is inaccurate | Generous geofence, 2-reading confirmation, dev toggle for demo |
| iOS push needs Home Screen install | Show an "Add to Home Screen" hint; in-app alerts still work |
| People don't sign out → ghost seats | Safety-net timeout + Quick Tap "still here?" |
| Fake check-ins | Out of scope for MVP; rotating QR token is a stretch goal |
| Venue Wi-Fi fails during demo | Recorded backup video; Firestore offline cache |

---

## 10. Open questions for the team
1. How long is the hackathon, and how many people? (Updates A1 and §7.)
2. Per-room or per-seat QR? (A6)
3. Default max session length: 2h, 3h, or 4h?
4. Do we want Gemini search as the "wow" stretch feature?
5. Which vibe labels do students actually use? (Current: super quiet / quiet / some chatter / lively.)
6. Do we know real exam-week opening hours for the demo building, or do we invent them?

## Decision log
- 2026-12-02: Added opening hours, room vibes, and "Not for me → next best room" to MVP (requested by KJ).
- 2026-12-02: Built the MVP as a zero-dependency Node server with Server-Sent Events instead of Firebase, to fit a 16-minute build. Firebase stays the target for persistence and push.
- 2026-12-02: One seat per student. Switching is explicit and only to a free seat in an open room (requested by KJ).
- 2026-12-02: UI follows KJ's reference: dark navy-to-blush gradient, frosted-glass cards, pill toggles, bottom tab bar.
