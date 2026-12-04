# Borrowed features to 9, round 2 (4 Dec 2026)

Explanation: the plan to bring every area of `docs/research/2026-12-04-borrowed-features/report.md` to 9 or more,
measured by rerunning the `score-borrowed` skill. Round 1 was `docs/plans/2026-12-03-borrowed-to-nine.md`
(#2017–#2029); its A2 lane never landed and is folded in here. The owner called these gaps important (4 Dec).

**Out of scope.** Gap 9 is n/a: page watching for outside or paired agents is not taken (the owner, 4 Dec; now under
"Not taken" in `areas.md`). The page watch's URL safety and the PDF digest (`core/web-fetch.ts:41`) belong to the
waits thread ("Waits: every source, proper filters, a net that tunes
itself"), which owns `events/poll`, `host/event-channels.ts` and `core/web-fetch.ts`. No PR here edits those files.
Everything under "Not taken" and "Owned by the owner's later plans" in `.claude/skills/score-borrowed/areas.md` stays
out (run fences, the loop guard, time limits on turns, the trust check, and the rest).

**How the PRs are batched.** Eight PRs in four lanes; each lane owns its files. Wave 1 starts at once (A, B1, C1, C3,
D); B2 waits for A and B1; C2a and C2b wait for C1. Reshaped after a Gemini plan review (4 Dec). Every PR is strict (desk, runtimes, memory writers), runs its own plan
review and debt verdict on Gemini, adds a glossary line per new concept, carries a regression case per bug, and stays
under about 1,500 changed lines.

**Needs his yes before building (asked through the orchestrator thread, never of him directly):** a migration (B1's
primary record for old matters, if a backfill is needed), a prompt version bump (B2 if the attention prompts change), a
new connector write (none planned). The PR builds everything else and stops at that part until the answer comes.

## Lane A: delivery (`desk/gate.ts`, `host/owner-state.ts`, `host/card-push.ts`, `memory/instructions.ts`, `desk/desk-clock.ts` `wakeDue`)

- [ ] **A, one bad moment, one provider, every instruction.** Gaps 1, 2, 7; area 1 items 2, 6; area 3 item 1.
  - Background work waits out a bad moment whatever woke it: an arriving event, a wait's wake and a deadline alike
    (`desk-clock.ts:612-650` holds only `cause === "deadline"`). His own asks and answers never wait. A held wake runs
    once the moment passes, never lost (Nod's `due()`).
  - Quiet hours he states himself hold background work in his zone (`zoneAt`). **No default night** (the owner, 4 Dec,
    keeping "no fixed quiet hours", v4 verdict 12): only Focus, a meeting, a call, a recent phone check-in or his own
    quiet hours hold work. Never raise a night floor again.
  - The gate runs on the provider he chose: drop the `"openrouter"` pin (`gate.ts:253`). A failed gate read delivers
    quietly, with no push, never a fail-open push (check Nod's failure path and match it).
  - One instructions reader for cards: `cardInstructionsOf` takes the matter's subject (`subjectOfMatter`), so the
    gate, the push (`card-push.ts:159`) and the card door read the same person and project rules.
  - Precedence on mixed scopes: a later correction changes only what it addresses, ordered by time, not by narrowness
    alone (Nod `owner-instructions.ts`).
  - A failed read is never a change: `readLogins` throws on a 200 whose `logins` is not an array, instead of reading
    "never linked" (`sources/matrix.ts:337`). Area 1 item 4.
  - Regression cases: an event wake inside a meeting waits; a gate with no OpenRouter key still gates; a project's
    "never push" reaches the push.

## Lane B: attention (`memory/attention-*.ts`, `memory/rule-matches.ts`, the night step that runs the sweep, `desk/thread-entries.ts`)

- [ ] **B1, every matter re-checked, identity, bounded index.** Gap 3; area 4 items 2, 6, 8, 9.
  - The sweep never starves the oldest: due matters ordered oldest-due first, and the per-night cap set from the due
    count so each due matter is looked at within a bounded number of nights (`attention-sweep.ts:25,66-72`). Say what
    it reads per night at 10 years of data.
  - Matter identity: a matter made before 3 Dec stops matching any primary (`attention-observer.ts:315`). If that
    needs stored matters rewritten, it is a migration: ask first (see above).
  - The open-matters index: rank by relevance so the 60 cap stops binding on most chunks (26 of 33 live), the lookup
    read covering the rest.
  - Every observer run writes its end line, even on a throw: `try/finally` from right after `begin()`, awaited
    (`attention-observer.ts:633-685`; one run from 03:55Z has none).
  - The population eval: the PR that changes an attention prompt or the observer runs `scripts/eval-attention.ts` on
    its small sample and reports pass/fail; written into `docs/operations.md` "Measuring".
- [ ] **B2, attention learns.** Waits for A and B1. Gap 5; area 4 items 4, 7; area 3 item 5. Round 1's A2.
  - Reactions on Life's cards and agent lines become replaceable and removable, and reach the agent's next turn.
  - Feedback writers: useful and not useful from those reactions and from his own words; a wrong closure rejected
    through Undo; each kept where the observer and the gate read it.
  - A new "catch" rule re-checks the last 14 days of already-seen items, never the whole archive
    (`rule-matches.ts:80` reads only open matters today).
  - Attention's interrupt honours A's bad moment: its `desk/` callers (`arrival-route.ts:199`) pass the moment into
    `shouldInterrupt`, since `memory/` may not import `host/`. Quiet hours no longer live at the card gate alone.
  - If the attention prompts or `memory-rule-matches.v1` must change, that is a prompt version bump: ask first.

## Lane C: runtimes (`desk/runtimes/*`, `desk/spending-stop.ts`, `core/prices.ts`, `desk/coding-worktree.ts`, `desk/door-mcp.ts`; C3: `desk/agent-moves.ts`, `desk/runtime-fallback.ts`, `core/session-exchanges.ts`, `host/move-read.ts`)

- [ ] **C1, safety across runtimes.** Gaps 4, 6, 8; area 6; area 5 item 9.
  - Helpers lose the door on Claude SDK and Codex: a Task or `spawn_agent` helper can't call `finish`,
    `request_decision` or `set_wait` (`claude-sdk-runtime.ts:306`, `door-mcp.ts:214`). Proved by a live run, not only
    a test.
  - An unpriced model is never free: it is counted at the dearest known price of its runtime and logged
    (`spending-in-turn.ts:97`, `prices.ts:41`). The main session's background turns get the spending stop; his own
    asks never stop (`spending-stop.ts:214`). The stop says "used", not "billed", for plan usage (`:197`).
  - Codex refuses the call past the limit instead of interrupting the turn at the 5th.
  - `coding-worktree.ts` asks the capabilities object, not `"pi"`: a coding agent moved off pi keeps its worktree.
    Claude and Codex find sessions by folder (`settle-agent-turn.ts:169`): an agent with a session in its old folder
    starts fresh cleanly in the worktree, never resumes into the wrong one.
  - Bash without secrets: refuse a Claude CLI old enough to leak the door key (a minimum version at start).
- [ ] **C2a, pi and steering.** Waits for C1. Area 2 items 4, 5; area 5 item 11.
  - A 429 is a rate limit, never an overflow, on pi 1.6.0 (patch pi-ai, as Nod's `patches/`).
  - Compaction settings for small windows.
  - A message arriving mid-turn steers a worker's turn too, not only the main session's.
- [ ] **C2b, Claude and Codex parity.** Waits for C1; beside C2a. Area 2 items 1, 2, 6, 7, 8, 11.
  - The stop after repeated invalid calls of one tool on Claude and Codex, resetting on success.
  - Codex's own silent-model timeout.
  - Large results spilled with the cap from the model's window on Claude; on Codex too if its hooks allow (prove or
    say why not); the data wrapper on Codex results, not only the notice.
  - The last few images kept on Claude and Codex.
  - A test proving Codex's guard hook fires on MCP calls.
- [ ] **C3, handoff.** Area 5 items 6, 7. Its own files (above), so it runs beside C1.
  - The delta handoff carries the files touched and the commands run, sized from the target's window, not a fixed
    8,000 characters.
  - The trip back from pi carries its delta: `returnFromFallbacks` (`runtime-fallback.ts:145-188`) goes through the
    move's handoff instead of a bare `switchRuntime`.

## Lane D: what he sees agents do (`memory/action-log.ts` moved to `host/`, `host/http/mcp-action-log.ts`, `core/settings.ts`, `desk/main-session-lines.ts`)

- [ ] **D, the full action log, no repeated lines.** Area 3 items 4, 7.
  - The action log gains settings, directory changes, agent changes, corrections, deletions and appointments, each
    with the words that allowed it. Its reader moves to `host/`, where agent and directory changes live
    (`memory/` can't import them).
  - Settings keep no history today (`core/settings.ts:423-453` overwrites): `changeSetting` appends one line per
    change with the words that allowed it, inside `changeSetting` itself so `door-mcp.ts` (C1's) stays untouched. A
    new append-only state record, not a connector write.
  - Acknowledgement dedup on the working line (Nod `task-ack.ts`).

## Then

- [ ] Rerun `score-borrowed`; write `docs/research/<date>-borrowed-features/report.md`. Every area at 9 or more, or the
  gap comes back into a plan.

## Debt plan

Track: strict (desk, runtimes, memory writers, prompts possible)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the 4 Dec report's file:line findings; each PR re-runs `rg` over its lane before its plan review.
Shape: one bad-moment rule for every background wake; one instructions reader for cards; one provider for model calls;
capabilities over runtime names; one feedback store read by observer and gate.
State: feedback on cards (B2); the settings change log (D); possibly a primary record on old matters (B1, migration, his yes).
Deletes: the gate's provider pin, the `"pi"` branch in `coding-worktree.ts`, the fixed 8,000-character handoff, the
main-session spending exemption.
Net lines: about +1,800 / −600; B2's feedback is most of the growth, every fix-only PR aims at zero or below.
