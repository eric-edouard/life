# Helper Macs update themselves to the host's version [REVIEWING]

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

1. **Host announces, helper follows.** `POST /satellite/heartbeat` answers `{ ok, version, updates }`: the host's `LIFE_VERSION` and whether its "Check for Life updates" is on. The helper keeps both in `satellite/config.json` with `hostVersionAt` (when that version was first seen). The heartbeat, not `/satellite/config`, because config reads stop behind an unsent switch change.
2. **No protocol range.** Versions converge by themselves, and rule 3 covers the gap. Add one with the first break that is not a rejection.
3. **A rejection deletes a capture only when it cannot be a version difference:** `invalid_timestamp`, 413, or any 400 from a host on the helper's own version. Otherwise the item waits (existing bound: 2,000 items or 5 MB, oldest first). The host's screen, collect, described and photo schemas strip unknown fields like the heartbeat's already does; known fields stay validated.
4. **Silent install through the existing Sparkle updater.** `feedURLString(for:)` returns the host version's own feed (`releases/download/v<version>/appcast.xml`, derived from `SUFeedURL`, version checked as strict x.y.z). So a helper never passes its host, Sparkle still refuses downgrades and verifies the archive's EdDSA signature and team. A small `SilentUpdateDriver` replaces the standard windows for these checks only; the menu's own check keeps them. No new host, no `LifeRecovery` transaction: a helper converts no data. A host with checks off means no check at all.
5. **The app does it, every 15 minutes and at launch, only in the `.helper` role from `/Applications` while paired:** opens at login, restarts the collector once per launch (`satellite install-agent`, idempotent), then checks when the host is newer. Before the swap `LifeProcesses.clear()` stops the collector; captures are already on disk. If clearing or installing fails, the collector is started again.
6. **Status without a new channel.** The collector derives `updateState`: host not newer, `current`; newer for under 2 hours, `updating`; longer, `needsClick`. Both phones and Overview already show these. No phone change.
7. **Helper files.** Nothing changes shape now except optional config keys. A frozen fixture of the 1.5.0 helper files in `data-migration-gate.test.ts` makes a later break fail CI. `memory.md` names these files: pairing and unsent captures get a Category C step, the photo sync hashes re-send by themselves.
8. **Parked host data on a helper stays untouched**; admission converts it only if that Mac becomes the host again.

Out of scope: Windows helpers (none exist), phone-triggered helper installs.

## Proof

- Server tests: rejected item kept while versions differ or the host's is unknown, dropped on the same version, on `invalid_timestamp` and on 413; unknown fields accepted, bad known fields still 400; heartbeat reply stored; the three update states.
- Swift tests: feed URL for good, malformed and missing versions; when to check (role, paired, newer, checks off); silent driver installs only after the collector stopped and restarts it on failure; parked Macs get no login item.
- Live: helper Mac on a release with this code follows the next host release by itself. The first install there is by hand (it runs a build with no updater).

## Milestones

- [ ] Captures survive a version difference · H01
- [ ] Collector restart and open at login · H02
- [ ] Silent updates to the host's version, state on the phone · H03
- [ ] Helper file gate and docs · H04
