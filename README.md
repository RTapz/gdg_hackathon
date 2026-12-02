# SeatSnap

**Find a free study seat on campus, right now.**

The week before exams, students walk whole buildings looking for an empty study room. SeatSnap shows live seat availability: students scan a QR code on the room door, tap their seat, and everyone else sees what's free.

Built for a GDG hackathon.

## Features

- **QR check-in.** Each room door has a QR code that opens the room's seat map. Tap a free seat to check in.
- **One seat per student.** A student can hold one seat at a time and can switch only to a free seat.
- **Live availability.** Seat maps and room counts update instantly for everyone.
- **Opening hours.** Every room shows open, closing soon or closed. Students are signed out when a room closes.
- **Room vibes.** Super quiet, quiet, some chatter or lively, based on the room's intended use and live student reports.
- **Quick Tap.** Three one-tap questions: leaving soon, noise level, free outlets.
- **Favourites and alerts.** Star a room or seat and get an alert when it's free, or will be free in a few minutes.
- **Not for me.** If a room isn't right, get the three best alternatives based on your study preferences.
- **Leave detection (opt-in).** If you leave, we ask you to sign out. No answer in 30 minutes and we free the seat. Location is checked on the phone and never sent to the server.

## Getting started

Requires [Node.js](https://nodejs.org) 18 or newer. There are no dependencies to install.

```bash
npm start
```

Open http://localhost:3000. Phones on the same Wi-Fi can use the network address printed in the terminal.

For a live demo, open http://localhost:3000/?dev=1. The **My seat** page then shows demo controls to simulate leaving the building and to fast-forward time.

Data is held in memory and resets when the server restarts.

## Tests

```bash
npm test            # unit tests: opening hours and room ranking
npm run test:e2e    # browser walkthrough of every button (needs Playwright, see below)
```

The end-to-end walkthrough needs Playwright, which isn't a project dependency:

```bash
npm i --no-save playwright && npx playwright install chromium
```

## Project structure

```
server.js            HTTP server, API routes, in-memory store, live updates (Server-Sent Events)
src/hours.js         Opening-hours logic, including closing after midnight
src/ranking.js       "Next best room" ranking (pure function)
src/seed.js          Demo buildings, rooms and occupancy
public/              Web client (index.html, styles.css, app.js)
test/                Unit tests and the end-to-end walkthrough
docs/PLAN.md         Product plan: flows, data model, privacy, MVP vs stretch
CLAUDE.md            Working rules for Claude on this project
```

## Roadmap

The MVP runs on a single Node server. The plan in [docs/PLAN.md](docs/PLAN.md) covers moving to Firebase (Firestore, Cloud Functions, Cloud Messaging) for persistence and push notifications to closed phones.
