# Helper Macs update themselves to the host's version [IMPLEMENTING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/satellite-app-update-migrations

Objective: a paired helper Mac (same `Life.app`, `satellite` role) always ends up on its host's version without a click, and no version difference ever deletes a capture. The owner approved automatic helper updates on 27 Dec 2026 (`2026-12-27-updates-and-1mac-purity.md` §3, never delivered) and this order of work on 28 Dec 2026.

## What is wrong today

- `LifeApp.swift` runs helpers with `automatic: false`; the heartbeat never sends `updateState`.
- Parking turns off open-at-login, so after a reboot only the LaunchAgent collector runs and no updater exists.
- Nothing restarts the collector (`com.ericedouard.life.satellite`) after the app is replaced: old code runs until logout.
- The host's satellite schemas are `.strict()`. `flushScreenSpoolOnce` splits a rejected batch and deletes the last rejected item, so a newer helper against an older host loses screen words. Photos already retry.

## Decisions

1. **Host announces, helper follows.** `POST /satellite/heartbeat` answers `{ ok, version, updates }`: the host's `LIFE_VERSION` and whether "Check for Life updates" is on. The helper writes it, after rechecking its pairing, to its own file `satellite/host-version.json` (`{ clientId, version, updates, at }`), so switch changes and re-pairing in `config.json` are never raced. The heartbeat, not `/satellite/config`, because config reads stop behind an unsent switch change.
2. **One place decides the target.** `life satellite status` returns `updateTo` only when all hold: usable token, the announcement is from this pairing and under 15 minutes old, checks are on, the version is strict x.y.z and newer than the helper's. Anything missing, malformed, equal, older or stale gives none. The app reads it before a check, when the update is found, and again right before installing. A compromised host can therefore only choose a newer release Life signed.
3. **A rejected capture is deleted only when the answering host proves it is bad:** `invalid_timestamp`, or `invalid_payload` carrying the host's `version` equal to the helper's own. Every other 400 or 413 (another version, none, malformed, an intermediary) puts a lone rejected item at the end of the queue for a fresh sequence later, with the usual backoff, so captures behind it go through. The existing bound holds: 2,000 items or 5 MB, oldest first. The host's screen, collect, described and photo schemas strip unknown fields like the heartbeat's does; known fields stay validated.
4. **No protocol range.** Versions converge by themselves and rule 3 covers the gap. Add one with the first break that is not a rejection.
5. **Its own updater, `HelperUpdates`**, a Sparkle driver and delegate used only in the `.helper` role. `MacUpdates`, its session, `status.json` and `LifeRecovery` are never started there. `feedURLString(for:)` gives the target's own release feed (from `SUFeedURL`, version checked again). Sparkle still refuses downgrades and verifies EdDSA and team. A background check answers install only for the exact `updateTo`, an application, not informational; at every stage, a resumed one included, it reads `updateTo` again first and otherwise dismisses a download not started, and skips at ready or when a resumed install is found (dismissing that one would still install it on quit). Skipping a found update also blocklists the version, so each background check first clears `SUSkippedVersion`. The menu's own check uses Sparkle's standard windows through the same updater; one session at a time (`sessionInProgress`).
6. **No password prompt.** Before a background check the app and its folder must be writable by this user. If not, or in a build with no updater, nothing starts and the state is `needsClick`.
7. **The collector is not stopped for the swap.** A helper converts no data, so the old collector keeps capturing on its open binary, and a failed install, even after Life quit, loses nothing. The relaunched app restarts it (`satellite install-agent`), retried each tick until it succeeds. A future conversion of helper files runs inside `install-agent`, between unload and load.
8. **One loop in the app, at launch and every 15 minutes, from `/Applications`.** It reads the role each time: a Mac paired while running as host first retires the host side (supervisor stopped, `MacUpdates` heartbeat, offers and scheduled checks off, a question left open in Sparkle's window answered no; its alerts never hold a session) and starts `HelperUpdates` only once no host Sparkle session is in progress; paired with a usable token means open at login on, collector restarted once, then an update check. Disconnected or parked only: open at login off, nothing else.
9. **Real state only.** The app reports `updating` when a download starts, `needsClick` for decision 6, a permission error or three failures in a row on one version, counted when Sparkle ends a check cycle (`satellite update-state <state> <version>`, kept with its target, then a heartbeat). The heartbeat sends it only while it names the current `updateTo` and, for `updating`, for 30 minutes; otherwise `available` with the version when there is an `updateTo`, `current` when the versions match, nothing when unknown, checks are off or the helper is ahead. Phones and Overview already show these. No phone change.
10. **Helper files.** Shapes do not change. A frozen fixture of the 1.5.0 helper files in `data-migration-gate.test.ts` makes a later break fail CI. `memory.md` names them: pairing and unsent captures get a Category C step; photo sync hashes re-send by themselves.
11. **Parked host data on a helper stays untouched**; admission converts it only if that Mac becomes the host again.

Out of scope: Windows helpers (none exist), phone-triggered helper installs.

## Proof

- Server tests: rejection by another version, no version, malformed and 413 keeps the item, lets later captures through, survives a restart and is accepted later; the same version and `invalid_timestamp` drop it; unknown fields accepted, bad known fields 400; re-pair during a heartbeat stores nothing; `updateTo` for each refused input; each reported state.
- Swift tests: feed URL for good, malformed and missing versions; the answer at each Sparkle stage for a matching, changed and vanished target; not writable; failure count; the loop's action for host, parked, paired, disconnected and paired-while-host.
- Live: a real signed install and relaunch without a click can only be shown on the helper Mac, following the first release after the one that carries this. The first install there is by hand (it runs a build with no updater). Until then this is named as unproven.

## Milestones

- [x] Captures survive a version difference · H01
- [x] Collector restart and open at login · H02
- [x] Silent updates to the host's version, state on the phone · H03
- [x] Helper file gate and docs · H04
