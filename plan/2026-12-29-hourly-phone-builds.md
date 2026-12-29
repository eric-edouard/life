# Hourly iPhone builds, or now on his ask [IMPLEMENTING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/optimize-life-workload-routing

## Goal

Every automatic iPhone build takes a Mac from everyone else's work: 38 on 28 Dec, 22 by 16:00 on 29 Dec. The owner chose
(29 Dec): one automatic build an hour at most, and one at once when he asks.

## Decisions

- **D1.** After a **delivered** build, the next automatic one starts 60 min after that build's start (was 15).
- **D2.** After a try that delivered nothing (failed, no Mac, offline), 15 min stays: a fix must not wait an hour.
  `phone.at` stays the start of the last try. A new marker `phone.shipped` is removed at a build's start and made on its
  release; it alone picks 60 or 15. No marker yet (the first tick after landing) means 15.
- **D3.** `tools/release-main.sh now phone` asks for main's newest build at once. It writes `phone.now`; the phone lane then
  skips D1 and D2 once. The marker holds the asked commit: it goes when a build holding it starts, so a failing build never
  loops, or once a release or a failure holds it, like `mac.now`. An ask for a newer commit during a build stays. Hold, recovery, a failed commit, Tailscale offline, memory and battery still refuse or wait. It says
  "already has" when nothing for the phone changed, like `now mac`, whose code it shares.
- **D4.** `now phone` is for the owner's own ask, never an agent's landing: otherwise the hour means nothing.

- **D5.** The owner also asked for full use of the caches. GitHub's Swift build cache (2.4 GB; a check takes about 9 minutes
  with it, 26 without) was gone on 29 Dec: Gradle's had grown from 1.2 to 2.7 GB, since main restores an older copy and saves
  it again under each new key. Main now starts a new key from nothing; branches still restore the nearest copy.

## Checks

`scripts/release/release-lanes.test.ts` and `release-eligibility.test.ts`, on the existing stand-in machine: 20 min after a
delivered build waits, 61 min builds; a delivery followed by a failure, or by no Mac, builds 16 min later; an ask builds inside the hour once, and the next
landing waits again; an ask on a held lane, a failed commit or an unchanged phone starts nothing. `now mac` unchanged.

## Undo

Revert. Leftover `phone.shipped` and `phone.now` files are ignored by the old code.

## Milestones

- [x] Plan review: three blockers, all taken as given · P0
- [x] Code, tests, docs (`docs/releasing.md`, `docs/workflow.md`) · P1
- [ ] Seen on the live release job · P2
