# Borrowed features to 9 out of 10 (3 Dec 2026)

Explanation: the plan to bring every area of `docs/research/2026-12-03-borrowed-features/report.md` to 9 or more,
measured by rerunning the `score-borrowed` skill. Reshaped after an independent plan review.

**How the PRs are batched.** Five lanes, each owning its own files. PRs in one lane land in order; the lanes run side
by side. A "waits for" note names the few cross-lane joins. Every PR is strict (desk, runtimes, memory writers, the send
guard, a migration) except PR 0 and the counting PR. Each one runs its own plan review, adds a glossary line for every
new concept, and stays under about 1,500 changed lines.

The owner's rulings of 3 Dec: re-date the migrated matters (yes); build counting questions, page watching and saved
procedures; leave credential handover parked (#981, scored n/a).

## PR 0: the yardstick (default track, docs only)

- [ ] The `score-borrowed` skill, the 3 Dec report, this plan, and an Apache `NOTICE` for logic adapted from Nod.

## Lane 1: attention (`memory/attention-*.ts`, `desk/arrival-route.ts`, `desk/thread-entries.ts`)

- [ ] **A1, bounded and unfrozen.**
  - The observer gets only relevant matters: those whose people, chats or sources the batch touches, plus the due
    ones, capped at 30. Closed matters only inside the reopen window.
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

## Lane 3: the guard and the door (`desk/send-guard.ts`, `desk-door.ts`, `door-mcp.ts`, the desk store, `core/redact.ts`)

- [ ] **G1, first line.**
  - One login-code check shared by `units.ts` and `redact()`: codes, magic links and reset links withheld from every
    agent and connector read.
  - The door and the reads server wrap their results as data at the source.
  - The owner-started gate: a turn woken by incoming content loses network shell calls, form submits and pushes,
    unless the owner started the work.
  - **Deletes** the keyless `/session/<ref>` route; the Life plugin reads its key from the agent's own config.
  - The door stops offering the `what-to-ask` effect. Stored lines are already turned into `suppress` at start.
  - Made-up injection cases in `bun test` for the code-decided checks.
- [ ] **G2, never repeat.**
  - A fence per run on door calls: a stale run's late `finish`, `set_wait` or `request_decision` is refused.
  - The guard marks a turn that made an outside act. Such a turn is never retried blind: the next wake says "a
    previous turn may already have acted; check first".
  - One store step adds both new fields.
  - Pending handed steps survive a restart.
  - The action log: each act with the owner's words that allowed it, as a connector read.
- [ ] **G3, runaway work.**
  - The loop guard sits in the guard endpoint, so it covers all three runtimes: 4 repeats warn, 30 stop, and search
    rotation is caught.
  - A time limit and a stall watchdog on every begun turn.
  - A daily cap on `set_wait` turns.
  - Lock reclaim keyed on the boot session id.
- [ ] **G4, trust check and mail check.** Waits for R2.
  - An isolated judge behind `POST /guard` for every outside act. It sees only the owner's authority (the owner's words,
    instructions and card answers) and the proposed arguments; code verifies the quote it cites. In the background,
    unsure means refuse. Replaces `hisWordsIn`'s quote-only check.
  - A mail check on arrival, once per message and cached, on the provider the owner chose. It fails closed on timeout. Old
    mail is never re-run.
  - Updates `SECURITY.md` ("Agents", "What leaves the Mac").
  - A model-judged injection set, run as an eval script.
- [ ] **W1, page watching and saved procedures.**
  - A wait that wakes only when a public page or a file changes, checked by code with no model.
  - Saved procedures in the agent's own folder: placeholders, read as data, patched by exact passage, at most 40,
    never a permission. G4 still judges every act they lead to.

## Lane 4: delivery and cards (`desk/gate.ts`, `host/owner-state.ts`, `memory/instructions.ts`, `host/card-push.ts`, `memory/card-problems.ts`, `memory/fix-checks.ts`, `desk/main-session-lines.ts`)

- [ ] **D1, delivery and rules.**
  - One bad-moment function in `owner-state`, used by the gate, by A2 and by background work, which waits for a good
    moment (Nod's `due()`).
  - The gate checks `quiet` and batching before failing open. Low importance stays quiet. Delivery needs strong
    evidence. A burst can't pass ungated (`PENDING_FOR`).
  - One precedence function for instructions, ordered by time (a later correction changes only what it addresses),
    used by the gate, `card-push.ts` and `card-problems.ts`.
- [ ] **D2, cards.** Waits for A1.
  - A card asks again only when a cited source's version changed, across agents, reusing the attention store's
    `sourceVersionsOf` unchanged.
  - Fix checks keep the last good read; an unreadable reply counts as a failure.
  - Rules in code for the agents' `doing` line: 80 characters, no links, no tool names. The `search` step stops
    showing the raw query.
  - **Deletes** the card `follow` requirement (not taken; see the skill's list).

## Lane 5: memory search

- [ ] **M1, counting questions** (default track).
  - First diagnose #2003's misses on the frozen copy.
  - Only if they are counting or "every time" questions: Nod's two-step recall, a plan then an `aggregate` mode
    returning every matching fact (up to 100).

## Then

- [ ] Rerun `score-borrowed`. Every area at 9 or more, or the gap comes back into this plan.

## Debt plan

Track: strict (desk, runtimes, memory writers, a migration, the send guard, prompts)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the report's file:line findings; each PR re-runs `rg` over its lane before its own plan review.
Shape: one result pipeline for all runtimes; one bad-moment function; one precedence function for instructions; one
source-version check for cards and attention; one login-code check for memory and reads; the guard endpoint as the
single place for loop, fence, owner-started and trust checks.
State: per-model provider pause (on disk); a run fence and an outside-act mark on the turn (one store step); durable
pending steps; attention feedback; restored deadlines (migration).
Deletes: the lone-matter path, the door's `what-to-ask`, the `follow` requirement, the model-written notes turn, the
stdio bridge duplicate, the keyless session route, branches on runtime names, the fixed 20k result cap.
Net lines: about +4,000 / −2,000. The new features (trust check, mail check, page watching, procedures, counting)
are most of the growth; every fix-only PR aims at zero or below.
