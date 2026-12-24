# Keep the owner's goal across turns [IMPLEMENTING]

Created: 2026-12-24
Updated: 2026-12-24
Branches: t3/ask-life-worker-thread-utility and t3/life-outcome-recovery

Ask Life stays available. A worker can tell what it accepted, what changed, what remains and which evidence would resolve it, even after losing its session. T3 lets a developer inspect that work. No user has to organize threads.

## Milestones

- [x] Trace · Follow the main brief, handoff, assignment, wake, session and completion paths at 0a40700434.
- [x] Baseline · Capture exactly what each role sees and measure a full outcome.
- [x] History · Trace every agent prompt and protect the behavior behind each consequential edit.
- [x] Ownership · Preserve the purpose of the handoff through waiting and recovery.
- [x] Context · Shorten repeated input and verify discovery and compaction.
- [x] Delegation · Keep each independent request alive across subsequent asks and show every active non-main task in the existing agents pill.

## Prompt audit before edits

Inventory from both ends. Reconcile the prompt registry and generated docs with actual provider inputs across roles, powers, providers and fresh, resumed, steered, compacted and recovery turns. Include composed fragments, tool descriptions, runtime instructions, reminder and delegated paths, indirect model decisions affecting agents and conditional refusals. Mark unused or inaccessible surfaces explicitly. Inspect synthetic inputs only in shared evidence.

Start with every `briefText` and `promptText` caller and the catalog in `scripts/gen/prompt-catalog.ts`. Check first turns, owner requests, cards, voice, connector and page help, setup, steer, health, carry, runtime moves, spending stops, send refusals, reminders, observer and meaning waits. Trace inline T3 instructions and settle nudges too. Label each by actual consumer. Account for every entry or document why it cannot reach an agent.

For approved edits follow `.claude/rules/models-and-prompts.md`, including new version files, versions.json, applicable rechecks, catalog and generated docs. Run prompt versions, source contracts and generated docs gates through the repo workflow. Keep powers unchanged.

For each surface follow Git history across renames, prior versions and inline predecessors. Record caller, purpose, source commits, original failure or owner decision, existing rechecks and uncovered behavior. Resolve conflicting instructions against the latest explicit decision. Flag uncertain intent before removal. Distinguish missing guidance, excessive direction, duplication and missing capabilities. Keep, clarify, move or remove only with a reason and a check. Avoid replacing a paragraph with a hidden routing rule.

Replay the motivating case and a materially different counterexample on the unchanged and candidate inputs, including what should remain forbidden. Verify the assembled prompt, tool availability and observed outcome. Keep historical regression cases. Require maintained safeguards and task success before counting token savings. Review changes in small groups so a regression can be traced to its source.

History spot checks at the baseline:

- `main-session-steer.v2` (56a01d9e32) distinguishes a correction to delegated work from an unrelated follow-up. Verify both while the original work continues and check which answer persists.
- `worker-brief.v1` (592bd594a6) also participates in an exact stored-text lookup (`roleStartBlockOf` → `newestWorkerOn`). Check prior failed starts and existing registrations across a wording change, including the stored versus current brief in `sessionAgentFor`.
- `agent-service-brief.v22` (19fee9785d) changed outward-action guidance. Reconcile historical intent with today's authority and test approved and refused paths using synthetic actions only.

## Decisions and checks

1. Use synthetic paired cases. Same contact, different goals (repair a device and renew a permit). Same goal, different channels (supplier confirmation by mail after a chat). Include a simple lookup, a one-off artifact, a standing watch, an explicit stop and a stranger's message. Record current behavior before changing prompts. Compare time to first useful answer, missed and duplicate actions, wakes, tool calls, cached and uncached input, output and total cost per resolved request. Separate providers and task mixes. Capture compaction events separately where available. Never infer context length from cumulative usage.

2. Keep projects for context and Matters for unresolved facts. Compare requested outcome and stopping condition with visible assignments before reuse. Offer the model scoped candidates with goal, current owner, last evidence and active waits. A shared person is weak evidence. Keep independent work separate even on the same chat. Preserve the authorized quote separately from inferred goals. Return immediately on handoff. Report only handoff until the worker confirms its watch asynchronously. Test failed registration and a second ask during setup.

   For known ongoing work, open or select the Matter before forwarding. For a direct task that grows, keep its existing assignment and direct wait while it owns follow-up. Direct notes do not persist. Verify restart recovery from the original ask and wait. If Matter-backed continuity is needed, require an explicit worker attachment to the same authorized outcome. Plain `create_matter` only records a Matter. Revalidate assignment, ask, scope, power and exclusive ownership before binding. Never silently repoint other work. Reconcile a log append followed by a failed SQLite bind by source reference. Preserve cards and waits, verify canonical watch and notes before retiring a direct wait. Test cancellation, concurrent forwarding, replay and restart between writes. Later forwarding must find one owner. Hold this change for separate design clearance if the existing path cannot guarantee recovery.

   Start with the existing Matter goal, work notes, forwarded ask, steps and named waits. Inspect what survives a closed handoff, a last-step closure and a lost session. Exercise `endStepsOfWork` through the next `matterEndOutcomeOf` tick, including owner assignments. Represent the unresolved goal before closing the last step. Preserve legitimate closure and explicit stops. If responsibility remains, retain the work and a real next trigger or report the blocker. Verify a reply can satisfy a request to reply while the same reply leaves a repair unresolved. Respect cancellation, reassignment, standing watches and owner decisions. No keyword router, mandatory supervisor call or session for every Matter.

3. Apply the full inventory above to assembled inputs. Keep role, authority, verified host capabilities and a short map of actions stable. Put the current objective, unresolved commitments, relevant evidence and wake reason in the changing message. Keep retrieved content at data priority. Put uncommon examples and argument details in accessible tool help. Verify exact tools are discoverable on each runtime before removing inline guidance. Test successful discovery, inaccessible accounts, read-only refusals, sends and cancellation on macOS and Windows.

   Measure conversation reuse, process residency and provider cache reads separately. Workers unload after turns. Keep that boundary. Resume only eligible sessions in the same assignment through `assignmentSessionOf` with runtime, scope, power and deletion checks. A replacement assignment reconstructs from authorized durable state. Measure repeated notes before adding any incremental delivery protocol.

   Main invalidates its digest on compaction. Worker `planKeeperOf` does not. Simulate missing provider history after compaction and a lost session with a pending card, previous attempt, modified goal and revoked access. At wake, supply current decision-critical facts even when previously shown. Use the existing packet reads for pending and relevant earlier cards, original ask and waits. Revalidate outstanding effects before acting, including within a compacted turn. Never retry an uncertain send. Verify restart when a compaction signal was missed. Only optimize away repeated facts with evidence of safe recovery. Keep native compaction.

4. Owner correction. Detachment from the Ask Life turn is required. A second question never implicitly stops earlier work. Give independent asks their own completion. Use the existing independent Life worker assignment for jobs requiring durable ownership and Life tools. Allow bounded T3 children inside it with normal cleanup. Preserve the main helper refusal until a child can operate under its own authority. No inherited turn credentials. No unrelated ask should wait behind work that can continue independently.

   Check steerOf, steeredEnd, answer_follow_up and settlement. Model decides whether new words amend, cancel, or add work. The model accounts for the original request and remaining entries in its final reply. A grouped reply alone cannot prove semantic coverage. Preserve legitimate shared answers for amendments. Do not replay actions. Keep original ask ids on handoff, completion, stop and recovery. Exercise slow A then independent B finishing first, a correction to A, explicit stop of B, dropped stream, late delivery and restart. Check progress and exactly one outcome per ask, or a truthful blocker.

5. Feed actual active T3 tasks including nested and provider-native subagents into the existing agent work overview alongside workers. Source transitions from scoped T3 snapshots and updates. Exclude the main turn, idle, waiting and completed children. Deduplicate by stable task identity, preserve worker identities and do not invent progress. Verify disconnect, stale updates, cleanup, more than three jobs, accessible totals and drill-down. Keep raw prompts private and respect Live Activity disclosure limits. Check iOS, Android, shared wire and existing consumers before changing the contract.

### Interruption and visibility boundaries

Keep Stop for a shared runtime turn as the safety fence until work is independently owned. A steered correction and its root share authority. A text request to stop one detached assignment targets only its receipt. Give separate ongoing work its own worker when accepted, including when requested while another turn runs. Acknowledge separate steered questions via answer_follow_up. Explicitly cover remaining entries in the final answer and keep shared replies for corrections. Test separate reporting and legitimate shared replies. Avoid interpreting prose in code or adding a mandatory acknowledgment tool. Preserve the existing safety stop on an undelivered or ambiguous steer and never automatically replay side effects.

For visibility use a disposable private snapshot per active Life turn across processes. Only project while the matching turn is open. Remove on stream end, turn close and service restart. Filter by current run before collecting T3 node id, provider and start time for pending/running rows, including native nodes without childThreadId. Track deeper children through existing followers. No raw prompt, result or progress text. Use a generic subtask label when no safe subject exists. Keep worker turn ids positive. Assign distinct negative numeric display ids per task stable for its lifetime, never use as turn references. No Matter on helpers so Android singleOrNull keeps the parent's step. Keep Live Activities on actual worker turns. Test wire decoding and detail list identity.

## Review and evidence

Independent review cleared the visibility design and recommended retaining shared answers for corrections. The first implementation landed in #5414. No automatic attachment of direct work to a new Matter, no change to turn credentials, no new stored format. A main-session Stop still stops the entire shared runtime turn. A detached assignment survives it. Stopping an entire registered agent can affect several assignments, so forward a task-specific change to the matching assignment.

The second change carries goals and agents in the changed Matter rows, shows recorded watch triggers separately from direct waits, and restores consumed quotes as data only on full-power worker turns. Recovery uses current records even without a compaction notification. Lost history is simulated. Provider compaction within a running turn still depends on T3 and the worker's context read. The model judges whether an outcome is resolved. Ending the last actionable step still closes it.

Synthetic checks cover one person with two goals, one goal across chat and mail, confirmed monitoring versus a handoff, cancellation of an unrelated ask, and a reply followed by a later payment across restart. The phone test checks four active rows including a negative subtask id. See the [prompt audit](2026-12-24-agent-prompt-audit.md) for the scope of measurements. No result here implies a real-world obligation has been completed.
