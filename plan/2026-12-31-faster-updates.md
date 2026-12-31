# Computer updates that land every time, in seconds [IMPLEMENTING]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/speed-up-life-updates

## Goal

The owner taps Update on his phone and Life is back, and says so, in about 20 seconds. It works every time or
recovers by itself, and when it can't it names the real cause. He can choose to have updates downloaded ahead.
Installing always stays his choice. Signature checks, rollback and data protection stay.

## What is wrong (measured on real updates, 1.3.0 to 1.8.7)

| Step | Now | Why |
| --- | --- | --- |
| Tap to download | 4 to 11 s | decisions are read every 5 s, twice, plus the safety copy (0.8 s) |
| Download, check, unpack | 15 s on a local feed | about 620 MB; the signature check itself takes 0.5 s |
| Life not answering | 4 s, or 27 s when the stored data's shape changes | the watcher waits for 10 s of installer quiet, twice |
| "Updating" while Life already works | about 2 min | the phone waits for the 90 s health watch |

- From the phone, 1.8.7 fails whenever a `life` command outlives 20 s (`LifeProcesses.clear`), typically an agent's
  `life events wait`. #6805 ends those waits. Any other long command still fails the update, as "unknown".
- An unanswered offer keeps Sparkle's session open, so a newer release is never seen and the phone's Check does nothing.
- Public releases carry no delta: 618 MB where 25 MB would do (measured: applies in 5.5 s, signature valid).

## Decisions

### PR 1: reliable and fast (Mac, Windows, server, phones' words)

1. **Done means serving.** Once the new version runs its workers and its connector answers, and no conversion is
   under way, the updater publishes the existing phase `updated`, without `dataState`. The watcher keeps its 90 s watch
   and its rollback unchanged. If it puts the old version back, the phone gets `rolledBack` as today. The journal, the
   guards that read it (`isBeforeWriteBoundary`, `mayOffer`, `isRecoveryRunning`) and the after-update message
   (`host-updated-turn`, which needs the journal's own `updated`) don't change. On Windows the change is in the publisher, never in `outcome()`, which those guards read.
   Until the journal settles: `capabilities` is empty, a check request is left unread (it expires after a minute), no offer
   opens, and the last failure isn't cleared. `requestHostUpdate` and `host-update-routes` refuse a check then ("Life is
   finishing the update"), since both allow `updated` today. For the two minutes after `updated` both phones keep reading
   every 5 s, not every 60 s, so a version put back shows at once.
2. **One quiet pause, not two.** `transition` keeps `quietSince`. Quiet is 2 s when the target is already installed
   with its verified identity, and stays 10 s for a missing or old app. The identity check runs once, when quiet is reached,
   as today at each transition. An installer process still resets quiet. The watcher
   looks every 0.5 s until the health watch starts, then every 2 s. Windows: same poll change. Its fingerprints stay.
3. **A tap is picked up within a second.** The heartbeat looks for request files each second and does its full tick (which
   writes files) at once when there is one, else every 5 s. The two waiting loops poll each second.
4. **Leftover commands never fail an update.** `clear` gives commands 20 s, then asks what is left to end (SIGTERM, never
   SIGKILL), then waits 10 s. Updating at the computer already gives them less. If something still runs, the
   attempt publishes `waiting` again with `cancel` allowed, awaits the workers' restart, waits 30 s, then for `canDrain`
   as the first time, and tries once more. `handOver` stays behind a `clear` that succeeded. A second failure resumes the
   workers first, then fails as `still_running`.
5. **No "unknown" where Life knows.** New reasons, all in the existing free `reason` field: `still_running`,
   `job_stuck`, `watcher` (recovery didn't start or stopped), `check_failed` (the installed app or copy didn't pass its
   identity check), `signature`, `unpack`. Each has words on iPhone and Android, with what to do. An unmapped error keeps
   `unknown` for the phone. `host_update_failed` and
   `host_update_rolled_back` gain a `reason` in `core/developer-reporting.ts`, a closed enum: the reasons above plus
   `busy_timeout`, `disk_space`, `download`, `permission` and `other`. `host-update-report.ts` maps every other value,
   `unknown` or none to `other`. Sent only with diagnostics sharing on. `SECURITY.md` names it in the same PR.
6. **Offers stay fresh.** A phone's Check, or an offer unanswered for an hour while Life isn't the front app, ends
   Sparkle's waiting session and checks again silently. The offer stays on screen meanwhile. `offer` keeps
   `offerId` and its issue time only when a refresh returns the same version, eligibility and notes. Anything else gets a
   new one, so an old answer can never accept it. An Update tapped while the check runs, or after it failed, is consumed and
   becomes `pendingRetryTarget` for the version shown. That existing path starts only that exact version, and a newer one
   is offered instead.

### PR 2: small public downloads

11. The release builds a delta from the previous public release and signs it in the same feed. The full package stays,
    and Sparkle falls back to it. First measure memory and time on the hosted runner: one delta took 110 s and 6 GB.

### PR 3: download ahead

The review proposed dropping this once deltas ship. The owner asked for it by name, so it stays, after them.

7. **Setting `updateDownloads`, off by default**, "Download updates ahead", beside "Check for Life updates" on
   iPhone, Mac and Android. It needs `updateChecks`. Life fetches the exact package Sparkle would choose (delta or full) into
   `host-update/`, not on expensive or constrained networks, with room to spare on disk. It checks length and
   the release's EdDSA signature. One package at most: removed when superseded, skipped, installed or switched off.
8. **Handing it over.** Sparkle refuses `file:` addresses. Its delegate's `willDownloadUpdate` points the request to a
   listener on 127.0.0.1 alone, with a 128-bit random path. A wrong path or method gets a 404 and changes nothing. It closes after
   one complete download, or when the attempt ends. The app allows local plain HTTP explicitly (`NSAllowsLocalNetworking`). Sparkle verifies the signature again. Any
   problem leaves the original address in place, so the update downloads as today.
9. **Not unpacked ahead.** Sparkle installs an unpacked update when Life quits, which would install without his choice.
   Unpacking costs about 3 s. Windows downloads into `packages` ahead and checks the hash again on use.
10. An optional status field `downloaded` lets the phone say "Ready to install".

## Compatibility and recovery

- The owner's 1.8.7 can't be fixed remotely. It crosses by updating at the Mac, or from the phone once no wait runs.
- The watcher that runs is the installed version's copy, so the gains show from the second update on.
- Phones: `updated` without `dataState`, free `reason` strings and unknown fields already decode in shipped apps.
- A rollback after "updated" was shown is rarer than the two minutes saved on every update. The phone says it plainly.

## Proof

- Focused tests: each reason, one test per input class of the leftover-command rule (worker, wait, lent tool, slow
  command, one that ignores SIGTERM), early `updated` with conversion pending, dead connector, wrong version and rollback
  after it, single quiet pause, stale offer with same, newer, failed and missing release, wrong length, wrong
  signature, lost file, wrong path, `HEAD`, cancelled and second request for the package handed over. A check asked during the
  health watch. Update tapped while a refresh runs. Both phones showing a version put back after `updated`. Each report
  reason, an unmapped one, and sharing off.
- `mac-recovery.yml` on hosted Macs, `main` against the branch: tap to serving, tap to shown, downtime. Runs: plain,
  agents busy (waits and a slow command), forced failure with rollback, changed data shape. The Windows rehearsal likewise.
- Nothing runs against the owner's live Life.

## Milestones

- [ ] Reliable and fast updates · U01
- [ ] Small public downloads · U02
- [ ] Download updates ahead · U03
- [ ] Measured proof and release · U04
