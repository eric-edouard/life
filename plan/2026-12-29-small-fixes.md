# Three small fixes: pendant report, export import on the Mac, reminder Undo [BUILDING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/small-fixes-plan (plan only; one branch and PR per fix)

Objective: prove or disprove three suspected bugs, then fix each in its own PR with the smallest change.
All three are real, two only in part. Plan reviewed; the Android pendant fix was reshaped in review.

## 1. Pendant report accuracy: real for battery, not for storage

### What is reported, and when

- Heartbeat `pendant`: iPhone sends `batteryPercent`, `charging`, `freePages`, `totalPages`, `isLinked`; Android sends
  `batteryPercent`, `charging`, `isLinked`.
- iPhone sends every 6 h while running, and at once on a connection or recording change, a storage or write problem, or
  a time zone change (`Heartbeat.swift` `HeartbeatSchedule`). Android the same (`SyncService.kt:260`, `Store.kt:723`).
  A battery reading arriving triggers nothing.
- Other devices read `pendant` from `status/live` (`voice-server/src/reads/status.ts`): battery, charging, connection,
  recording, and `knownAt`, the **report's** time. They date the battery with `knownAt` (`ReportedPendant.swift:206`,
  `ReportedPendant.kt`), and hide it when the connection is not `ready`.

### Out of range

| | 1 minute | 1 hour | 1 day |
| --- | --- | --- | --- |
| Pendant out of range, phone online | "Battery unknown", "Was recording at T" | same | same |
| Phone unreachable too (report never left) | "Recording", "x%" | "Recording", "x% at T" | "Was recording at T", "x% on D at T" |

Both rows are honest. The bug is coming **back** into range.

### Cause

- iPhone: `Heartbeat.swift:182` sends the last level whatever its age. `DrainCoordinator` clears `charging` on link up
  (:456-459) but keeps `batteryPercent`. The reconnect heartbeat goes before the new reading, so it carries the level
  from before the gap, dated now. No heartbeat follows the reading: other devices show the old level for up to 6 h
  (as current for 6 min, then "x% at <reconnect time>").
- Android: the same, worse: `OmiFacts` is persisted (`HealthHeartbeat.kt:281`), so the level may be days old, and a
  persisted `isCharging` is sent as "charging" the moment the link is up (:282).
- Found on the same line of code, beyond the suspicion: Android sends `recording` whenever linked, so a paused
  Limitless Pendant reads "Recording" on other devices (`HealthHeartbeat.kt:262`, `Store.kt:723`, though
  `status.recording` knows).
- **Storage: not a bug.** `status/live` carries `freePages`/`totalPages` inside each phone's heartbeat; no client
  reads them. No change.

### Smallest change (no wire or server change)

- iPhone: add `CaptureStatus.batteryReadOnLink`, set to `linksUp` where the level is set (`DrainCoordinator.swift:484`,
  `:961`), as `firmwareReadOnLink` does. Send `batteryPercent` only when `ready` and it equals `linksUp`.
  `HeartbeatSchedule.Pendant` gains an optional `hasBattery`; its false-to-true sends one heartbeat (reason
  `disconnect`). The `recording` reason compares `recording` alone, so an upgrade sends no false report. Not a 5-minute age rule: a level not re-read while the app sleeps would turn the 6 h report into
  "Battery unknown".
- Android, battery: no age rule. One in-memory boolean in `PendantStatus` (`isBatteryReadOnLink`), set in
  `PendantStore.batteryRead`, cleared in every branch of `PendantStatus.after` and when the pendant changes. Level and
  charge go only when the link is up and it is set; its arrival sends one report. An older Omi resting between copies
  triggers none.
- Android, recording: a Limitless Pendant sends `recording` only for `Recording`, `paused` only for `Paused`, else
  `unknown`; an Omi keeps today's rule. One function serves the schedule and the upload.

### Tests (fail before, pass after)

- `HealthTests.swift`: a level read on an earlier link is omitted; read on this link it is sent; `due` fires once when
  it arrives, and a schedule saved by an older build sends nothing extra.
- `ChecksReportsAndCrashesTest.kt`: a 5-minute-old level from the previous link is omitted; the new reading sends
  exactly one report; a linked Limitless Pendant in `Unknown` never reports `recording`.

iPhone: reports only a level read on the current link, and reports it as soon as it is read.
Mac app: sends no heartbeat (Kit change compiles there); shows the corrected report.
Android: same rule by link, plus paused is no longer reported as recording.

## 2. Assistant export import from the Mac window: real, twice

### Every import path

| Where | Path | Result |
| --- | --- | --- |
| Mac host window (Life.app's `/overview` page on the loopback port) | pick a file | Nothing happens (see below) |
| Same | drop a file over 256 KB | "Life couldn’t read this file. Try again." |
| Windows setup page | own port, per-route limits, streamed, 8 GiB | Works |
| Mac app, "Add a file" | no upload; says to open Computer overview on the Mac (`overview.js:820`) | Sends him to the broken path |
| iPhone, Android | no import | n/a |
| `life import <path>` | reads the path | Works |

### Cause

- `server.ts:157` caps the whole loopback server at 256 KiB (`maxRequestBodySize`), including `POST /overview/export`,
  which streams to disk and has its own 8 GiB limit (`export-upload.ts`). Proven: a 300 KB POST through
  `createStatusReads` on that listener answers 413; the page turns any non-200 into the message above
  (`overview.js:1054-1070`).
- `OverviewWebBridge` (`OverviewWindow.swift:112`) is a `WKUIDelegate` without `runOpenPanelWith`. WebKit's header:
  on macOS a file input then behaves as if Cancel was chosen. Read from the SDK, not yet seen on a live window.

### Smallest change

- Bun's cap is per server, not per route. So lift it on the loopback listener (as `setup-server.ts:879` does) and put
  the 256 KiB `bodyLimit` in `createStatusReads` on every path except `POST /overview/export`. The public and connector
  ports are untouched. The existing key, host and origin checks still run before the body is read, and the upload still
  streams into a file under its disk check.
- Implement `runOpenPanelWith` with the existing `OverviewWindow.choose` (files only, `.zip`).
- `export-upload.ts:50,172` say "This PC": say "This computer".

### Tests

- Served through `serve({ localPort })`: a 300 KiB export without the key is refused by auth, not 413; with the key it
  reaches the import's own answer; a 300 KiB POST to any other local route is still 413.
- `OverviewWindowTests.swift`: the bridge answers the open-panel selector.
- Live check in the build phase: choose and drop a made-up export in a test Life's window on another Mac.

iPhone: no change (no import).
Mac app: no change; its note now leads to a path that works.
Android: no change (no import).

## 3. Undo on reminders in the Mac app: real, refused on purpose, against the Mac rule

### Evidence

- The server offers it to every reader (`reminder-reads.ts:306`), so `ReminderRows.swift:142` draws Undo (and "Not
  done?") in the Mac app.
- `agent-tools.ts:313-320` refuses `undo` unless `isHisPhone`. The Mac shows "Couldn’t save it. Try again."
- Added deliberately by #6200 (`dc9bc742b3`), which gave the Mac app Done, Later and Stop; written into
  `acts-and-sends.md:65,263` and tested (`reminders.test.ts:1976`). No reason is recorded. The same change keeps device
  authority (Unlock, administrator, screen) on the phone; a reminder's Undo is none of those, `answerReminder` is
  device-blind, and the Mac can already Stop. By the owner's rule (the Mac gets the full app) it is a mistake.

### Smallest change

- Drop the `undo`/`isHisPhone` clause: `!isOwnersApp(call)` alone. Connected apps and agents stay refused. `due` (a
  phone's own ring) stays phone-only.
- Same PR: the refusal's words, the `ask_life` help, the comment at `reminders.ts:548`, `acts-and-sends.md` (both
  lines), `SECURITY.md:332` (add Undo), and `docs/prompts.md` if the generator changes it.

### Test

- `reminders.test.ts:1976`: a Mac tap's Undo restores the reminder (fails today); a connected app and `due` from the Mac
  are still refused.

iPhone: no change.
Mac app: Undo and "Not done?" work.
Android: no change (it pairs as his phone).

## Milestones

- [x] Independent plan review · P0
- [ ] Mac reminder Undo PR · F3
- [ ] Export import PR · F2
- [ ] Pendant report PR · F1
