# Keep Ask Life working and keep the owner informed [PAUSED]

Created: 2026-12-17
Updated: 2026-12-17
Branch: t3/life-ask-native-continuity-p0-p2

Revised after two independent reviews. The owner approved P0 and P2 together on 17 Dec 2026 ("go"), with the prompt changes, worker result notifications and delivery into the original conversation they need. Existing authority stays as it is. P1, P3 and P4 wait for the owner's evaluation of the result. This continues the [native agent baseline](2026-12-17-native-agent-baseline.md) after #3435. Compare at the current effort and address conversation continuity before broader context work.

**Success means the owner can give Life a difficult task, leave, return, steer it and get a verified outcome without chasing an agent.** Use T3 with Codex as the reference for interactive work. Life adds reliable memory, durable follow-up and a phone experience that can survive a disconnected conversation.

Keep Life's own memory and separate working folders. Keep Astra at medium effort, existing approval and send checks, read-only turns, per-turn credentials and the current requests-only setting. Leave skill discovery and unrelated runtime changes aside. Measure cost and latency now. Defer cost optimization until continuity works.

## Milestones

- [x] Plan · Record the decisions, current failure modes and acceptance checks.
- [x] P0 · Keep long work and conversation going together. Include recovery, handoff receipts and delivery before removing the cutoff.
- [ ] P1 · Extend coordination and queue visibility across concurrent Matters.
- [x] P2 · Let the native runtime manage conversation length and compaction. Independent of P0 and P1.
- [ ] P3 · Supply the context that affects decisions and compare outcomes at equal effort.
- [ ] P4 · Extend the proven behavior to initiative across Matters.

## One case to prove first

Ask Life to compare two fictional supplier offers. One worker is busy. Another can investigate independently. One result needs an owner decision. Correct the deadline and ask “What time is my flight?” while the comparison is running. Close the phone and return after five minutes. Repeat with a helper restart. Also run the comparison directly with all the evidence available and no delegation.

The flight answer arrives while the comparison is still running. The owner can see what has started, what is waiting and why, change the request or stop it. The comparison reflects the corrected deadline and arrives once in the original conversation, even with the phone closed. A lost main turn has the explicit recovery outcome below. No repeated status checks, repeated actions or silent loss of work.

## P0. Keep the conversation usable throughout the work

The [five-minute limit](../apps/server/src/agent-service/main-session/main-turn-end.ts) was meant to free the next ask. Deleting it alone can leave a refused steer waiting on `running.ended` indefinitely. Prove the following together before removing it. Let the agent choose direct work, native helpers, durable assignments or a combination. Never force delegation by duration, in code or in a prompt.

Run **every P0 proof twice** with synthetic data. First set `agentService.requestedWorkSince` before the owner's ask, matching requests-only operation. Assert the setting is active. Then repeat with it off. Include stale work from before the boundary and verify it stays dormant in requests-only mode.

### Answer while working

Keep one main session, one dispatcher and [steering](2026-12-17-steered-replies.md) by default. An accepted correction reaches the active turn and any affected outstanding work. The agent judges meaning. Give it a way to publish a checked answer to a particular follow-up immediately, linked to that entry and available on replay. Preserve the shared turn's one final answer. The current [steer prompt](../prompts/main-session-steer.v3.md) already asks for an early answer. Verify what actually reaches the phone.

Keep a refused steer visible, separately addressable and stoppable. Deliver it once at the next opportunity. Never retry a possibly accepted request. While a tool blocks the model, distinguish received from actually read. Keep Stop available. Measure refusals and time to the first useful answer before introducing a second answerer.

**Prove it** with a controlled long investigation held open. Test an accepted correction, an independent question, a definitive refusal, ambiguous acceptance and an accepted steer while a tool blocks. Check the phone during the block and after reconnect. Release the tool while keeping the investigation open. Require the flight answer before the investigation finishes. “Thinking” alone fails. Race startup, Stop and duplicate input. Record the writing turn and its actual power.

#### If a question cannot get through

Keep **Ask separately** as a fallback proposal for a blocked or refused question. Prove the simpler path first. If it leaves the flight question stranded, resolve this gap before removing the cutoff. The owner's explicit choice before sending or on a definitively refused entry claims it once and removes it from retry. An accepted steer stays with main. Never route by guessing what the owner meant.

If needed, use a dedicated standing lookup agent through the existing dispatcher, independent of the comparison's busy workers. Only an explicit owner request starts a lookup. Record the original words and action time. Its fixed role caps every turn at `reads` even though [owner-opened assignments](../apps/server/src/agent-service/assignments/assignment-power.ts) normally run at full power. Recompute the ceiling each turn and start a fresh restricted session. Keep ordinary workers unchanged. Supply authorized conversation context and priorities. Return a checked reply only to its own entry. Explain missing access or a busy reader. Offer to pass a correction to main on the owner's choice.

**Prove the fallback** with a busy comparison worker and a blocked main tool. Require a separate flight answer before releasing either, including on replay. Verify the writer and power. Test first dispatch, reminder restart, recovery after helper restart, later owner words, runtime move and a card answer. At each boundary prove an allowed read and refused write, handoff and send at the tool server or sandbox. A model declining voluntarily proves nothing. Verify no start from a poll or stale tap.

### Make a promise Life can keep

At [handoff](../apps/server/src/agent-service/main-session/main-session-handed-work.ts), return the work reference, actual state, known queue reason, next event or credible estimate, and where the outcome will arrive. Acceptance alone proves assignment. Make explicit what can proceed independently. Notify an active parent of results as evidence without polling. A native helper can return directly within its live turn.

If a promise must outlive main, record **one responsible assignment** with the original ask, outstanding dependencies and delivery destination before promising a return. For the comparison, one of the two authorized workers owns the comparison and receives the other's result through a durable wake. It checks both against the latest correction, requests any necessary owner decision, then delivers one verified comparison or explains the blocker. No permanent supervisor or expansion of authority over the owner's data. If no eligible assignment accepts responsibility, expose that fact and keep the work with the active agent or report the gap.

Use the [late reply](../apps/server/src/agent-service/main-session/main-questions.ts) writer. Keep the delivery obligation independent of [temporary questions](../apps/server/src/agent-service/store/thread-writes.ts), which can expire after a clean worker turn even when that turn only set a wait. Commit the checked follow-up to the original thread once, then notify where permitted. Include it on resumption. Give the active parent visibility without making it a second publisher. Worker results never become owner words or start an unsolicited main turn. Respect requests-only mode. Preserve the pending obligation until delivered, explicitly stopped or superseded.

Under [requests-only admission](../apps/server/src/agent-service-reads/requested-work.ts), the responsible assignment explicitly waits for a named dependency on the current request. Only its matching result can wake it through that wait. Check this at selection, claim and steering. A worker finishing, an inferred match or a poll grants no authority. If the result arrives before the wait, read the recorded result as evidence during the authorized turn. Close the race by checking for the result when committing the wait.

**Prove it** with main already finished, results arriving in either order, a wait after the first worker turn, a failed handoff, a corrected deadline, an owner decision and a restart between receipt and delivery. Test results before, during and after wait registration, including after question pruning. Refuse an unrelated result, a prior request's result and one with no matching wait as wake sources. Race duplicate delivery, cancellation, deletion and supersession. Check the original thread for one current comparison and no stale reply. A push alone proves nothing.

### Distinguish disconnect, interruption and Stop

- **Phone disconnect.** Work continues. Reattach by ask key. Reuse [public progress and replay](2026-12-16-ask-life-progress.md). Show the last confirmed activity and distinguish working, waiting, disconnected and interrupted. A heartbeat proves connectivity only. Test stream idle handling separately from a long healthy tool, silent provider failure and the question wait that becomes a late reply.
- **Helper restart.** Preserve durable assignments and their return path. For a lost main turn, settle the turn and entry together as interrupted. Show confirmed outcomes, unresolved effects and what is still running. Offer **Continue** in the original conversation. The tap is a fresh owner instruction. Resume the native session where safe, reconcile uncertain actions before retrying and reuse existing assignments. Never automatically replay a possibly dispatched ask. Test crashes before and after each effect and after a handoff, including a lost in-memory question waiter.
- **Stop.** Move the [timer's escalation](../apps/server/src/agent-service/main-session/main-turn-end.ts) to explicit Stop. Cancel, then force a runtime stop if cancellation hangs. Prevent late publication for stopped work. Distinguish stopping the main turn from cancelling an outstanding assignment and show what remains. Test Stop racing completion and a runtime ignoring cancellation.

Change [turn recovery](../apps/server/src/agent-service/agent-turns/recover-agent-turns.ts) for main asks only. Keep compaction's separate caller limit, bounded startup and lost-process detection. Check an unbegun turn, a dead process and productive work well past five minutes. Show when a Mac swap is waiting on active work and verify it proceeds on settlement. A release must never silently kill a healthy ask.

## P1. Coordinate across Matters

Extend P0's receipt to a shared view for the agent and phone. [Thread reads](../apps/server/src/agent-service-reads/thread-reads.ts) infer running from an absent end. [Timing estimates](../apps/server/src/agent-service-reads/agent-service-turn-reads.ts) can end at the first worker turn even if it only set a wait. Derive accepted, queued, running, waiting, completed, failed and cancelled from existing assignments, queue, turns, waits, requests and outcomes. Avoid a second stored status machine. Label what estimates predict and show unknowns honestly.

**Prove it** with multiple simultaneous Matters, a busy agent, independent work overtaking blocked work and dependent work arriving out of order. Show which work can continue, who owes the next result, what will wake them and which conversation receives it. Verify the same evidence reaches agent and owner without cross-Matter leakage or repeated reads.

## P2. Preserve the conversation

[Life's reset policy](../apps/server/src/agent-service/main-session/main-session-fresh.ts) aimed to avoid foreground compaction and paying to reread cold history. It replaces sessions above 150,000 tokens or above 75,000 after an idle hour, subject to compaction. A fresh start carries three exchanges and clips each answer to 600 characters. Idle compaction is already off in requests-only mode.

Prefer native resume and compaction. Remove size and idle resets, speculative idle compaction and artificial context overrides on the Ask Life path, starting with Codex. Check shared worker settings separately. Keep real provider limits. Releasing a warm process must preserve its conversation. Retain safe recovery for missing sessions, stale rules, deleted history and changed authority. Refresh credentials and standing instructions. Recover outstanding decisions, commitments and evidence from Life when a fresh session is unavoidable.

First check current Codex documentation and probe whether a resumed thread accepts a changed brief without retaining superseded instructions. If unsafe, rebuild from Life's current authorized context, including earlier decisions and corrections. Update the [session rules](../.claude/rules/agent-service.md) with the owner's 17 Dec decision in the same change.

**Prove it** across both old thresholds, idle time, native compaction, process restart, an updated brief and deleted content. An earlier correction outside the last three exchanges still governs the answer. Obsolete permissions and deleted material stay out.

## P3. Give judgment the right inputs

Before the first tool choice, supply active owner instructions with scope and expiry, the current goal, latest correction, relevant commitments, work already underway and what changed. Separate authority from evidence. Keep detailed references available on demand. Test a new ask, a resumed wake and a changed priority. Leave investigation, delegation and presentation to the agent.

Compare matched synthetic tasks in T3 and Life on the same Codex model at medium effort. Include a short lookup, a long investigation, a blocked decision and concurrent Matters. Vary wording and tool availability. Check actual outcomes, time to useful progress, missed or duplicate work, owner interventions, status reads and cost. Record which build ran. A prompt evaluation alone cannot establish parity.

## P4. Initiative

Once requested work passes, use existing Attention, Matter and wake mechanisms to assess which incoming changes merit investigation, further effort, silence or interruption. Test competing priorities and cases where nothing should happen. Leave live activation to a separate owner decision.

## What was decided while building P0 and P2

- **Ask separately was not needed.** The active turn answers a follow-up on its own entry (`answer_follow_up`). On the real Codex CLI, an accepted steer is read as soon as the running tool call returns, with the investigation still open. One blocking call still delays it. Evaluate that wait in use before adding a lookup agent.
- **No new table or conversion.** A handed result and the results an assignment waits for are cursor rows in the agent service's store.
- **A resumed Codex thread keeps its old brief** (probed on 0.178), so a changed brief starts a fresh session told the conversation so far. So does a deletion, because a native history cannot forget.
- **A result goes where its own ask named**, to the assignment that answers for the whole, to the conversation or to both. Review found that inheriting an earlier ask's destination could lose it.
- **A Mac release waits for an ask however long it works.** It used to stop counting a turn after an hour.

## Next action

P0 and P2 land with #3468, then work stops. The owner evaluates the experience on his Mac and phone before P1, P3 or P4.
