# How code moves in Life

Explanation: the path a change takes from a builder's worktree to the owner's devices and to a public release, who
fixes what when something goes red, and what wins when two goals collide. Every agent that changes Life's code reads
this first. The exact rules and commands live in [Contributing](../CONTRIBUTING.md) and [Releasing](releasing.md);
this page is the map.

## Priorities

When two goals pull apart, the higher one wins.

1. **The invariants.** Nothing of the owner's is lost, leaked or acted on wrongly ([AGENTS.md, Invariants](../AGENTS.md#invariants)).
   Privacy, security, data and send gates always block, on main as everywhere.
2. **Value reaches the owner fast.** Reviewed work with a shown outcome lands on main now and he has it within minutes.
   Only the required static check can hold a merge for CI. Slow suites, cleanup, promotion and devices run separately.
3. **Production is verified.** Only a main snapshot that passed every check, in full, becomes production. That is where
   correctness is enforced, after the fact, in batches.
4. **Tidiness comes later.** Style findings are listed, never blocking. A daily cleanup works them down.

Follow the [landing rules](../AGENTS.md#landing-on-main-read-this-before-you-hold-anything-back). The merge tool checks the exact PR head against the [static gate](../scripts/doors/static-gate.ts). Record slow suite failures in the proof for repair before production.

Main is the dev branch, and it is allowed to be red. A failing gate on main is normal traffic: the tests lane finds it
within about 20 minutes, else the promoter in its next batch, and a repair lands through main. What main must never do is ship a broken app to the owner's devices, and
the release job guards that separately (release checks, swap health, rollback).

## The whole path

```mermaid
flowchart LR
  subgraph B["Builder (any agent)"]
    direction TB
    W["Worktree from origin/main"] --> T["Single test files locally<br/>hosted CI once, at submit"]
    T --> R["Focused review<br/>of the exact head"]
  end

  R -->|"tools/merge-pr.sh<br/>or tools/push-main.sh"| MAIN[("main<br/>the dev branch")]

  MAIN -->|"10 quiet minutes<br/>(15 at most)"| DEV["The owner's Mac, iPhone<br/>and relays<br/>tools/release-main.sh"]
  MAIN -->|"a batch every 10 min<br/>while main has new work"| PROMO{{"Promoter<br/>tools/promote.sh"}}
  PROMO -->|"all checks green"| PROD[("production<br/>verified snapshots<br/>tag vX.Y.Z")]
  PROMO -->|"a check failed"| REP["Repair<br/>fixes land through main"]
  REP --> MAIN
  MAIN -->|"Linux tests all day,<br/>one run at a time"| WATCH["Tests lane<br/>release-main.sh tick tests"]
  WATCH -->|"red"| REP
  PROD -->|"signed for him alone,<br/>one tap"| MAC["Life's own updater<br/>on the owner's Mac"]
  PROD -->|"only on the owner's word:<br/>release"| PUB["Public release<br/>vX.Y.0, signed, attested"]
  EMERG["Emergency PR<br/>to production"] -. "full landing check" .-> PROD
  PROD -. "folds back" .-> MAIN
```

Three lines, three cadences: main reaches his devices continuously, production moves only to verified snapshots, and
a public release is cut from production only when he says "release".

## A builder's change

```mermaid
sequenceDiagram
  autonumber
  participant B as Builder
  participant Mac as Shared Mac
  participant GH as Hosted CI (GitHub)
  participant Rv as Reviewer
  participant Door as Main's door
  participant Main as main

  B->>B: worktree from origin/main, bun install --ignore-scripts
  B->>Mac: single test files
  opt non-direct PR
    B->>GH: dispatch group=static on the PR head
  end

  B->>Rv: the exact head
  Rv-->>B: Result: clear (strict paths: an independent Reviewer)
  B->>Door: tools/merge-pr.sh NUMBER
  Door->>GH: verify static gate for non-direct PRs
  Door->>Door: holds, conflicts, privacy scan, retirement, lock
  Door->>Main: squash with Reviewed-landing and Shown-outcome
  Door-->>B: done, move on (post-land measurement runs detached)
```

What the door wants is in [Contributing, Owner publication](../CONTRIBUTING.md#owner-publication). In short:

- **A focused review of the exact head:** `Reviewed head: <sha>`, `Result: clear`, and proof of any length (Markdown,
  screenshots, video, HTML). Prefer a real end-to-end demonstration. Say whether it was local, simulated or live.
- **Strict paths** (the `strict` list in `.work-on-code.json`: agent service, connector, prompts, doors, gates,
  workflows, release) name one `Reviewer:` who neither built nor directed the change.
- **A fix carries its regression case;** a boundary change shows its rejection too.
- Slow suites run separately and never delay a merge.

- **Routine, reversible changes** (docs, `directToMain` paths) can go straight up with `tools/push-main.sh`. Anything
  touching access, private data, sends, persistence, migrations, prompts, dependencies, gates, signing or release
  takes a PR.

Landing ends a merge-only task. If the owner requested delivery or live verification, continue to that outcome. To see it on the owner's Mac now,
ask once with `tools/release-main.sh now mac` ([Releasing](releasing.md)).

## Where to run a check

```mermaid
flowchart TD
  Q{"What are you checking?"} -->|"one to ten test files, bun check"| L["Locally<br/>(heavy.sh routes it to the light lane)"]
  Q -->|"repo-wide gates, full suites,<br/>a finished Swift change"| H["Hosted CI<br/>portable.yml group=static, voice,<br/>application, apple or all"]
  Q -->|"Swift, Xcode compiles,<br/>anything heavy"| M["Another Mac you have, or<br/>hosted CI, group=apple"]
  Q -->|"private, live, secrets,<br/>the owner's data"| P["Never on runners:<br/>locally, and on promotion"]
```

The shared Mac runs the owner's live services, so suites go to hosted CI whether it is busy or not
([What you can run](../CONTRIBUTING.md#what-you-can-run)). Dispatch `group=static` once as you hand the PR off for review (overlapping the single-VM run with review, with zero `pull_request` webhooks), and another group only when it answers a question the change still has. One dispatch per branch and group at a time: a new one of
the same group cancels the running one; other groups keep running.

## Promotion: how production earns its tip

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Idle
  Idle --> Pinned: main has unverified work, 10 min since the last batch
  Pinned --> Approval: the range changes the verifier
  Pinned --> Hosted: no verifier change
  Approval --> Hosted: independent approval bound to the candidate
  Hosted --> Local: all four groups green
  Local --> Promoted: private and live checks pass
  Promoted --> Idle: production fast-forwards, patch tag vX.Y.Z

  Hosted --> Autofix: first job fails for the code
  Local --> Autofix
  Autofix --> Repairing: something is left
  Autofix --> Hosted: format-only diff landed, recheck
  Repairing --> Hosted: fixes landed on main, recheck the batch's snapshot plus only its fixes
  Repairing --> Escalated: two failed attempts on one cause, or eight rounds
  Idle --> Fold: production has commits main lacks (an emergency fix, a repaired batch's picks)
  Fold --> Idle: a two-parent commit on main
  Escalated --> Idle: the owner runs tools/promote.sh resume promotion
```

Main stages the Windows T3 on Linux when its inputs change (`windows-t3-stage.yml`), so a promotion finds it built.
A healthy batch costs no model call except the verifier approval. Swift checks GitHub gave no Mac may be answered by the owner's own build Mac, and a packaged Mac check that got none is asked for
again at once in a run of its own ([Promotion](releasing.md#promotion)); other
jobs that never got a runner rerun alone, up to six times,
then mail. A hung job or a failed dispatch retries the same snapshot without a model, twice at most, then mails. A failed batch stops tracking main: its recheck takes its own
snapshot plus only its fixes, picked from main, so main's newer breakage waits for the next batch. A regression case
whose test landed on main after the snapshot is picked the same way without a model. The details, including versions and the bootstrap, are in
[Releasing, Promotion](releasing.md#promotion).

Two consequences to check before answering "what is blocking the release?":

- **While a batch is being repaired, only Linux tests watch newer main** ([below](#mains-tests-run-all-day)). A Swift or
  Windows breakage that lands meanwhile waits for the next batch.
- **This page describes main's promoter; the live one runs production's code.** A promoter change listed below works
  only once a promotion has carried it. Compare with `git show origin/production:scripts/doors/promotion.ts`.

The target is one hour from main to a public release (`plan/2026-12-28-one-hour-releases.md`). The state is in
`<git common dir>/life-promotion.json`, the history in `life-promotion.log` beside it.

## Main's tests run all day

Beside the promoter, the tests lane of `tools/release-main.sh` (`tick tests`, its own LaunchAgent, every 2 minutes) keeps
main's static, voice and server tests running on hosted Linux: one run at a time, always on the newest commit, titled
`Main Linux watch`. No merge waits for it, it proves nothing for a promotion, and it goes on while a batch is frozen.

A red run starts one repair coordinator, whose job ends at the first green run holding its fixes, not at a merged PR.
Still red after 2 hours, another starts and is told of the first. `tools/release-main.sh status` shows green or red and
the thread on it.

## When something goes red

Nobody waits on the owner, and nobody hand-patches production. Each kind of red has one owner.

```mermaid
flowchart TD
  F{"What is red?"}
  F -->|"main's Linux tests<br/>(the tests lane)"| W1["One coordinator until they are green,<br/>beside any batch in repair"]
  W1 --> W2["Its fixes land through main's door"]
  F -->|"a gate or test on main"| P1["The promoter's next batch catches it"]
  P1 --> P2["Deterministic autofix first<br/>(bun fmt, swift format)"]
  P2 --> P3["ONE repair coordinator per batch<br/>groups failures by root cause"]
  P3 --> P4["Up to 8 isolated workers, tiered by difficulty<br/>through the model router"]
  P4 --> P5["Each fix lands through main's door,<br/>self-contained on the batch's snapshot"]
  P5 --> P6["One recheck: the snapshot plus only its fixes<br/>(main's newer work stays out)"]
  F -->|"a release to the Mac, phone or relays"| R1["That target is marked failed at that head<br/>and retried at the next one"]
  R1 --> R2["One repair builder per target per 6 hours<br/>fixes main through a reviewed PR"]
  F -->|"a crash on his iPhone"| C1["The crash watch: a new or spiking crash<br/>on the delivered build"]
  C1 --> C2["One repair builder per signature per 6 hours,<br/>and a short mail to him"]
  F -->|"a style finding"| S1["Printed as listed:, never blocks"]
  S1 --> S2["Daily cleanup lowers the ceilings<br/>(at most 3 small PRs)"]
  F -->|"a required static check"| G["Follow the landing rules above"]
  F -->|"a slow suite on your PR"| H1{"Does the change add value?"}
  H1 -->|"yes"| H2["Name the failure in the proof and land:<br/>the repair cycle fixes it"]
  H1 -->|"it breaks an invariant"| H3["Fix it first:<br/>privacy, security, data, sends"]
```

Repairs never weaken a check, drop a regression case or change intended behavior. Mechanical fixes land on their own
proof, because the recheck proves them; a fix touching tests or behavior is checked for a bent expectation, and strict
paths keep their independent review. `tools/release-main.sh hold "<reason>"` and `tools/promote.sh pause
promotion|admissions` are the kill switches.

## When an automated thread finishes

The promoter's repair and approval threads, the release job's "Unblock the … release" and "Fix the iPhone … on
build …" threads and changelog threads (all titled with a commit id or build) settle themselves when their job is done: `t3_thread_organize` with `action: "settle"`.

A thread that hit a problem with the workflow itself (the promoter, the door, release-main, a gate or rule that slowed
landing) stays open only if its suggestion survives two checks:

1. **Not a yoyo.** It read this page's decisions table and `git log -p --since=<two weeks ago> -- docs/workflow.md
   docs/releasing.md CONTRIBUTING.md AGENTS.md` and confirmed the suggestion doesn't undo an earlier decision.
2. **Faster.** It would make landing or promotion faster, without weakening an invariant.

Then it ends with a section headed `RECOMMENDATIONS TO GO FASTER` (each: the problem it hit, the change, the earlier
decisions it checked) and does not settle. Anything else, including a suggestion that failed either check, is one line
in its final message, and the thread settles.

## Reviews without review hell

- One focused review per landing, of the exact head. Fix what blocks `clear`; push minor findings to follow-ups.
- A reviewer that keeps finding edge cases in a cosmetic gate gets one round. After that the simplest check wins and
  the reviewer judges the rest: gates catch honest misses, not deliberate tricks.
- Strict paths get an independent reviewer: never the builder, the coordinator that directed it, or the same session.
  A coordinator's "delta check" of its own worker's change does not count; get a fresh recheck.

## The decisions behind this

| Date | Decision | Where |
| --- | --- | --- |
| 16 Dec | Main is the dev branch. Reviewed work with proof lands at once, with no landing check and no blanket CI. A `production` branch takes only verified snapshots; its own emergency commits fold back into main. | #3265, `plan/2026-12-16-dev-promotion.md` D1, D5, D7 |
| 16 Dec | The owner's Mac, iPhone and relays follow main, not production. Production is for public releases only. | #3268 |
| 16 Dec | Proof on a landing has no size limit: rich Markdown, media, diagrams, HTML. Empty proof is refused. | #3267, D8 |
| 16 Dec | Repairs are batched and cheap: deterministic autofix, then one coordinator per batch, per-cause attempts, one combined recheck, escalation by mail. | #3266, D6 |
| 16 Dec | The release job gets a kill switch, a blocked state and one repair builder per failed target. | #3278 |
| 17 Dec | Repair starts on the first failed hosted job, not after the slowest one, with scoped workers tiered by difficulty. | #3291 |
| 17 Dec | Strict work needs an independent reviewer, enforced by the door. Builders are told what they can run on hosted CI. | #3331, #3503 |
| 17 Dec | Every promotion is a version (`Promote v0.x.y · n changes`, patch tags). A minor `vX.Y.0` is a public release, on the owner's word only. | #3326, #3330 |
| 17 Dec | Hosted CI is an option when the Mac is busy, not a rule. Replaced on 22 Dec. | #3357 |
| 17 Dec | Style findings are listed, never blocking; real risks keep blocking. Daily capped cleanup. | #3421 |
| 17 Dec | A hosted failure inherited from main is told apart from a new one on the exact PR base. | #3436 |
| 17 Dec | The phone builds on GitHub at once after a landing, at most every 15 minutes; the Mac signs it. Delivery never starves: 15 minutes at most behind a stream of landings. | #3365, #3383, #3487 |
| 17 Dec | A promotion approval reviews only verifier changes since an already approved ancestor. | #3450 |
| 18 Dec | Speed over polish: merge on a clear review, minor findings go to follow-ups. Building phase: delete legacy without asking. | the owner, in the T3 cutover thread |
| 19 Dec | Main may be red. Value merged fast wins over a green main; the promoter and its repairs keep production verified. | the owner, this page |
| 19 Dec | The owner: keep merging on main at full speed; a failed batch is fixed on its own until it is promoted, the rest repaired in the background. A failed batch is repaired on its own snapshot; main keeps moving. Its recheck is that snapshot plus its fixes picked from main, and production folds back into main after. | `plan/2026-12-19-pinned-batch-repair.md` D1-D8 |
| 19 Dec | The owner: "we don't care about those small things, they're gonna be repaired later; we just want to answer the question, is this added value?" A failing check on a PR, new or inherited, no longer holds a landing; only invariants, the door and required review do. The old "a new failure blocks clear" rule is gone. | `AGENTS.md`, `CONTRIBUTING.md` |
| 19 Dec | The owner: "there should never be a crash"; he chose "Repair cycle + email me". A new or spiking crash on the iPhone build main delivers starts a repair builder and mails him. | `tools/release-main.sh` crash watch |
| 21 Dec | A repair report whose fixed cause names a commit main does not hold is refused at once, instead of ending the round with that cause counted failed: a mistyped sha cost batch 9db7ca48 a round. | `scripts/doors/promotion-repair.ts` `refuseFixesNotOnMain` |
| 21 Dec | A release may start from a bounded build cache: production's tip built unsigned without secrets on main, keyed by its commit, pinned downloads re-hashed on restore. The residual risk is written in releasing.md. | `plan/2026-12-21-faster-public-release.md` R1 |
| 21 Dec | The owner: his word "release" is the approval of that tag's `release-tags` jobs; the agent he said it to approves them after verifying the tag, its safe audit and the tag's own run. The iPhone build goes to internal Pilots as soon as that run's `prepare` succeeds, beside the desktops; the external group still waits for publication. | `plan/2026-12-21-faster-public-release.md` D4, D5; `scripts/release/release-run.ts` |
| 21 Dec | A batch failing only on regression cases main already holds picks the commits the cases gate names and rechecks without a coordinator, each commit once; new cases landing during a recheck can repeat it, off the 8-round cap. Batch 9db7ca48 spent three of six rounds naming such commits. | `plan/2026-12-21-held-cases-recheck.md`, `heldCasesRecheckOf` |
| 22 Dec | The iPhone and the Mac release in separate lanes: an iPhone build held the Mac for up to an hour, and its failed recovery held every target. A failed recovery now holds its own lane; the kill switch still holds all (narrows #3278). | `plan/2026-12-22-release-lanes.md` D1, D5 |
| 22 Dec | The owner: agents may ask for his Mac's update at once (`tools/release-main.sh now mac`), skipping the 10-minute rest, at most every 15 minutes. His Mac can pause alone, so he can test an update approved from his phone on a public release. | `plan/2026-12-22-release-lanes.md` D4, D6 |
| 22 Dec | Suites run on hosted CI, busy Mac or not: optional hosted CI left the Mac at load 780 with ten jobs queued. Branches can use all five hosted Macs. | `CONTRIBUTING.md` |
| 24 Dec | The owner: no builds or tests on his MacBook unless he asks; agents stay on it. | `CONTRIBUTING.md` |
| 23 Dec | The owner: finish the work first, test once when the PR is submitted. Agents had started 249 branch runs in under two hours; 158 were cancelled and 1 passed. | `CONTRIBUTING.md` |
| 26 Dec | The owner: gate `main` merges on the fast ~90s `Static checks (Linux)` (`scripts/doors/static-gate.ts`) for non-direct PRs, while slow Mac/Windows/Voice/Server suites still never block `main`. Direct-only PRs skip CI; red-`main` repair PRs can pass `Static-check-inherited: <reason>` only when `main` itself is proven red. | `scripts/doors/static-gate.ts`, `AGENTS.md` |
| 28 Dec | Reverse #5872 scoped repair prechecks (repaired candidates run full 4-group proof immediately), split promotion Mac slots into `mac-slot-promote-apple` (`xcode-27`) and `mac-slot-promote-packaged` (`macos-26`), lower batch cadence to 10m with 60s active polling (idle fast-exit), let release-owned pause hold only `production` pushes while checks keep running, and add coordinator flake `retry` (1 per candidate SHA) plus `repair-history.md`. | `scripts/doors/promotion*.ts`, `scripts/gates/hosted-plan.ts`, `tools/promote.sh` |
| 28 Dec | Speculative sign & notarize during proof (`promote.sh ship`): once a verifier-approved candidate enters `hosted`, run privacy audit + canonical notes + `vX.Y.0-rc.<short8>` signing/attestation in parallel with proof, then reuse on `vX.Y.0` only after cryptographic producer attestation + manifest + SHA-256 verification (clean `fresh` fallback on any mismatch or repair). | `scripts/release/speculative-manifest.ts`, `scripts/release/release-{cut,run,ship,notes}.ts`, `.github/workflows/release.yml` |
| 28 Dec | The owner: main's Linux tests run all day in the background, red ones are repaired, no merge waits. He refused a gate on each merge: 7 minutes is too slow at 270 merges a day. One run at a time, never cancelled: at a merge every 5 minutes a cancelled run would never finish. | `tools/release-main.sh` `watch_tests`, `plan/2026-12-28-main-tests-watch.md` |
| 29 Dec | The owner: one automatic iPhone build an hour at most, and one at once when he asks (`tools/release-main.sh now phone`). Replaces the 15 minutes of 17 Dec: 38 builds in a day each took a Mac from other work. | `plan/2026-12-29-hourly-phone-builds.md` |
| 29 Dec | The owner: every promoted version reaches his Mac without waiting for a public release, one tap each. Built and signed by CI, installed by Life's own updater: a local swap could put an older app over migrated data and needs the release key on his Mac. | `scripts/release/mac-feed.ts`, `plan/2026-12-29-mac-follows-production.md` |
| 30 Dec | The owner: the host and mobile can each be released without the other. One tag and one version line stay; the tag says which side it ships. | `scripts/release/release-only.ts`, `plan/2026-12-30-separate-host-and-mobile-releases.md` |
| 2 Jan | The owner: run branch `group=static` dispatches on a single Linux VM fast path (skipping `plan`, `pending`, `result`, full git history and `run-step`/`check-trees`, which stay in `application`), skip `Base / Static checks` on branch static failures (narrowing 17 Dec #3436 to rely on `Main Linux watch` and `isBaseShaStaticRed`), and overlap the single `workflow_dispatch -f group=static` with review handoff while keeping zero `pull_request` webhooks. | `.github/workflows/portable.yml`, `scripts/doors/static-gate.ts`, `CONTRIBUTING.md` |

## Approved, not built yet

Check here before telling the owner something is in place. Delete a line when it is live.

Nothing now.

Next: [Contributing](../CONTRIBUTING.md) for the exact door rules, [Releasing](releasing.md) for promotion and
releases, [the maintainer reference](builders.md) for locks and uncertain writes.
