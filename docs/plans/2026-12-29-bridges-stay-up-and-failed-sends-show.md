# Bridges stay up, and a send that failed says so [IMPLEMENTING]

Created: 2026-12-29
Branch: t3/protect-bridges-and-retry-sends

## What happened

On 29 Dec 2026 a test file run in a checkout called the real `stopBridges()`: launchd removed the owner's bridges job,
nothing started it again, his WhatsApp Send was refused twice, and the card then looked untouched ("Due tomorrow").

## Outcome

1. No test and no checkout command can stop, start or replace this Mac's real Life jobs.
2. A bridges job that vanishes is loaded again within seconds, with nobody asking.
3. A send that did not go shows on the row and on the open card on iPhone, Mac and Android, after a restart too, with
   Try again. Only his tap sends again.

## Decisions

- **One guard, where launchd is called** (`host/platform/launchd-mac.ts`), around `keepRunning`, `stopRunning` and
  `reloadJob` for every job. Allowed: Life.app's compiled helper, or a command explicitly run on the app's own state
  (`LIFE_STATE_DIR`), which keeps the operator commands working. Refused before any file or launchctl call: every test,
  wherever it points, and any other checkout command. Voice keeps its stricter rule (the helper alone). The raw runner
  also refuses inside a test. Windows is unchanged: its supervisor owns its children.
- **What would end in a refused restart refuses first:** adding or removing a network, saving its app keys and installing
  the satellite stop before they log out, change settings or write a file.
- **Self-heal is one watcher row** (`watch.bridges`, every 10 s, macOS). It acts only when launchctl itself says "not
  found" (a timeout or a failed look proves nothing), a homeserver is set up, and this Mac is the active host (not
  parked, moving, taken over or a satellite). It takes the bridges lock, checks all of it again, then restarts. Stops and
  moves hold the same lock, so a planned one is never fought.
- **The reason in plain words, server side.** A bridge that can't be reached reads "WhatsApp isn't connected right now";
  the technical cause goes to the log.
- **The apps read `notSent`,** sent only while no answer stands. A chat's page gets the same facts as `failedSend`. The row says "Not sent" and why, ahead of "Due". The open card
  uses its existing not-sent state with Try again when `canRetry`; someone-wrote-first keeps its own state. No new send
  path and no automatic retry: Try again is the same Send, through the same once-only door. `may have gone` is not
  `notSent` and still offers Check only. A tap under way wins over the stored failure.
- **The pill never covers the last row:** while "2 new messages" stands, the thread's foot keeps room for it.

## Checks

- Guard: helper and a command on the live state allowed; test and plain checkout refused with neither a plist written nor launchctl run.
- Self-heal: loaded, unknown, parked, no homeserver: nothing. Gone: one restart. Back by the second look: nothing.
- `notSent` decoded from a wire fixture on both phones; the bar state for retry, no retry, someone wrote, tap under way,
  later, sent; the row's words over "Due".
- Live after the update: the job is loaded, the watcher row is healthy, a checkout command is refused. The live job is
  never stopped to prove it.

## Milestones

- [x] Guard · G01
- [x] Self-heal · S01
- [x] Failed send shows · U01
- [ ] Landed and live · L01
