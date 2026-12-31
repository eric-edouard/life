# Computer updates that land every time, in seconds [DRAFTING]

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
   (`host-updated-turn`, which needs the journal's own `updated`) don't change. No new offer or check starts before the
   journal settles. On Windows the change is in the publisher, never in `outcome()`, which those guards read.
2. **One quiet pause, not two.** `transition` keeps `quietSince`. Quiet is 2 s when the target is already installed
   with its verified identity, and stays 10 s for a missing or old app. An installer process still resets it. The watcher
   looks every 0.5 s until the health watch starts, then every 2 s. Windows: same poll change. Its fingerprints stay.
3. **A tap is picked up within a second.** The heartbeat looks for request files each second and does its full tick (which
   writes files) at once when there is one, else every 5 s. The two waiting loops poll each second.
4. **Leftover commands never fail an update.** `clear` gives commands 20 s, then asks what is left to end (SIGTERM, never
   SIGKILL), then waits 10 s. Updating at the computer already gives them less. If something still runs, Life's workers
   resume, the attempt returns to `waiting` and tries once more after 30 s, then fails as `still_running`.
5. **No "unknown" where Life knows.** New reasons, all in the existing free `reason` field: `still_running`,
   `job_stuck`, `watcher` (recovery didn't start or stopped), `check_failed` (the installed app or copy didn't pass its
   identity check), `signature`, `unpack`. Each has words on iPhone and Android, with what to do. An unmapped error keeps
   `unknown` for the phone. `host_update_failed` carries the reason through a closed list; anything else is sent
   as `other`. Only with diagnostics sharing on. `SECURITY.md` names it.
6. **Offers stay fresh.** A phone's Check, or an offer unanswered for an hour while Life isn't the front app, ends
   Sparkle's waiting session and checks again silently. The offer stays on screen meanwhile. Same version: same
   `offerId`. If that check fails, the offer stays, and accepting it goes through the existing `pendingRetryTarget` path,
   which starts only that exact version. A newer one is offered, never installed on the old answer.

### PR 2: download ahead

7. **Setting `updateDownloads`, off by default**, "Download updates ahead", beside "Check for Life updates" on
   iPhone, Mac and Android. It needs `updateChecks`. Life fetches the exact package Sparkle would choose (delta or full) into
   `host-update/`, not on expensive or constrained networks, with room to spare on disk. It checks length and
   the release's EdDSA signature. One package at most: removed when superseded, skipped, installed or switched off.
8. **Handing it over.** Sparkle refuses `file:` addresses. Its delegate's `willDownloadUpdate` points the request to a
   one-shot listener on 127.0.0.1 with a random path, serving that file once. Sparkle verifies the signature again. Any
   problem leaves the original address in place, so the update downloads as today.
9. **Not unpacked ahead.** Sparkle installs an unpacked update when Life quits, which would install without his choice.
   Unpacking costs about 3 s. Windows downloads into `packages` ahead and checks the hash again on use.
10. An optional status field `downloaded` lets the phone say "Ready to install".

### PR 3: small public downloads

11. The release builds a delta from the previous public release and signs it in the same feed. The full package stays,
    and Sparkle falls back to it. First measure memory and time on the hosted runner: one delta took 110 s and 6 GB.

## Compatibility and recovery

- The owner's 1.8.7 can't be fixed remotely. It crosses by updating at the Mac, or from the phone once no wait runs.
- The watcher that runs is the installed version's copy, so the gains show from the second update on.
- Phones: `updated` without `dataState`, free `reason` strings and unknown fields already decode in shipped apps.
- A rollback after "updated" was shown is rarer than the two minutes saved on every update. The phone says it plainly.

## Proof

- Focused tests: each reason, one test per input class of the leftover-command rule (worker, wait, lent tool, slow
  command, one that ignores SIGTERM), early `updated` with conversion pending, dead connector, wrong version and rollback
  after it, single quiet pause, stale offer with same, newer, failed and missing release, wrong length, wrong
  signature, lost file and second request for the package handed over.
- `mac-recovery.yml` on hosted Macs, `main` against the branch: tap to serving, tap to shown, downtime. Runs: plain,
  agents busy (waits and a slow command), forced failure with rollback, changed data shape. The Windows rehearsal likewise.
- Nothing runs against the owner's live Life.

## Milestones

- [ ] Reliable and fast updates · U01
- [ ] Download updates ahead · U02
- [ ] Small public downloads · U03
- [ ] Measured proof and release · U04
