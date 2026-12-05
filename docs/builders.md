# Builders

The rules every builder brief shares. A builder is an agent that builds one PR in this repo through its verdict fixes,
then hands it to the Lander. Your brief adds the task; these hold unless it says otherwise.

## Set up

- Worktree off `origin/main` at `~/Work/life-<name>` (never under `.claude/`: fallow ignores that folder, so the check
  misses your files), on a branch named for the change; then `bun install --ignore-scripts`.
- Read `AGENTS.md`, then follow the `work-on-code` skill at your brief's tier and mode.
- Nothing personal in code, tests, docs or commits (AGENTS.md, Invariants). Start no sessions; use subagents only.

## The Mac

- One heavy job at a time, Mac-wide: the check, Swift and Xcode builds, simulators, e2e. The scripts take
  `tools/heavy.sh`'s lane themselves (`scripts/heavy-lane.ts`) and wait their turn; anything heavy you type by hand
  (`swift test`, `xcodebuild`, a big `bun test`) goes through `tools/heavy.sh <cmd>` (`HEAVY_LANE=light` for one test
  file or one `tsc`).
- Start a heavy job only when `uptime`'s load is under 15. No e2e or simulator runs unless your brief asks.
- Never kill a process you did not start, never `git stash` (stashes are shared across worktrees).

## The check

- A push runs `bun run check` scoped to your diff against `origin/main` (`scripts/check-scope.ts`): the tests of the
  areas it touches, lint and types on what changed, scrub, cases and voice eval. The landing push runs it whole, Swift
  builds included (`--full` does the same by hand). A clean tree that passed is not checked again.
- While iterating, run only the changed test files: `bun test <file>`; several at once with `--isolate`, as the gate does (without it they share one data copy, its settings and files).
- A test that hangs fails at 30 s (the voice server's at 60 s) with its name, and a step past its limit names its stuck file
  (`derived/check/<step>.log`). Fix the cause (a fixed sleep, a real clock, a shared temp path or port, a wait with no
  bound), never only a longer timeout. Not yours and not reproducible alone: rerun once, then file an issue naming it.

## Design lane (owner's ruling, 30 Nov)

A PR touching only `docs/design/**` and `assets/brand/` tokens and images runs only the design checks (the designs
app's tests, `design-components`, `brand`, scrub), needs no debt verdict, and you merge it yourself with `gh pr merge`
once its push passes, without the Lander. `apps/design` (the designs app's code) is not in the lane.

## Waiting

Wait on a long command in one foreground command with a timeout (Bash `timeout` up to 600000 ms, or a loop that blocks
until a file or state appears). Never end your turn just to wait: each wake re-reads your whole context.

## Review and hand-off

- The verdict, from outside the checkout: `cd ~ && bun ~/.agents/skills/work-on-code/review.ts <checkout> <pr> <cli>
  <model> <effort>` (`claude sonnet medium` unless your brief says otherwise; reviews never on Haiku). Fix the Do-it
  items, push, then the confirm round: `cd ~ && bun ~/.agents/skills/work-on-code/review.ts <checkout> <pr> confirm
  <cli> <model> low`. Put the verdict block in the PR description.
- Hand the PR to the Lander: `SendMessage` to session `local_b8d00d3e-9ca2-4137-8bed-4e8c0f052385` with the PR number
  and its full head sha. Never merge (outside the design lane) and never run `land.ts`.

## Report

Six lines or fewer, plain words: the PR link and head sha; what changed; the verdict and net lines; reworks or `Later`
items with their issue links; anything that waits on someone, and what exactly.
