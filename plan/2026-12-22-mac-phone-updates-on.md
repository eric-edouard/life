# Turn phone updates on for the Mac [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/mac-phone-update-recovery
Issue: [#4669](https://github.com/eric-edouard/life/issues/4669), Mac section. Windows did the same in [its plan](2026-12-22-windows-phone-updates-on.md).

**Goal:** a paired phone can update a Mac. If the update fails, Life comes back on the previous version or keeps running on the new one, its data is intact, and nobody has to edit a file to get out.

**Not in this plan:** updating at the Mac itself stays Sparkle's own path, without recovery, exactly as today. No new hosting, flags or shims. The layout of the phone's Updates sheet.

## Found while reading the code
- **No phone update could ever have started.** `Supervisor.canDrain` needs `voiceRefresh == nil`, and nothing clears it after the first refresh. No test covers it.
- **A busy Mac is never quiet.** `quiescent` answers no for any live process of the user it can't read. One zombie, or any program still running from a deleted file, is enough, whoever it belongs to. The watcher then ends in `manual`, and an update that changes a store can't cross the write boundary.
- **Voice is the only launchd job that runs from inside Life.app.** The bridges run from a copy outside it. Voice's programs come after `/usr/bin/env`, so the whole argument list is searched.
- **The gateway's hourly web address check can write settings before the boundary** (`takeAsOrigin`), beside `POST /web-address`.
- **Some ends leave Life closed.** Once `restoring` has asked the new app to quit, `manual` starts nothing.

## Decisions
1. **Voice jobs stop with the app and come back with it.** One function in `MacRecovery` boots out each `com.ericedouard.life.*` job that runs something inside `/Applications/Life.app`, keeps its plist, and confirms it is gone. The drain and the watcher both call it, always after Life's own helpers have stopped, so nothing loads a job again. Every start of an admitted Life runs `voice start --refresh`, which loads a job that has a plist and isn't loaded; a failed refresh is tried again on the app's 60-second pass. A login in the middle loads the plist, and the command gate refuses it until the boundary.
2. **`voiceRefresh` clears when it ends**, unless a newer one replaced it.
3. **Nothing old keeps running into an update.** After the drain, only the app itself may still run from `/Applications/Life.app` (an import, an agent's command). Anything else within 20 seconds: Life starts again and the update ends `failed`, nothing installed. Only a tool an agent left running on Life's own Node (`Resources/t3/bin/node`, such as Playwriter's relay) is asked to end: it would otherwise run until a restart and fail every update. A script an agent left on `$LIFE_BUN` runs as `Helpers/life`, like an import, so it is left alone and the update ends `failed`.
4. **Quiet means Life's own installer isn't running**: Sparkle's `Autoupdate` whose first argument is `app.life.mac`, or its progress app for `/Applications/Life.app`. Other apps' installers, dead and unreadable processes no longer count. Before a restore the watcher asks Life to quit, unloads the jobs, and after a minute ends what still runs from the app (SIGTERM, then SIGKILL): nothing has been converted, or both versions store the same shape.
5. **The Mac is never left without a running Life.** Every end of the watcher opens Life if it isn't running, unless its installer is. While no app is installed the watcher never settles: it keeps trying to restore, and after an error launchd starts it again.
6. **Records heal at Life's start, before admission** (`/Applications/Life.app` only). Unsettled: its plist is written again if missing and its job loaded. If no watcher holds the lock within 30 seconds (its program is gone, or macOS blocks the background item), the app takes the lock and parks the record itself: `repairNeeded` past the boundary, else `manual`. A record that was read and makes no sense, or whose attempt folder is gone, moves to `transaction.json.unreadable`. A file that can't be read now stays. Each journal save is flushed to disk.
7. **The previous app can't be opened over converted data.** Its copy is deleted once the boundary is crossed or the update ends `updated`; so is the failed app after a restore. While kept, neither is named `.app`.
8. **An offer without a store shape stays at the computer.** Today a missing shape counts as unchanged.
9. **A `failed` update can be tried again from the phone's Check**: nothing was installed. `rolledBack` and parked ones can't.
10. **A parked record clears once Life runs.** `clearParkedUpdate` moves from `windows/` to `updates/`. The Mac's watcher job calls it each minute; it runs only once admitted. If the previous version is the one running, `refused.json` keeps the failed release from being offered to the phone again. The Mac app reads that file, and drops its stale `manual` status once the record is gone.
11. **A moved-aside record is reported once, on both platforms**, by its modification time, whoever moved it (one of the four Windows follow-ups; same fix).
12. **Arming deletes earlier attempts' app copies** and leftover recovery jobs, and keeps their records.
13. **One gate on the gateway's local port.** While `isBeforeWriteBoundary()`, every local route but `GET /status/migration` answers 503. The hourly web address check skips its turn. The phone's `/host-update` and sign-in stay open: they must, and they write no store in the rollback shape.
14. **The ten minutes to install count from the hand-over** to the installer, not from the tap: the download before it has an hour, and Life hands over only while the watcher is sure to still be there. If Life quits before that, its next start cancels the attempt.
15. **The switch goes last**, by deleting `recoveryProven`.

## Proof
- **Unit (Swift):** `canDrain` true after a refresh; a failed voice refresh retried; which plists, processes and installers count as Life's; no settling without an app; an unreadable record, a missing folder, a busy file, and a record no watcher holds.
- **Unit (server):** clearing and reporting on both platforms; each local route class refused or allowed at the gate; the web address check skipped.
- **Rehearsal on a GitHub Mac, no secret** (`mac-recovery.yml`, its own queue instead of Life CI's): the workflow builds N, N+1 with the same store shape, and N+1 with a changed one, with a throwaway update key and feed on the runner's own https. The checkout alone turns the switch on, replaces the signing-team check (such a build has no team) and adds a way to make N+1's admission fail before or after the boundary. A loopback phone pairs (`pair-fixture.ts`), reads the offer and taps Update. `archive.sqlite` is seeded first, since a runner is too small for local speech and the voice server then runs only for existing recordings; the script checks voice answers, and that the journal's two shapes differ, before trusting a result. **First milestone: N serves on the runner and can be drained**, before any mode counts.

| Mode | Must end as |
|---|---|
| update, changed shape | `updated`; the new voice server answers; pairing, settings and data kept; one app copy left |
| fails before the boundary, watcher killed on the way | `rolledBack`; previous version serves; stored data byte for byte the same; a refused command and a refused local write meanwhile; voice answers |
| same shape, never healthy, new voice server running | `rolledBack`; voice answers from the previous app |
| fails after the boundary | `repairNeeded`; never rolled back; serves again once the store reads; record cleared without a restart; next update offered |

- **Signed rehearsal:** only the release workflow may sign, and only from `production`. Its manual run gets a `rehearse_recovery` input: switch on in that checkout, sign N and N+1, run `update` and `before` with the real team check. The signing keychain and every secret are gone before a rehearsal app starts; the switched-on builds are never uploaded, carry no PostHog token, and publishing still needs a tag. It also checks that N and N+1 satisfy each other's signing requirement, the rule macOS ties grants and Keychain items to; no real grant or item is tried.
- **What no runner can show:** a tap on a real iPhone through a real network, and grants on a Mac someone uses. If that is all that is left, the owner decides once.

**Reviewed 2026-12-22** (independent, fresh session, `2eb0187c7c`): reshape, six blockers, all folded in above with the reviewer's own fixes (3, 4, the retry in 1, the takeover in 6, 7, 8 and the rehearsal's first milestone).

## Milestones
- [x] Recovery · all but the last decision, switch off, independent review, landed in #4720
- [ ] Rehearsal · the four modes pass on a GitHub Mac
- [ ] Signed · `update` and `before` pass on a signed build
- [ ] Switch · evidence, independent review, delete `recoveryProven`, docs, `SECURITY.md`, #4669

## Risks
- GitHub Mac runners: runs 51141289724 and 51154709464 ran no step (`The job was not acquired by Runner`). A run can wait an hour or fail the same way; the build and the modes are separate jobs, so a retry repeats only what is missing.
- Sleep counts against the watcher's limits. A Mac asleep mid-check may roll back or park a good update. Both are safe and clear by themselves, so this stays.
- The first release that can be updated from the phone is the one after the switch ships: the installed version is the one that arms.

## Standby checkpoint, 23 Dec 2026 13:20
On standby by the owner's order; nothing runs. The switch is off on main and in 0.18.0. **No failed update has yet been shown to roll back on a Mac.**

- **Landed:** recovery #4720, rehearsal #4755, upgrade proof #4819, #4857, #4859, rehearsal fixes #4970 and #5003 (8f139b2f5a). Both fixes are to the test, not the app.
- **Shown:** signed run 51287576723, `update` passed; `before` stopped in the test before the rollback. Unsigned run 51294860618, `before` stopped the same way. `never` and `after` have never run.
- **Ready to run:** run 51312304318 (695cfc97f0, has both fixes) built its apps, then waited for Macs and was cancelled for this standby. Until 26 Dec 11:41 UTC `gh run rerun 51312304318 --failed` runs the four modes without rebuilding; after that, `gh workflow run mac-recovery.yml --ref main`.
- **Then:** once all four pass and production carries #5003, the signed run: `gh workflow run release.yml --ref production -f version=1.0.0 -f rehearse_recovery=true`.
- **Then the switch:** this branch, `t3/mac-phone-updates-on`, deletes it. `git rebase --onto origin/main 679156e577`, a fresh review of the result, then the owner's word.
- **Stays unproven even then:** a tap on a real iPhone, permissions and Keychain items on a Mac in use.
