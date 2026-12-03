# Borrowed features to 9 out of 10 (3 Dec 2026)

Explanation: the plan to bring every area of `docs/research/2026-12-03-borrowed-features/report.md` to 9 or more,
measured by rerunning the `score-borrowed` skill. Reshaped after an independent plan review.

**How the PRs are batched.** Four lanes, each owning its own files. PRs in one lane land in order; the lanes run side
by side. A "waits for" note names the few cross-lane joins. Every PR is strict (desk, runtimes, memory writers, the send
guard, a migration) except PR 0. Each one runs its own plan review, adds a glossary line for every
new concept, and stays under about 1,500 changed lines.

The owner's rulings of 3 Dec: re-date the migrated matters (yes); build page watching; everything the owner's four later plans
own is out of scope (listed at the end).

## PR 0: the yardstick (default track, docs only)

- [ ] The `score-borrowed` skill, the 3 Dec report, this plan, and an Apache `NOTICE` for logic adapted from Nod.

## Lane 1: attention (`memory/attention-*.ts`, `desk/arrival-route.ts`, `desk/thread-entries.ts`)

- [ ] **A1, bounded and unfrozen.**
  - The observer gets only relevant matters: those whose people, chats or sources the batch touches, plus the due
    ones; closed matters only inside the reopen window. A new "matter" read lets the model look up any other matter
    by words or person, so none is out of reach (Nod's `index` plus lookup). A size ceiling on the list is the safety
    net, not the rule (the owner's choice, 3 Dec, over a fixed 30).
  - Batches are capped and chunked.
  - A run with every change rejected still saves its seen list, with a retry cap.
  - The sweep treats a missing `nextCheck` as due, spread by id. No migration is needed for that.
  - **Migration (the owner's OK, 3 Dec):** restore the deadlines dropped from the 429 migrated matters.
  - Bugs:
    - The sweep passes matters by key, so a colliding key can't reopen a closed one.
    - An invented id is refused.
    - A rejected sweep moves `nextCheck` forward.
    - The event id comes from the newest source by time.
  - Matter identity: a primary source record and revisions, like Nod.
  - Re-screen when the owner's rules change.
  - The read loop gets Nod's read limit.
  - The eval: made-up fixtures for the code-decided parts in `bun test`. The model-judged population eval stays a
    script, run on a small sample per PR, never inside `bun run check`.
- [ ] **A2, complete and learning.** Waits for D1.
  - **Deletes** the old lone-matter path: every card has had the attention judgment.
  - Stage 0 takes the ledger's open to-do items, and never drops a unit that matches an open matter.
  - Delivery calls D1's single bad-moment function: quiet hours, the high-impact deadline exception, and pending
    delivery, which re-offers once the bad moment passes. Attention passes readings only.
  - "Probably done" stays quiet on the matter, as the spec says.
  - Feedback:
    - Useful and not useful come from reactions on Life's cards (reactions become replaceable and removable) and
      from the owner's own words.
    - A wrong closure is rejected through Undo.
    - A new "catch" rule re-checks the last 14 days of already-seen messages, and never the whole archive.

## Lane 2: runtimes (`desk/runtimes/*`)

- [ ] **R1, results.**
  - Spike first: can Claude's `PostToolUse` rewrite shell and web output, and does Codex have a hook that can? Only
    then build.
  - Spill large results to a file with a head-and-tail preview, capped from the model's window.
  - Data wrapper and notice on shell and web results.
  - Keep the last 4 images.
  - Same behaviour on pi, Claude and Codex. Door and reads results are wrapped at their source in G1.
- [ ] **R2, reliability.**
  - The failures stop counts only invalid calls and listed errors, and resets on success.
  - Session repair skips aborted or failed answers.
  - Provider pause:
    - only provider errors count;
    - tracked per model and saved to disk;
    - never doubled during an open window;
    - rate limits recognized by status code.
  - The silent-model timeout on all three runtimes.
  - The owner's context stays fresh inside long Claude and Codex turns. It is already sent at the start (`systemPrompt.append`, `developerInstructions`); the gap is that it fades later in a long turn.
  - In-turn spending on all three: Claude's `total_cost_usd`, Codex's tokens.
  - Helpers lose the door on Claude and Codex.
  - Codex: re-verify the guard's trust at each start, and confirm by test that its hook fires on MCP calls.
- [ ] **R3, switching, part 1** (Cindy).
  - A capabilities object replaces branches on runtime names.
  - One MCP bridge; **deletes** the stdio duplicate.
  - Parked sessions get an age and model watermark.
  - A failed resume starts a fresh session.
  - A move to pi is no longer permanent.
  - One config folder per pi session.
- [ ] **R4, switching, part 2.**
  - A delta handoff built by code from the transcript and the store; **deletes** the model-written notes turn.
  - One warm Codex app-server and one warm Claude process.
  - Input coordination: a message arriving mid-turn steers the running turn, with Nod's wrapper sentence. Adds the
    rule to `desk.md`.

## Lane 3: the door (`desk-door.ts`, `door-mcp.ts`, the reads server, `desk/` waits)

- [ ] **G1, the door.**
  - The door and the reads server wrap their results as data at the source.
  - **Deletes** the keyless `/session/<ref>` route; the Life plugin reads its key from the agent's own config.
  - The door stops offering the `what-to-ask` effect. Stored lines are already turned into `suppress` at start.
  - The action log: each act with the owner's words that allowed it, as a connector read.
- [ ] **G2, page watching.**
  - A wait that wakes only when a public page or a file changes, checked by code with no model.

## Lane 4: delivery and cards (`desk/gate.ts`, `host/owner-state.ts`, `memory/instructions.ts`, `host/card-push.ts`, `memory/card-problems.ts`, `memory/fix-checks.ts`, `desk/main-session-lines.ts`)

- [ ] **D1, delivery and rules.**
  - One bad-moment function in `owner-state`, used by the gate, by A2 and by background work, which waits for a good
    moment (Nod's `due()`).
  - The gate checks `quiet` and batching before failing open. Low importance stays quiet. Delivery needs strong
    evidence. A burst can't pass ungated (`PENDING_FOR`).
  - Nothing here is a fixed taste: the thresholds are code, but what counts as important, quiet or strong comes from
    the owner's own words to Life (the instructions) and, with A2, from the feedback on past cards.
  - One precedence function for instructions, ordered by time (a later correction changes only what it addresses),
    used by the gate, `card-push.ts` and `card-problems.ts`.
- [ ] **D2, cards.** Waits for A1.
  - A card asks again only when a cited source's version changed, across agents, reusing the attention store's
    `sourceVersionsOf` unchanged.
  - Fix checks keep the last good read; an unreadable reply counts as a failure.
  - Rules in code for the agents' `doing` line: 80 characters, no links, no tool names. The `search` step stops
    showing the raw query.
  - **Deletes** the card `follow` requirement (a suggested next ask, stored but never shown): the owner chose to
    drop it (3 Dec, #2006).

## Left to the owner's later plans (not scored here)

Four plans of 1 Dec own these; the scoring marks them n/a so the two never overlap.

- **Trust & Safety Enforcement:** the isolated trust check, the mail check and hiding login codes, magic links and
  reset links from agents (live gap: `redact()` passes them today), the owner-started gate. The owner's rule for it
  (3 Dec): when the gate stops an agent woken by a message, the agent brings the needed act to the owner as an ask,
  never drops it silently.
- **Execution Reliability:** run fences, the outside-act mark and no blind retry, the loop guard, the stall watchdog,
  time limits on begun turns, boot-session locks, durable pending steps.
- **Procedural Skill Memory, Aggregate Recall & Eval Rigor:** saved procedures, counting questions (with #2003), the
  injection evals.
- **Zero-Secret Credential Handoff:** credential handover.

## Then

- [ ] Rerun `score-borrowed`. Every area at 9 or more, or the gap comes back into this plan.

## Debt plan

Track: strict (desk, runtimes, memory writers, a migration, the send guard, prompts)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the report's file:line findings; each PR re-runs `rg` over its lane before its own plan review.
Shape: one result pipeline for all runtimes; one bad-moment function; one precedence function for instructions; one
source-version check for cards and attention; the guard endpoint as the
single place every guard check passes through.
State: per-model provider pause (on disk); attention feedback; page-watch waits; restored deadlines (migration).
Deletes: the lone-matter path, the door's `what-to-ask`, the card `follow` requirement, the model-written notes turn, the
stdio bridge duplicate, the keyless session route, branches on runtime names, the fixed 20k result cap.
Net lines: about +2,500 / −2,000. Page watching is most of the growth; every fix-only PR aims at zero or below.
