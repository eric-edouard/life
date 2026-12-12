# Builders

The rules every builder brief shares. A builder is an agent that builds one PR in this repo through its verdict fixes,
then merges it once its debt verdict passes. Your brief adds the task; these hold unless it says otherwise.

## Set up

- Worktree off `origin/main` at `~/Work/life-<name>` (never under `.claude/`: fallow ignores that folder, so the check
  misses your files), on a branch named for the change; then `bun install --ignore-scripts`.
- Read `AGENTS.md`, then follow the `work-on-code` skill.
- Nothing personal in code, tests, docs or commits (AGENTS.md, Invariants). Start no sessions; use subagents only.

## The Mac

- Heavy jobs (the check, Swift and Xcode builds, simulators, e2e) are limited Mac-wide by `tools/heavy.sh`:
  three jobs in `default`, one per other lane (`land`, `sim`, `light`, `release`, `push`). The scripts take their lane themselves
  (`scripts/gates/heavy-lane.ts`) and wait their turn; the check lints and type-checks the diff first, outside the lane; anything heavy you type by hand (`swift test`, `xcodebuild`, a big
  `bun test`) goes through `tools/heavy.sh <cmd>` (`tsc` and 1–10 file `bun test` auto-route to `light`; use
  `HEAVY_LANE=sim` for any simulator, mock, or screenshot run so threads never hijack `e2e-1`). Never invent another
  lock file (such as `lockf /tmp/...`).
- No e2e or simulator runs unless your brief asks; shut down any simulator you booted when done.
- Never kill a process you did not start, never `git stash` (stashes are shared across worktrees).

## The check

- `.githooks/pre-commit` auto-fixes staged TS/Swift formatting, import order and `import type` on commit. SwiftLint reports findings in the gate. If a gate fails only on stale shrinking baseline counts, run `bun scripts/gates/shrink-baselines.ts`.
- A push runs `bun run check` scoped to your diff against `origin/main` (`scripts/gates/check-scope.ts`): the tests of the
  areas it touches, lint and types on what changed, scrub, cases and voice eval. The landing push runs it whole, Swift
  only when the diff touches Swift or what it reads (`--full` runs everything, Swift included). A clean tree that passed is not checked again.
- A new configurable is a setting definition in the same PR (`.claude/rules/one-way.md`); `scripts/gates/settings-complete.test.ts` fails without it.
- While iterating, run only the changed test files: `bun test <file>`; several at once with `--isolate`, as the gate does (without it they share one data copy, its settings and files). While a check is red, rerun only the failed step's files (`bun test <file>`, `tsc`, `ultracite check <path>`), never `bun run check` over and over.
- A test that hangs fails at 30 s (the voice server's at 60 s) with its name, and a step past its limit names its stuck file
  (`derived/check/running/<step>.log`). Fix the cause (a fixed sleep, a real clock, a shared temp path or port, a wait with no
  bound), never only a longer timeout. A slow (over 5 s alone) or flaky test met during a build or landing is deleted in
  the same push and logged on the batch's tracker issue; if it guards a named regression case, re-home the case onto a fast
  deterministic test first. Never retry a flaky test.

## Non-production changes (owner's ruling, 10 Dec 2026)

Changes touching no strict production code (`isNonProductionOnly` in `scripts/gates/check-scope.ts`, mirrored in
`.work-on-code.json` — workflows, merging, gating, agent rules/prompts/skills, hooks, tools, docs, designs, lint
configs, `apps/design/`, and dev/gating `scripts/`) skip heavy-lane queueing, full checks, test suites, PRs, debt plans
and debt verdicts, and are cleared to commit and push directly to `main` (pre-push runs only the fast `scrub` check on
changed files, plus design checks when `docs/design/**` or `assets/brand/**` changed).

## Waiting

Wait on a long command in one foreground command with a timeout (Bash `timeout` up to 600000 ms, or a loop that blocks
until a file or state appears). Never end your turn just to wait: each wake re-reads your whole context.

## Parallel batches

- Start with two builders in separate worktrees and one ready successor. Group issues that share acceptance tests and rollback. Give a shared contract, fixtures and generated outputs one owner. Other builders can prepare consumer tests. An approval hold releases capacity, but the outcome stays open.
- Keep one heavy job at a time within the campaign. Review already-pushed heads and prepare focused proof while it runs. Use `tools/sweep.sh --trace` for a local Chrome trace of completed jobs. It shows scheduler waits and overlapping execution, without command lines or checkout names. Load average alone cannot diagnose contention.
- For production batches, get independent plan review before implementation and independent code review of the pushed head. Keep the same builder through fixes. Hand off the goal, base and head, tests, remaining approvals and numbered findings with outcomes. Check the actual head after a completion event. Use the verdict's listed-fix path only where allowed. Reopen review for changed scope or invalid provenance. Escalate unresolved blockers after three rounds. Never count elapsed rounds as approval.
- Format first. When counts fall, shrink only the affected gates and inspect the diff. Reconcile health-map judgments individually. For production PRs run the pre-land check below before taking the turn.
- One coordinator orders participating PRs and direct pushes. Choose the oldest eligible change unless priority applies. Hold the turn from final fetch through remote confirmation. Only the front builder rebases. Compare the old and new patch series with `git range-diff` and recheck retirement and prompt inputs. A conflict goes back to its builder while independent work proceeds.
- On a lost response reconcile the remote commit before retrying. Stop publication on uncertain or mismatched proof. Confirm the pushed commit for direct changes. Independent closure checks the original acceptance examples on integrated main, including deferred approvals and device proof.

## Review and merge

- For strict production PRs, put the independent `## Debt verdict` in the PR body, naming `Reviewed-by`, `Plan`, `Head`, `Verdict` and a substantive `Fixes after review:` for nonempty Fix now; merge only through `tools/merge-pr.sh`, which checks the merged tree. Non-production changes need no PR or verdict and push straight to `main`.
- **Landing order (no O(N²) rebase storms):** when landing multiple PRs, rebase only the single head-of-queue PR and make that push the `HEAVY_LANE=land` push — never rebase or push PRs #2–#N in parallel while #1 is landing, and never run a separate `default`-lane rebase push before `land`.
- **Pre-land check:** run `tools/merge-pr.sh <pr> --check-only --ignore-base` before queueing `HEAVY_LANE=land` so verdict, `retiring.json`, `line-caps.json`, and deferral errors fail in seconds instead of wasting a 4-minute `land` slot. When a `scripts/gates/check.ts` fix lands on `main`, refresh each queued branch at the front before checking it.
- Close through `tools/close-epic.sh` with every box ticked and proved by a PR, closed issue or same-epic comment URL; no `--no-fetch` or unknown arguments.

## Report

Six lines or fewer, plain words: the PR link and head sha; what changed; the verdict and net lines; reworks or `Later`
items with their issue links; anything that waits on someone, and what exactly.
