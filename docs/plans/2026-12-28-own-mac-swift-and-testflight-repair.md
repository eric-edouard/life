# The owner's own build Mac backs up promotion, and a failed TestFlight upload repairs itself [DONE]

Created: 2026-12-28
Updated: 2026-12-28
Branch: landed
PRs: #6225, #6235, #6249

## Goal

1. **A promotion no longer waits for GitHub's Macs to run its Swift checks.** The owner's yes of 28 Dec 2026: when GitHub has no
   Mac free, the promoter may run them on his own build Mac, on Life's own code only.
2. **A failed TestFlight upload starts a repair agent, like a failed promotion does.** His words of 28 Dec 2026: "Failed TestFlight
   should spin auto repair job like other repair jobs but named TestFlight repair".

## What was measured

- From 27 Dec 00:35 to 28 Dec 02:21 UTC, the Swift job of a promotion ended without ever getting a Mac 17 times. One round lost 47 minutes to
  three such misses in a row, another 49. A miss also waits for the run's other jobs to end before GitHub allows the rerun.
- No automatic TestFlight delivery has ever been confirmed. v1.3.0 and v1.4.0 failed the same way: "No Accounts", because the archive signs
  with a development profile the Mac's Xcode has no account to fetch. #6144 already cured this for the phone installer.
- A failed delivery mails once, then stays failed: nothing can queue it again.

## Part 1: the Swift checks on his own Mac

- **D1, a private command.** `LIFE_PROMOTION_SWIFT` names an executable outside this repository, like `LIFE_PROMOTION_AGENT`: `<command> <candidate sha>`,
  run in a clean detached checkout of the candidate. It runs `bun scripts/gates/hosted-check.ts apple` (every step, no scope or filter) under an account
  that holds none of the owner's data or credentials. Unset, or missing: today's behaviour exactly.
- **D2, one after the other, never a race.** When a full or `apple` run shows its Swift job never started, his Mac answers first, even while the run's other
  jobs go on. GitHub's rerun is asked once his Mac answered without a pass, or when another job never started too. "Never started" stays `isNeverStarted`: completed, no
  runner and no steps, which GitHub concludes as `cancelled`. A job that ever had a runner or a step is not that, whatever its conclusion.
- **D3, only a pass counts.** `passed` is exit 0 and every step of the `apple` group named in the log as passed or listed. Anything else, a red check included, is `unproven`: GitHub is asked again, exactly
  as today. So a quirk of that Mac can never start a repair or block a promotion; it only fails to save time.
- **D4, the order of truth, for one exact commit.** (1) A Swift job GitHub ran decides, pass or fail, whatever his Mac said. (2) Else his Mac's pass. (3) Else GitHub's reruns, six at most, as today.
  Waiting on his Mac is bounded at 60 minutes from the request, then it counts as `unproven`. An answer never carries to another candidate: a re-pin or a repair is a new commit.
- **D5, the receipt.** `<candidate>-swift.json` in the promoter's own directory: the candidate, the outcome, start and end, the Xcode version and the log. A detached worker
  writes it, whole then renamed, under its own lock, after checking its checkout's HEAD is that commit and unmodified, before and after. The schema is strict: unreadable, another commit
  or another shape is no receipt. One function applies it to a completed run, before `verifyRunOf` and `verifyScopedRunOf` judge it: when every condition below holds, that
  job **and the run's own conclusion**, which GitHub leaves `cancelled` or `failure` for that job alone, count as `success`. One unmet condition changes nothing. Each verifier (promoter, publisher, pre-push hook) finds it itself from the
  candidate, never from a path it is given. It excuses exactly one job, `iOS & macOS Swift checks (macOS)`, never started, on this candidate's own unfiltered run, when every other job **that run asked for** passed:
  on a full run the packaged Mac one included, on a scoped `apple` recheck there is no other. A scoped pass still dispatches the full proof, whose Swift job may use the same receipt.
- **D6, the worker.** `tools/promote.sh` starts it after a step, as it starts TestFlight's, so steps, approvals and reports are never held. If it dies without a receipt,
  the next step starts it again until the 60 minutes end.
- **Accepted.** This is evidence written on this Mac, as the private local checks already are; D9 of `plan/2026-12-23-promote-without-waiting.md` refused it and the owner's yes
  replaces D9 for this one job. That Mac's Xcode can be a point release ahead of the hosted pin. README's badge (`production.yml`) stays red after such a promotion, since it asks GitHub for a fully green run.
- **Proven first.** A trial of a commit GitHub had passed took under four minutes there. A second trial, of a main GitHub found red, named the same red steps. Three
  tests failed on that account and not on the code: one read the Mac's calendar, one needed a desktop's clipboard, one compared a speech model's decimals exactly. They are fixed to pass on any Mac.

## Part 2: "TestFlight repair"

- **D7, sign at export.** `testflight.ts` archives unsigned through `archivePhone`, which gains the marketing version, applies `signAdHoc` with the entitlements declared in the
  **pinned source tree** (`declaredEntitlements` takes the folder), then exports with the App Store Connect key. The archive version, dSYM and exported-entitlement checks all run before the upload receipt.
- **D8, one agent per failed release delivery.** A failed attempt without a `repair` mark gets one, saved first under the delivery's own claim, then the launcher starts one agent: role `coordinate`, title
  `TestFlight repair`. Its need is separate from the mail's, so a failure at enqueue, or one already mailed, starts it too. A launch that fails is tried on the next steps, three at most. The failure mail keeps its own retry.
  An enqueue that throws has no attempt to mark, and an unreadable `testflight.json` would throw forever. So its first throw marks the pending release itself (`testFlightRepair`, saved first), starts the same agent with the error and mails once.
  The trigger is kept: later steps enqueue again, silently, until one ends in a saved outcome. That agent repairs the cause only; `testflight-retry` still needs a readable failed attempt, so it can authorize no upload. A waiting trigger never holds the next release.
- **D9, the agent retries, and the command decides whether it may.** No report, no waiting for production: the agent lands its fix on main, then from that reviewed checkout runs
  `LIFE_PROMOTION_ROOT=<checkout> tools/promote.sh testflight-retry <version>` (the bootstrap `docs/releasing.md` already allows), which delivers at once and tells it the result. Under the delivery claim it:
  1. accepts only the current failed attempt of that version, three retries at most;
  2. refuses whenever an upload may have begun: any app, group, build number or build id on the attempt, or the recorded reason of an uncertain receipt that lost them, which also covers receipts already on disk;
     those are settled against Apple only, as today;
  3. re-runs the same enqueue, told to replace that failed attempt instead of reporting it as tracked. The enqueue writes once, at its end, whatever it decides: a new attempt carrying the raised
     count, a skip or a confirmation. A crash before that write leaves the failed attempt as it was. So the tag, the newest-release check, the iPhone-changed check and the untracked-build check against Apple all run again, and the count survives a failure at any of them.
  A failed retry mails only when the three are spent: the agent already has the reason.
- **D10, limits.** The brief forbids uploading any other way, printing keys, changing testers or groups, and weakening a check. A fault inside the released commit can't be repaired under its tag: the agent lands the fix for the
  next release and says so by mail. An agent that disappears changes nothing: the owner already has the failure mail, and the next release starts afresh.
- **D11, the stored receipt.** `testflight.json` gains optional fields only, so today's failed v1.4.0 receipt reads as it is and gets its agent on the first step. An older production can't read a receipt carrying them, so the retry
  runs from main only once production has this change. Rolling production back past it needs the mark removed by hand.

## Milestones

- [x] S01 Independent plan review
- [x] S02 TestFlight signs at export, and v1.4.0 or its successor reaches Pilots (v1.5.0, 28 Dec, by the "TestFlight repair" agent alone)
- [x] S03 "TestFlight repair" starts by itself and can retry (#6225; live 28 Dec: started by itself, delivered v1.5.0)
- [x] S04 Swift checks on the owner's Mac count where GitHub had none (28 Dec: asked by itself for both v1.5.2 candidates GitHub gave no Mac, and refused each on a failing test GitHub's own Mac confirmed on the second; passed all nine steps on main `550a592e1d`. Not yet seen live: a promotion accepted on its pass)
- [x] S05 Strict review, landing, live proof on the promoter

## Checks that would expose a wrong result

- Swift, through the promoter and both publication verifiers: a `cancelled` run with a valid receipt is accepted, only as in D5. Refused: another commit, a job with a runner or a step, a second missing job, an `unproven`, malformed or half-written receipt, a filtered run,
  a log missing a step, a modified checkout. A hosted failure after a local pass fails. An unproven, dead or late worker ends in GitHub's rerun. A scoped pass with the packaged Mac job absent dispatches the full proof.
- TestFlight: one agent per failure however many steps; a mailed or enqueue-time failure gets one too, a thrown enqueue included, once however often it throws; none for an uncertain upload; a retry refused after any sign of an upload, an old receipt with only the
  lost-identifiers reason included, while v1.4.0's signing failure is accepted; refused for another version, a fourth time, or a superseded release; a retry that fails at enqueue three times is spent, not reset; an interruption before the
  write leaves the failed attempt; a retry of a release without iPhone changes uploads nothing; no launcher still mails. The archive carries the release's version and the tag's entitlements.
- Live: the next promotion GitHub gives no Mac is proven on the owner's; v1.4.0's failed delivery starts the agent once production has this.

## Left out on purpose

Registering that Mac as a GitHub runner (this repository is public, so a stranger's pull request could reach it), the packaged Mac job, a second queue, and fixing the badge.
