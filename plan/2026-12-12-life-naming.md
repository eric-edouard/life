# Life naming rework [IMPLEMENTING]

Created: 2026-12-12
Updated: 2026-12-13
Branch: t3/life-agent-service-cutover
Thread: 1b6802e9-32a7-40cb-87e8-b74a8d06103a
Worktree: t3-87834391-50324dc1313638d5
PRs: [#3100](https://github.com/eric-edouard/life/pull/3100), [#3101](https://github.com/eric-edouard/life/pull/3101), [#3103](https://github.com/eric-edouard/life/pull/3103), [#3104](https://github.com/eric-edouard/life/pull/3104), [#3105](https://github.com/eric-edouard/life/pull/3105), [#3113](https://github.com/eric-edouard/life/pull/3113), [#3115](https://github.com/eric-edouard/life/pull/3115), [#3123](https://github.com/eric-edouard/life/pull/3123), [#3124](https://github.com/MAD-repos/life/pull/3124), [#3125](https://github.com/MAD-repos/life/pull/3125), [#3127](https://github.com/eric-edouard/life/pull/3127), [#3129](https://github.com/eric-edouard/life/pull/3129)

## Objective

A first-time reader should be able to tell who is asking, what will change, who can act and what has actually happened. A fresh agent should choose the right tool from its name and description. A person should understand a button without knowing the server vocabulary.

**Example.** You ask Life to arrange dinner. An agent prepares a message and requests approval. You approve it. Life attempts to send it. If the network never confirms the result, Life says “It may have been sent.” Approval, sending and delivery each need their own evidence.

## Current state

The foundation landed in 3b2628153 and f795d356e. The second change cleared the remaining 12 matching lines of obsolete matter terminology and set the existing gate to zero. PR 1 landed in b09a98ce5. Both temporary counts are gone and all 20 targeted tests passed on main. Automation landed in 93a989384. PR 3a covers only erased request and answer types. PR 3b keeps the shared parent and the stored and runtime contracts together with protected callers. D20 supersedes the staged compatibility strategy.

Baseline [5c23216c3](https://github.com/eric-edouard/life/tree/5c23216c3f744597557e23f3d6200cd4ee86bb54). The inventory covered 4,200 paths, 4,099 text files, 57 current prompt documents, 636 glossary rows and 72 static tool definitions. The tool and glossary lists overlap. Automated string and declaration matches locate possible callers. They do not establish meaning or runtime behavior. An old spelling in historical evidence is often correct.

## Decisions

### Agreed vocabulary

- **D01 · 2026-12-09 · Owner-approved.** An **ask** goes from the owner to Life. A **request for you** goes from Life or an agent to the owner. A **confirmation** verifies an inference. A **decision** is a genuine choice. A **card** describes a visual component. Keep Ask Life, fact check, calendar events, Contacts cards and payment cards in their own contexts.
- **D02 · 2026-12-09 · Owner-approved.** Use **agent service** for the component responsible for agent lifecycle, assignments, sessions, execution and recovery. Use “Life runs your agents” and Settings › Agents › Run agents in the app. “Dispatcher” described only one responsibility.
- **D03 · 2026-12-12 · Owner-approved.** Use the fifteen explicit tool names in table A and the operational terms in table B. This supersedes the December 9 recommendation to retain read_thread and read_inbox. Keep inbox and conversation as natural nouns where they are clear.
- **D04 · 2026-12-12 · Owner-approved.** Apply these ten rules throughout Life. They replace the requirement for identical wording in every medium.

1. Give each name one meaning in context. Qualify ambiguous shared words.
2. Prefer explicit wording even when it takes more words.
3. Name the actor, action and object when direction matters.
4. Name a write by its actual effect, especially replacement, withdrawal or deletion.
5. Separate evidence, inference, intent, authorization, attempt and outcome.
6. Use natural language for people and precise names in code. Document the correspondence.
7. Avoid metaphors that require prior knowledge of Life.
8. Never recycle a retired name for a neighboring concept.
9. Test unfamiliar names with a reader who has no architecture briefing.
10. Change every place that teaches the current vocabulary, including prompts, rules, examples, comments, tests, documentation and tool descriptions.

### Recommended defaults for the remaining choices

Owner approved these recommendations together on 2026-12-12. They preserve the current authority and behavior of each operation.

- **D05 · Owner-composed messages.** Call text you compose an outgoing message. A draft an agent proposes is a message approval request. Both enter the same protected send path on your exact tap. Keep the historical typed record readable. A separate new send API is out of scope.
- **D06 · Request operations.** Give agents explicit verbs in help and internal functions. Keep the existing operation set on the same authorized handler. Describe preview, keep, withdraw, merge and submit separately. The original plan suggested a standalone `withdraw_request_for_owner`. Use `withdrawRequestForOwner` internally. Exposing a new write tool requires a separate decision. Prefer a tagged operation in future schemas only where clients can negotiate it.
- **D07 · Completion.** Keep “Looks done” while Life checks the evidence. Distinguish lifecycle, progress, who acts next, list membership and outcome. Preserve the closed filter’s inclusion of items under verification and the phone's ability to change responsibility. Do not silently mark these items completed or move them to a new list.
- **D08 · Messaging.** Name a reversible local hide explicitly. Keep network unsend and local hiding distinct. Explain read receipts where enabled, including merged chats. Preserve every tap and setting.
- **D09 · Instructions.** State when a mode closes matching open matters. Preserve the current effect of stopping work, suppressing a topic and limiting interruptions. Pausing instead of closing would be a separate product change.
- **D10 · Voice and memory.** Keep Voice for the subsystem. Use recordings, dictation, speaker identity, voice message or writing style for the specific activity. Retain matter, episode, observation, assignment, session, runtime and agent. Allow ordinary English verbs like ask and check.
- **D11 · Contracts.** Use the new names across all active surfaces. Preserve identity, permissions and pending actions. See D20 for upgrades.

- **D12 · 2026-12-12 · Owner.** Ship all sections in the fewest cohesive PRs, isolating mechanical changes. Gemini Neon reviewed the plan and Claude Overflow reviewed PR 1. The owner reserved both Claude accounts, then Gemini. Use Astra for all remaining work, including fresh independent reviews. Naming-only prompt version changes and required rechecks approved. See D20 for migration scope.
- **D13 · Superseded by D20.** The initial proposal kept aliases and selected names by server capability. That implementation was stopped before publication.
- **D14 · 2026-12-12 · Owner.** Execute from a precise specification using deterministic scripts. Reserve model work for ambiguous contexts, design boundaries and review. Verify each batch and every final mapping again on merged main. Completion requires zero unexplained retired uses.
- **D15 · Evidence.** Report every retired spelling, including immutable history and negative fixtures, separately from active uses. Require zero active uses. A count alone cannot identify a substitution.

### Plan review corrections · 2026-12-12 · Agent

- **D16 · Guard coverage.** Guard all canonical connector writes, including shortened names. Only the two exact fully qualified internal handoffs may pass the generic send-name check. Test helper denial, foreign servers, nested prefixes, truncation and genuine sends.
- **D17 · Dispatch.** Switch each registration together with every client, help page, plugin hook, permission check, fixture and prompt. Prove the 35 old names are absent from discovery and refused on calls. Preserve transport validation and test each role.
- **D18 · Client selection.** Upgrade the Mac and paired apps together. Use one tool name for every invocation, including token refresh. Never retry under an alternative name. Report readiness only from current evidence.
- **D19 · Receipt order.** Twelve current live receipts already depend on the eleven inputs in scripts/evals/prompt-versions.ts. Keep those inputs stable until a single coordinated switch after PR 8. Isolate mechanical changes outside the digest first. At the switch move the remaining source files and imports, update digest paths without weakening validation, activate canonical discovery and synchronized glossary, prompts, generated docs, plugin, fixtures and tool gates together. Run all required existing and changed live cases on the final input digest, once per required case. Re-run affected evidence if inputs subsequently change. Do not replace live receipts with frozen entries.
- **D20 · 2026-12-12 · Owner.** Life has one user and is still in development. Prefer one coordinated upgrade. Remove alternate tool names and client negotiation from scope. A full data migration is acceptable when needed. Inventory stored fields and queued work, prove the conversion on a copy, and run only the approved list under the app lock. Preserve the archive and history. Require zero active retired uses, including tests.

- **D21 · Review scope.** Classify each production PR by its actual diff. Ordinary refactors and test changes use normal review outside the original protected paths. Preserve strict review for the designated paths and their renamed equivalents, writes to stored data, authority changes, migrations and sends. The umbrella risk below describes the entire effort.

## Rename and verification workflow

1. **Compile the approved mappings.** Use tables A–E as input. Give each change one ID and record the original meaning, target, layer, recognized spellings, allowed contexts, ownership and proof. Fail on duplicate targets in one namespace, missing rows, conflicting mappings, accidental chains or a missing definition. Qualify by location and meaning where terms overlap. Keep source, tool and UI targets distinct. Track split and merged concepts explicitly.
2. **Inventory a clean revision.** Record the commit, file set and input hashes. Find path segments, imports, identifiers, string keys, tool registrations, client calls, help text, templates, active prompts, fixture expectations, settings, packaging and generated references. Include case, separators, plurals, compound identifiers and references assembled at runtime. Report unscanned inputs and classify binary or generated assets by their producing source. Do not send whole files to a model for routine substitutions.
3. **Dry run.** Assign each hit exactly one disposition. Rewrite, regenerate, preserve a proven unrelated meaning, preserve an exact legacy boundary, or investigate. Show totals by rule and path, unexpected contexts, collisions and the proposed diff. For example, finish as an assignment tool is distinct from the English verb and the end of a local animation. Never replace it globally. Investigate unknowns before applying that rule.
4. **Apply from the same revision.** Use symbol-aware renames for code, exact context matches for tool strings and structured edits for manifests. Reject changed inputs and existing destinations. Change references simultaneously to prevent cascading substitutions. Use native generators for derived outputs. Keep mechanical patches separate from handwritten changes. Re-running the same operation must produce an empty diff.
5. **Verify independently.** Scan the complete resulting tracked tree and filenames with a separate search independent of the edit list. Check both missing old names and expected new targets at definitions and every applicable caller. Compare old and new tool inventories by role, schemas, permissions, operations and effects. Inspect rendered prompts, discovery, app copy and actual replies. Exercise synthetic upgrades and pending records. Include negative tests that plant an old identifier, path, tool name and prompt reference, a missing target, and a legitimate unrelated word.
6. **Fix and repeat.** Fail on any unknown hit, duplicate, broken reference, stale exception, missing target or changed effect. Fix the mapping or source of generation, repeat the affected checks, then repeat the full vocabulary scan. Before each merge require zero unexplained uses in the completed scope and no regressions elsewhere. Final acceptance requires a fresh scan of the merged main commit across the entire scope.
7. **Publish the evidence in the plan.** Record revision, per-rule before and after counts, exact remaining paths, verification commands, runtime checks and results. Separate current usage, unrelated ordinary meanings, immutable history, guard fixtures and required compatibility. Every compatibility entry needs an exact location, reason, consumer, owning module, removal condition and test. No directory-wide suppression, hidden baseline, obfuscation or acceptance based on lower counts alone. Keep a regression check on future changes. Report incomplete if any active old meaning survives.

### Running the tool inventory

Run `python3 tools/life-naming.py > /tmp/tool-inventory.json` at the repo root. Review the locations by disposition. On a clean checkout run `python3 tools/life-naming.py --patch /tmp/tool-inventory.json > /tmp/tools.diff` and `git apply --check /tmp/tools.diff`. Only apply at the coordinated switch. Resolve every manual item and rerun `python3 tools/life-naming.py --verify` and the independent gate suite. The patch covers exact tool strings. Review identifiers, generated artifacts, prompt versions and ordinary verbs separately.

The b09a98ce5 dry run plus the scanner and its tests found 1,456 candidate replacements, 287 uses needing interpretation, 11 unrelated uses, 7 persistent identity inputs, 78 evidence or vendor references, 428 historical mentions, 52 generated mentions, 99 prompt or case mentions and 23 scanner fixture references. These are observations, never permitted amounts. The pre-switch verifier must fail on all 35 missing new registrations.

The 72 Life operations below are supplemented by two unchanged runtime tools, `web_fetch` and `web_search`. Four tool spellings also feed durable references in `askLifeRefOf` or `hisAskRefOf`. Preserve identity across retries of a handoff, matter creation, complaint and coding request. Three additional occurrences exercise these key inputs in a regression test. The iPhone's queued answers store payload, tap key, origin, client and time. The selected tool name is supplied on dispatch. No live data was read or migrated for this inventory.

## A. Every tool

The first group is explicitly approved. The second applies the original plan. The third contains additional recommendations. The fourth retains the current tool names. Each file link points to the declaration on the audited revision. Review callers on the current branch before changes.

### Approved tool changes (15)

| Current                    | Target                                | Effect or boundary                                                                           | Definition                                                                                                                                                                |
| -------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ask_main_session`         | `ask_life`                            | Distinguish the owner's conversation from agent dispatch.                                    | [agent-tools.ts L166](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/agent-tools.ts#L166)             |
| `finish`                   | `finish_assignment`                   | Ends work permanently and withdraws its open request.                                        | [work-tools.ts L92](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/work-tools.ts#L92)                       |
| `open_matter`              | `create_matter`                       | Creates durable work without starting an agent.                                              | [work-tools.ts L145](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/work-tools.ts#L145)                     |
| `read_chat_page`           | `read_messaging_chat_page`            | Optional watch renews the open-chat lease.                                                   | [messaging-tools.ts L221](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/messaging-tools.ts#L221)     |
| `read_chats`               | `read_chat_history`                   | Historical messages including deletions. Keep distinct from the Messaging screen.            | [memory-read-tools.ts L182](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/memory-read-tools.ts#L182) |
| `read_handed_conversation` | `read_assignment_origin_conversation` | Bounded conversation around the originating entry.                                           | [work-tools.ts L157](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/work-tools.ts#L157)                     |
| `read_inbox`               | `read_pending_owner_requests`         | The requests awaiting the owner, with existing ordering, pagination and badge counts.        | [decision-tools.ts L90](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/decision-tools.ts#L90)         |
| `read_packet`              | `read_agent_turn_context`             | Includes matter, instructions, notes, wait, events and open requests.                        | [work-tools.ts L166](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/work-tools.ts#L166)                     |
| `read_thread`              | `read_life_conversation`              | The owner’s conversation with Life, including requests and answers.                          | [decision-tools.ts L132](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/decision-tools.ts#L132)       |
| `read_told_ask`            | `read_forwarded_owner_ask`            | Original words, time and screen references.                                                  | [work-tools.ts L191](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/work-tools.ts#L191)                     |
| `record_instruction`       | `apply_owner_instruction`             | Records and applies a scoped instruction. Can close matters or trigger a retrospective read. | [instruction-tools.ts L53](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/instruction-tools.ts#L53)   |
| `set_wait`                 | `set_assignment_wake_conditions`      | A time or matching event can resume work.                                                    | [work-tools.ts L65](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/work-tools.ts#L65)                       |
| `tell_agent`               | `forward_owner_ask_to_agent`          | Verbatim words, including a question. Preserve routing and deduplication.                    | [main-session-tools.ts L39](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/main-session-tools.ts#L39)       |
| `tell_life`                | `save_owner_words_to_memory`          | Saves verbatim for later processing, without starting work.                                  | [instruction-tools.ts L85](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/instruction-tools.ts#L85)   |
| `write_notes`              | `replace_matter_work_notes`           | Replaces the notes, including what the agent will see on its next run.                       | [work-tools.ts L104](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/work-tools.ts#L104)                     |

### Original request vocabulary (5)

| Current            | Target                       | Effect or boundary                                                                                                      | Definition                                                                                                                                                          |
| ------------------ | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `answer_decision`  | `answer_request_for_owner`   | Preserve edits, revisions, ratings, undo and replay protection. An answer alone does not prove execution.               | [decision-tools.ts L175](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/decision-tools.ts#L175) |
| `answer_question`  | `answer_assignment_question` | Reply within that assignment.                                                                                           | [work-tools.ts L130](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/work-tools.ts#L130)               |
| `read_decision`    | `read_contested_request`     | Only the competing draft or held request.                                                                               | [work-tools.ts L175](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/work-tools.ts#L175)               |
| `read_question`    | `read_assignment_question`   | A question from the main session to an agent.                                                                           | [work-tools.ts L119](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/work-tools.ts#L119)               |
| `request_decision` | `submit_request_for_owner`   | Also handles previews, typed drafts, keeping and withdrawing. Preserve every operation and caller restriction. See D06. | [decision-tools.ts L55](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/decision-tools.ts#L55)   |

### Additional proposed tool changes (15)

| Current                 | Target                                  | Effect or boundary                                                                                   | Definition                                                                                                                                                                |
| ----------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `change_appointment`    | `remove_or_restore_life_appointment`    | Limited to Life-created calendar entries.                                                            | [appointment-tools.ts L31](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/appointment-tools.ts#L31)   |
| `change_chat_marks`     | `change_local_chat_state`               | Local pins, mute, archive, unread and hidden messages. Include hidden state in description. See D08. | [messaging-tools.ts L132](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/messaging-tools.ts#L132)     |
| `code_in_t3`            | `send_coding_brief_to_t3`               | Starts or continues the assignment's coding thread.                                                  | [outside-work-tools.ts L28](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/outside-work-tools.ts#L28)       |
| `complain`              | `report_life_problem`                   | Routes the owner's report for investigation.                                                         | [main-session-tools.ts L68](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/main-session-tools.ts#L68)       |
| `follow_life_work`      | `notify_when_life_change_is_live`       | Registers the requested follow-up.                                                                   | [main-session-tools.ts L117](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/main-session-tools.ts#L117)     |
| `hand_life_work`        | `delegate_life_change_to_t3`            | Starts Life development work on the owner's words.                                                   | [main-session-tools.ts L91](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/main-session-tools.ts#L91)       |
| `open_mac_step`         | `open_mac_setup_step`                   | Opens setup or a permission pane. Does not grant permission.                                         | [setting-tools.ts L134](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/setting-tools.ts#L134)         |
| `read_appointments`     | `read_life_calendar_appointment`        | One Life-created appointment by id or push.                                                          | [appointment-tools.ts L52](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/appointment-tools.ts#L52)   |
| `read_area_page`        | `read_area_page_by_area_or_project`     | A project lookup returns its project line and area. Keep area in the description.                    | [memory-read-tools.ts L166](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/memory-read-tools.ts#L166) |
| `read_new_events`       | `read_events_since_cursor`              | Cursor-based event stream, separate from calendar appointments.                                      | [event-tools.ts L38](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/event-tools.ts#L38)               |
| `read_person_pictures`  | `read_people_and_organization_pictures` | Covers both kinds of party.                                                                          | [memory-read-tools.ts L220](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/memory-read-tools.ts#L220) |
| `read_resource_samples` | `read_system_resource_samples`          | Distinguish from speaker samples.                                                                    | [life-status-tools.ts L105](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/life-status-tools.ts#L105) |
| `read_spending`         | `read_model_spending`                   | Distinct from personal payments.                                                                     | [money-tools.ts L32](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/money-tools.ts#L32)               |
| `read_voice_note_words` | `read_voice_note_transcript`            | Audio attached to a chat message.                                                                    | [messaging-tools.ts L342](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/messaging-tools.ts#L342)     |
| `translate_text`        | `adapt_message_to_chat_language`        | Uses the conversation and writing style, beyond a literal translation.                               | [messaging-tools.ts L329](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/messaging-tools.ts#L329)     |

### Keep these names (37)

| Tool                            | Scope clarification                                                                              | Definition                                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `act_in_chat`                   | Describe each effect separately. A local read position and a receipt sent to the network differ. | [messaging-tools.ts L466](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/messaging-tools.ts#L466)               |
| `change_design`                 | Keep existing behavior.                                                                          | [design-tools.ts L28](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/design-tools.ts#L28)                       |
| `change_directory_entry`        | Keep existing behavior.                                                                          | [directory-tools.ts L13](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/directory-tools.ts#L13)                 |
| `change_registered_agent`       | Distinguish moving a matter from switching an agent runtime in parameters and examples.          | [agent-tools.ts L106](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/agent-tools.ts#L106)                       |
| `change_setting`                | Keep existing behavior.                                                                          | [setting-tools.ts L79](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/setting-tools.ts#L79)                     |
| `change_todo_item`              | Keep existing behavior.                                                                          | [todo-list-tools.ts L43](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/todo-list-tools.ts#L43)                 |
| `correct_memory`                | Keep existing behavior.                                                                          | [memory-correction-tools.ts L50](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/memory-correction-tools.ts#L50) |
| `delete_from_memory`            | Keep existing behavior.                                                                          | [memory-correction-tools.ts L99](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/memory-correction-tools.ts#L99) |
| `fetch`                         | Standard reference retrieval. State what may be fetched.                                         | [memory-read-tools.ts L113](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/memory-read-tools.ts#L113)           |
| `find_apify_actors`             | Keep existing behavior.                                                                          | [outside-work-tools.ts L58](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/outside-work-tools.ts#L58)                 |
| `read_action_log`               | Keep existing behavior.                                                                          | [life-status-tools.ts L73](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/life-status-tools.ts#L73)             |
| `read_apify_run`                | Keep existing behavior.                                                                          | [outside-work-tools.ts L67](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/outside-work-tools.ts#L67)                 |
| `read_assignment`               | Reads the assignment record before asking its agent.                                             | [main-session-tools.ts L132](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/main-session-tools.ts#L132)               |
| `read_chat_list`                | Keep existing behavior.                                                                          | [messaging-tools.ts L198](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/messaging-tools.ts#L198)               |
| `read_complaint`                | Keep existing behavior.                                                                          | [work-tools.ts L183](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/work-tools.ts#L183)                               |
| `read_day`                      | Keep existing behavior.                                                                          | [memory-read-tools.ts L132](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/memory-read-tools.ts#L132)           |
| `read_design_catalog`           | Keep existing behavior.                                                                          | [design-tools.ts L52](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/design-tools.ts#L52)                       |
| `read_instructions`             | Keep existing behavior.                                                                          | [instruction-tools.ts L31](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/instruction-tools.ts#L31)             |
| `read_integrations`             | Keep existing behavior.                                                                          | [life-status-tools.ts L89](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/life-status-tools.ts#L89)             |
| `read_life_status`              | Keep existing behavior.                                                                          | [life-status-tools.ts L30](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/life-status-tools.ts#L30)             |
| `read_matter`                   | Keep existing behavior.                                                                          | [matter-tools.ts L74](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/matter-tools.ts#L74)                       |
| `read_matters`                  | Keep existing behavior.                                                                          | [matter-tools.ts L47](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/matter-tools.ts#L47)                       |
| `read_memory_changes`           | Keep existing behavior.                                                                          | [life-status-tools.ts L62](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/life-status-tools.ts#L62)             |
| `read_message_versions`         | Keep existing behavior.                                                                          | [messaging-tools.ts L250](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/messaging-tools.ts#L250)               |
| `read_observation`              | Keep existing behavior.                                                                          | [memory-read-tools.ts L205](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/memory-read-tools.ts#L205)           |
| `read_open_todo_items`          | Keep existing behavior.                                                                          | [todo-list-tools.ts L86](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/todo-list-tools.ts#L86)                 |
| `read_payments`                 | Keep existing behavior.                                                                          | [money-tools.ts L23](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/money-tools.ts#L23)                         |
| `read_people_and_organizations` | Keep existing behavior.                                                                          | [memory-read-tools.ts L150](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/memory-read-tools.ts#L150)           |
| `read_places_visited`           | Keep existing behavior.                                                                          | [memory-read-tools.ts L197](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/memory-read-tools.ts#L197)           |
| `read_processing_runs`          | Keep existing behavior.                                                                          | [life-status-tools.ts L38](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/life-status-tools.ts#L38)             |
| `read_quick_suggestions`        | Keep existing behavior.                                                                          | [messaging-tools.ts L280](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/messaging-tools.ts#L280)               |
| `read_registered_agents`        | Keep existing behavior.                                                                          | [agent-tools.ts L147](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/agent-tools.ts#L147)                       |
| `read_settings`                 | Keep existing behavior.                                                                          | [setting-tools.ts L20](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/setting-tools.ts#L20)                     |
| `read_t3_thread`                | Keep existing behavior.                                                                          | [outside-work-tools.ts L49](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/desk/door/outside-work-tools.ts#L49)                 |
| `revoke_paired_app`             | Keep existing behavior.                                                                          | [pairing-tools.ts L37](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/pairing-tools.ts#L37)                     |
| `search`                        | Standard connector search. Name searchable sources in help.                                      | [memory-read-tools.ts L105](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/memory-read-tools.ts#L105)           |
| `search_chat_messages`          | Keep existing behavior.                                                                          | [messaging-tools.ts L398](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/apps/server/src/host/http/tools/messaging-tools.ts#L398)               |

## B. Evidence, readiness and cost

| Today                  | Target                                                            | What the reader can conclude                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `isOnline`             | `isModelProviderReachable`                                        | The host responded within the timeout. Any HTTP status qualifies. Credentials and model execution remain unverified.                                              |
| `isIntegrationWorking` | `isWorkingOrConnecting`                                           | Existing acceptance predicate. Preserve its callers’ behavior.                                                                                                    |
| Network `ok`           | Display Connecting or Ready from the underlying integration state | Preserve legacy decoding. An older response containing only ok cannot prove readiness. Use a neutral fallback. Keep read-only availability separate from sending. |
| `reported`             | `hasCompleteCostData`                                             | False means cost data is incomplete. Show known amounts as a lower bound where applicable.                                                                        |
| `equivalent`           | `estimatedListPriceCost`                                          | Subscription usage at list price, for comparison only.                                                                                                            |
| `billed`               | `meteredUsageCost`                                                | Actual metered usage cost. Never add the comparison estimate. Keep personal payments separate.                                                                    |

Evidence in [the host probe](../apps/server/src/models/llm.ts#L152), [integration predicate](../apps/server/src/host/integrations/integration-health.ts#L67), [network mapping](../apps/server/src/host/messaging/network-reach.ts#L29) and [cost contract](../apps/server/src/host/http/tools/money-tools.ts#L34).

## C. Domain names and code ownership

| Today                                                      | Target                                                                                                         | Boundary                                                                                                                                                |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Decision, check, ask or card as a common parent            | `RequestForOwner`                                                                                              | Unified read model for things awaiting a response. Keep each variant’s specific reason.                                                                 |
| Stored agent question                                      | `SubmittedRequestForOwner`, `SubmittedRequestEvent`                                                            | Only submitted requests have this event history. Preserve computed requests.                                                                            |
| Owner’s words to Life                                      | `OwnerAsk`, `SpokenAsk`, `ForwardedOwnerAsk`                                                                   | Preserve the original words and distinguish how they arrived.                                                                                           |
| Inference checks                                           | `PersonConfirmation`, `VoiceConfirmation`, `EndingConfirmation`                                                | Use “Who’s speaking?” or similar contextual language on screen.                                                                                         |
| New matter check, your move card, access card              | `NewMatterSuggestion`, `OwnerStepRequest`, `RepairRequest`                                                     | Distinguish suggestion, obligation and repair.                                                                                                          |
| Need, spending stop link                                   | `RequestNeed`, `SpendingStopRequestLink`                                                                       | Separate supporting information from request state.                                                                                                     |
| Held draft request                                         | Held state on the existing request                                                                             | Preserve one open draft per chat.                                                                                                                       |
| Answer and result                                          | `OwnerAnswer` and action-specific outcomes                                                                     | Preserve exact answer keys and uncertainty. A partial send covers only confirmed messages.                                                              |
| Card, ThreadCards, decision in thread                      | `RequestCard`, `ThreadRequests`, `RequestThreadItem`, `ThreadRequestState`                                     | Reserve card for UI. Keep Inbox and ThreadItem when unambiguous.                                                                                        |
| `host/cards`, `memory/decisions`                           | `host/owner-requests`, `memory/owner-requests`                                                                 | Move domain logic by role. Separate genuine decisions, owner asks and message delivery first. Never move live data directories as part of source moves. |
| `desk/`, desk-helper, desk-tick                            | `agent-service/`, `agent-service.ts`, `agent-service-cycle.ts`                                                 | Service implementation, entry point and operating cycle. Account for build, CLI, process and recovery references.                                       |
| `desk-reads/`, `desk/store/`                               | `agent-service-reads/`, `agent-service/store/`                                                                 | The earlier desk-store proposal is stale. Keep read-only code separate from the one writer.                                                             |
| Door, desk-door, door file                                 | `registered-agent-tools/`, `agent-tool-server.ts`, `SessionToolCredentials`                                    | Keep local authorization and credential locations intact. Distinguish app navigation and import uses of door.                                           |
| hand-out, handOutOf                                        | `automatic-matter-assignment.ts`, `assignNextMatter` for a command, `nextMatterAssignmentOf` for a pure choice | Preserve side-effect boundaries.                                                                                                                        |
| DESK_AGENT, desk setting                                   | `AGENT_SERVICE_ID`, `agentService`                                                                             | Distinguish the service from a registered agent. Keep existing serialized values at the boundary.                                                       |
| Agent move                                                 | `reassignMatter` or `switchAgentRuntime`                                                                       | One changes a matter’s worker, the other keeps the agent and changes its runtime.                                                                       |
| isOpen on phone, isOpenMatter and isActiveMatter on server | `canChangeResponsibility`, `isOpenMatter`, `isEligibleForMatterReview`                                         | The latter includes closing. Check every caller before assigning a narrower predicate name.                                                             |
| isRunning for matters                                      | `isOpenAndNotDormant`                                                                                          | Preserve the list rule. This is independent of whether an agent is executing.                                                                           |
| ReadReply                                                  | `ModelAnalysisResult` in memory, `VersionedReadResponse` in the app                                            | Separate model output and cached API response.                                                                                                          |
| words.ts, open-items.ts, read-open-items.ts                | Reference lookup, chat history, replies owed, open-item ranking and assembly                                   | Name files by exported job when touching these readers. Retain a single implementation per job.                                                         |
| opening-part, screen-blocks, past-events drafts            | Inbox section, screen time calendar blocks, Past calendar event drafts                                         | Keep calendar drafting distinct from messaging.                                                                                                         |

For agent service tests, keep ownership with the component under test. Cover assignment selection, agent recovery, runtime switching, role authorization and read-only projections separately. Move a misplaced test with its implementation only after tracing imports. Verify layer rules, strict path lists, packaging, test discovery and gate coverage under both old and new paths before retiring old entries.

## D. Words people see

| Current                  | Proposed wording                            | Condition                                                                                            |
| ------------------------ | ------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Your move                | Action needed from you                      | Owner step heading. Preserve the underlying distinction from a standalone obligation.                |
| Hand back                | Let Life handle it                          | Owner returns responsibility. Keep “I’m handling it” for the other direction.                        |
| Mark as done             | Mark step done                              | Individual step. Keep Mark matter done and Drop matter for the whole matter.                         |
| Running                  | Active matters                              | Explain that quiet matters are omitted. Show agent activity separately.                              |
| Closing                  | Looks done                                  | Keep the current iPhone phrase and preserve verification.                                            |
| Delete for me / Unhide   | Hide in Life / Show in Life again           | Local only. Match icon, accessibility label, confirmation and unavailable-state help.                |
| Delete for both / Unsend | Unsend for everyone                         | Only where the network supports that audience. Keep actual outcome and deadlines explicit.           |
| Marks wait…              | Chat changes will sync when connected       | Only for changes actually queued. Describe failures separately.                                      |
| Mark as read             | Mark as read                                | Explain enabled receipts on affected networks. Local position alone never proves a receipt went out. |
| Do nothing               | Stop handling these matters                 | Explain that matching open matters close immediately.                                                |
| Ignore this topic        | Stop tracking this topic                    | Explain existing closures and future suppression before confirmation.                                |
| Keep quiet               | Limit interruptions                         | Changes interruption policy only.                                                                    |
| Handle directly          | Start work on new messages immediately      | Sending still requires approval.                                                                     |
| End this rule?           | End this instruction?                       | Keep the history explanation separate from deletion.                                                 |
| Starting voice…          | Starting speech processing…                 | Mac setup.                                                                                           |
| Import an export…        | Import recordings from an export…           | The importer consumes an export. Calling it a backup would imply unsupported recovery behavior.      |
| Hand-outs                | Automatic matter assignments                | Diagnostics and reports.                                                                             |
| The desk                 | Agents / Run agents / Life runs your agents | Use the noun, control or explanation appropriate to the surface.                                     |

## E. Complete glossary disposition

The first column links to each entry’s original definition. The target describes the concept in context. Use sections A–D for exact tool names, identifiers and screen text. A clearer definition or a qualified use at a boundary can be sufficient. Never mechanically substitute these strings into records. Entries under Keep retain the term while their definitions adopt the new vocabulary.

### People

| Current term                                                                                                                | Recommended wording or scope                                                     |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| [memory language](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L15)  | Memory writing language                                                          |
| [his languages](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L16)    | Languages the owner reads without help                                           |
| [quick suggestion](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L18) | Suggested reply                                                                  |
| [action log](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L21)       | Owner-authorized action history                                                  |
| [agent act](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L22)        | Agent action on the computer                                                     |
| [phone claim](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L25)      | Verified phone authorization                                                     |
| [speaker](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L26)          | Recorded speaker                                                                 |
| [A stranger](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L28)       | I don’t know this person. Distinct from declining to name them.                  |
| [not relevant](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L29)     | Don’t ask me about this voice again. Do not treat a skipped voice as a stranger. |
| [recheck](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L30)          | Speaker identity recheck                                                         |

**Keep**

- owner, languages, suggestion push, action step, agent, pairing, split group, sample.
- speaker profile, Settings profile, likeness, bench answer, sender, detail, reach, read_people_and_organizations.

### The agent's work

| Current term                                                                                                                       | Recommended wording or scope    |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| [agent mark](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L46)              | Agent runtime logo              |
| [push](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L47)                    | Push notification               |
| [push level](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L50)              | Notification interruption level |
| [ask](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L53)                     | Owner ask                       |
| [mark](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L64)                    | Explicit memory input           |
| [spoken ask](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L65)              | Spoken owner ask                |
| [told ask, `ask.told`](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L66)    | Forwarded owner ask             |
| [told-life, `tell_life`](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L67)  | Owner-provided memory           |
| [integration working](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L70)     | Working or connecting           |
| [integration switched on](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L71) | Integration enabled             |

**Keep**

- answer result, push kind, push relay, push id, preference, call ended, recording cut, event channel.
- payment booked, conversation recorded, stay arrived, event quantity, wide net, event, listened source, bridge.
- integration, requirement, app keys, login flow, auto-add permission.

### The desk

| Current term                                                                                                                       | Recommended wording or scope                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [desk](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L81)                    | Agent service                                                                      |
| [agent post](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L85)              | Agent GitHub post                                                                  |
| [matter of his own](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L86)       | Matter involving a known person or organization                                    |
| [hand-out](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L87)                | Automatic matter assignment                                                        |
| [carrying assignment](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L90)     | Assignment retained after a merge                                                  |
| [assignment fold](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L91)         | Historical assignment consolidation. Retired.                                      |
| [holder](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L93)                  | Assigned agent. Qualify the resource held.                                         |
| [agent move](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L94)              | Matter reassignment or runtime switch                                              |
| [assignment subject](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L100)     | Keep assignment subject. Distinguish it from the assignment ID.                    |
| [anchor](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L101)                 | Assignment intention ID                                                            |
| [agent change](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L102)           | Registered agent management command                                                |
| [desk's Claude login](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L108)    | Agent service Claude account                                                       |
| [trigger](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L114)                | File change trigger                                                                |
| [held poll](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L115)              | Long poll for events                                                               |
| [copy ask](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L120)               | Source copy request marker                                                         |
| [read through](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L127)           | Network read and delivery status                                                   |
| [told life (capability)](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L132) | Owner-provided memory capability                                                   |
| [chat mark](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L138)              | Life-only chat state                                                               |
| [chat mark tap](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L139)          | Chat preference action                                                             |
| [chat signals](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L141)           | Read receipts and typing indicators                                                |
| [chat act](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L143)               | Chat action. Distinguish local updates from actions on the network.                |
| [watch lease](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L146)            | Open chat subscription                                                             |
| [read in Life through](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L147)   | Last message read in Life                                                          |
| [network reach](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L148)          | Messaging network availability. Report connecting, reading and sending separately. |
| [chat changes stamp](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L158)     | Chat change notification file                                                      |
| [agent wait](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L165)             | Assignment wake conditions                                                         |
| [matter record](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L168)          | Matter context on resume                                                           |
| [packet](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L171)                 | Agent turn context                                                                 |
| [agent's window](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L172)         | Agent context window                                                               |
| [agent's rules](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L173)          | Agent operating instructions                                                       |
| [turn-input ledger](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L179)      | Agent turn input log                                                               |
| [thread entry](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L183)           | Life conversation entry                                                            |
| [handed work](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L184)            | Delegated work                                                                     |
| [thread turn](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L186)            | Life conversation turn                                                             |
| [thread timeline](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L187)        | Life conversation timeline                                                         |
| [thread asks](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L188)            | Requests in the Life conversation                                                  |
| [matter wait](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L197)            | Expected evidence for a matter                                                     |
| [owner hold](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L202)             | Owner takes responsibility                                                         |
| [hand back](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L203)              | Let Life handle it                                                                 |
| [T3 seat](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L205)                | T3 coding access                                                                   |
| [Life work](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L206)              | Life development task                                                              |
| [hand edit](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L208)              | Owner draft edit                                                                   |
| [matter hold lease](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L209)      | Draft editing hold                                                                 |
| [delivery](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L212)               | Request delivery status                                                            |
| [instant tier](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L213)           | Low-latency model tier                                                             |
| [gate](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L214)                   | Request delivery assessment                                                        |
| [owner state](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L215)            | Current interruption context                                                       |
| [bad moment](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L216)             | Poor time to interrupt                                                             |
| [spending stop](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L218)          | Assignment paused at spending threshold                                            |
| [spending stop card](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L219)     | Spending limit request                                                             |
| [invalid-call stop](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L220)      | Agent turn stopped after repeated invalid tool calls                               |
| [quiet line](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L223)             | Agent progress update                                                              |
| [held Send](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L228)              | Send queued behind the previous message                                            |
| [people walk](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L229)            | Sequential identity confirmations                                                  |
| [ask file](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L230)               | Owner ask attachment                                                               |
| [door](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L233)                   | Registered agent tools                                                             |
| [door file](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L236)              | Session tool credentials                                                           |

**Keep**

- send guard, subagent, web search, registered agent, agent health, assignment, move phase, move delta.
- session open elsewhere, continue on his Mac, own assignment, report line, runtime, start stage, session row, login environment.
- session, kept session, supervised processes, payments freshness, supervisor, messages arrived, message translation, chat reaction.
- message details, chats changed, messaging reads, chat key, chat message, chat file, chat file token, registry.
- junk mail, stints (capability), google account (capability), id parts (capability), calls with, chat ref, chat page target, chat info sheet.
- chat row acts, read on open, iMessage automation, note-to-self chat, people stamp, change stores, chat list, chat row.
- merged chat, chat page, chat picture, handle picture, chat changes, chat-sync, `chat.changed`, portal joins.
- double puppeting, chat search index, tray, wake list, agent wake, agent turn, spend-only turn, role.
- caretaker, main session, main turn limit, steer, component gallery, answer block, which person, thread item.
- phone change, phone setting, design catalog, picked scenes, design basic, opening screen, scroll request, Later.
- default row, setting editor, setting definition, owner change, coding worktree, matter conversation, revision, Undo.
- monthly amount, silent-model timeout, provider pause, Ask Life, composer, composer owner, composer store, complaint receipt.
- Life plugin, outside result, shared write, data tag.

### The ledger and the to-do list

**Keep**

- ledger, complaint, complaint intake, complaint record, being fixed, ledger entry, to-do list, to-do item.
- change-todo-item.

### Sources

| Current term                                                                                                                 | Recommended wording or scope                                          |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| [export door](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L264)      | Source export importer                                                |
| [stint](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L267)            | App or website usage session                                          |
| [physical](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L271)         | Body measurement source                                               |
| [Voice](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L280)            | Recordings in source-specific copy. Voice remains the subsystem name. |
| [quiet range](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L282)      | Excluded audio interval                                               |
| [quiet dictation](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L284)  | Mac dictation excluded from recording analysis                        |
| [turn ref](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L286)         | Recorded speech reference                                             |
| [field dictation](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L287)  | Phone text field dictation                                            |
| [voice-note words](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L292) | Voice message transcript with timestamps                              |
| [voice naming](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L297)     | Proposed speaker identities                                           |
| [naming card](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L298)      | Speaker identification request                                        |
| [voice guess](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L299)      | Suggested speaker identity                                            |
| [voice group](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L300)      | Speaker cluster across recordings                                     |
| [turn](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L308)             | Speaker turn                                                          |
| [phone source](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L313)     | Phone and FaceTime call history                                       |
| [heard as](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L316)         | Speech source classification                                          |
| [pay-with app](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L319)     | Payment app                                                           |
| [paid](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L320)             | Net amount paid after refunds                                         |
| [shape report](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L324)     | Export format diagnostic                                              |

**Keep**

- coverage, recorded days, voice server, connect Google, Google consent revision, source, import, kind.
- activity, device-day, apple-health, measurement, measurement-day, photos, ocr, photo-day.
- pictured, scene, description, describer, audio store, watermark, server turn key, transcriber.
- vocabulary, voice note, read-along, conversation, spoken conversation, conversation summary, day record, expected company.
- naming brief, possible speaker, the unnamed turn's key, conversation part, log line, resource sample, conversation-day, conversation label.
- chapter, transaction, phone call, holding, payment, payment slip, cutover, export row.
- backfill, export copy, paused import, archive, issue (GitHub).

### The memory

| Current term                                                                                                                          | Recommended wording or scope                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [unit](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L334)                      | Source unit                                                                                  |
| [arrival gate](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L338)              | Incoming source selection. Deterministic, separate from the model assessment.                |
| [arrival attention](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L339)         | Matter review on new evidence                                                                |
| [read subject](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L344)              | Memory subject                                                                               |
| [read part](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L345)                 | Paged memory section                                                                         |
| [read part ref](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L346)             | Memory section reference                                                                     |
| [what](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L348)                      | Episode account                                                                              |
| [within](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L349)                    | Parent episode                                                                               |
| [ask line](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L368)                  | Owner step request title                                                                     |
| [party](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L371)                     | Person or organization. Keep Party in a narrowly scoped type.                                |
| [reader](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L377)                    | Memory access recipient. This is about visibility, not analysis.                             |
| [memory line](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L380)               | Displayed memory excerpt                                                                     |
| [person fold](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L381)               | Person identity resolution                                                                   |
| [matter fold](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L382)               | Historical matter consolidation. Retired, keep old records readable.                         |
| [decision](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L383)                  | Request for owner when a response is needed. Keep decision for actual choices.               |
| [card](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L384)                      | Visual request card in the UI, request for owner in domain language.                         |
| [decision home](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L385)             | Assignment responsible for the request                                                       |
| [contested decision](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L386)        | Contested request                                                                            |
| [decision context](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L387)          | Request context                                                                              |
| [decision preview](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L389)          | Request preview                                                                              |
| [decision self-check](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L390)       | Request self-review                                                                          |
| [card notification](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L391)         | Request notification                                                                         |
| [answer key](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L393)                | Answer replay protection key                                                                 |
| [agent question](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L395)            | Submitted request for owner when addressed to the owner. Assignment question between agents. |
| [not built (asks contract)](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L397) | Unsupported request features                                                                 |
| [mode](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L399)                      | Matter handling mode                                                                         |
| [Life's voice](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L400)              | Life’s writing style                                                                         |
| [main question](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L401)             | Assignment question                                                                          |
| [cut turn](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L402)                  | Agent turn interrupted by restart                                                            |
| [gathered](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L404)                  | Plan evidence summary                                                                        |
| [remainder card](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L409)            | Request for the unsent part of a draft                                                       |
| [typed card](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L410)                | Owner-composed outgoing message. Preserve the existing protected send path.                  |
| [recent](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L416)                    | Recent messages included with a draft                                                        |
| [chat head](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L417)                 | Draft destination name and network                                                           |
| [chat strip](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L418)                | Draft conversation preview                                                                   |
| [what a chat takes](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L421)         | Supported chat features                                                                      |
| [access card](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L423)               | Repair request                                                                               |
| [need](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L429)                      | Request need where attached to a request                                                     |
| [done seen](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L430)                 | Completion verification result                                                               |
| [runs option](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L431)               | Option authorizing a paid Apify run                                                          |
| [adds option](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L432)               | Option authorizing a calendar event                                                          |
| [looks option](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L433)              | Option requesting a check for completion                                                     |
| [ask page](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L434)                  | Request authoring guidance                                                                   |
| [ends option](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L436)               | Option ending a step or matter. Name the exact scope.                                        |
| [opening part](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L443)              | Inbox section                                                                                |
| [decision answer](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L444)           | Owner answer. Record execution separately.                                                   |
| [decision kind](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L447)             | Request kind                                                                                 |
| [your move card](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L448)            | Owner step request. Display “Action needed from you”.                                        |
| [new matter check](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L449)          | New matter suggestion                                                                        |
| [person check](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L451)              | Person confirmation                                                                          |
| [name check's sentence](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L453)     | Identity confirmation evidence sentence                                                      |
| [voice check](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L454)               | Voice confirmation                                                                           |
| [settled](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L458)                   | Identity suggestion exempt from confirmation. Owner confirmation is a separate fact.         |
| [inferred](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L459)                  | Inferred identity                                                                            |
| [owner step](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L463)                | Standalone owner step outside a matter. Include qualifying waits.                            |
| [matter work](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L477)               | Matter assignment and worker lease                                                           |
| [open_matter](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L478)               | create_matter                                                                                |
| [hidden closure](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L479)            | Closure metadata retained after deletion hides a matter                                      |
| [ending unconfirmed](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L480)        | Pending completion verification. Stale name, check stored compatibility.                     |
| [catch re-check](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L482)            | Retrospective review after a tracking instruction                                            |
| [look before asking](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L484)        | Review before requesting owner action                                                        |
| [matter thread](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L491)             | Matter history                                                                               |
| [matter direction](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L492)          | Matter goal and next step                                                                    |
| [desk health](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L497)               | Agent service health                                                                         |
| [newest open step](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L500)          | Most recent unresolved step. Keep separate from the recommended next step.                   |
| [matter status](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L501)             | Matter progress status                                                                       |
| [matter phase](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L502)              | Retire the stale definition. Describe lifecycle and progress separately.                     |
| [matter state](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L503)              | Matter list filter (running, open, closed)                                                   |
| [ending](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L505)                    | Step completion or dismissal evidence                                                        |
| [desk brief](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L508)                | Standing agent instructions                                                                  |
| [frozen section](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L511)            | Preserved page section                                                                       |
| [picture pick](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L520)              | Profile picture source                                                                       |
| [gist](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L525)                      | Persona summary                                                                              |
| [backing](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L526)                   | Strength and recency of supporting evidence                                                  |

**Keep**

- standing reading, continued reading, arrival, verdict, episode, day part, history month part, next reads.
- stay, truth set, unkept, kept both, judge case, observation, type, modality.
- importance, page, situation, matter situation, project work folder, project situation, area, project, matter reopened.
- answer icon, icon, truth, organization, directory party, someone he knows, the setup interview, correction.
- deletion, importance label, fact check, `life:` link, draft-ready notification, send tap, batch send, instruction.
- plan step, option role, send path, onMessage, draft bubbles, send cursor, one send per chat, forward.
- replacesMessage, draft file, open in app link, chat open link, quoted, Mac step, Setup catalog, paired app.
- access statuses, permissions helper, tool page, draft send, draft to copy, draft contest, `draft.contested`, `replaces`.
- inbox, dismissed question, Waiting on you, rides on, network identity, guess, contact key, contact person.
- link (legacy), later records, matter, matter event, matter log, matter writer, unit quotes index, memory index.
- changed periods, answered correction page, status folds, derived stores, writer module, model stage, export wall clock, matter index.
- matter feedback, matter version, stale write, matter key, primary source, relevant matters, full matter, matter step.
- matter goal, next step, same person, at organization, agent coverage, needs you, owed to, waiting on, with, add-on.
- prompt part, prompt catalog, call part, frozen-only observation, what Life may keep, aboutMe, relationships, personas.
- histories, history, person picture, persona, communication style, chat style, style want, earlier.
- name as written, observation status, succeeds, closeness, directory, involved.

### Running

| Current term                                                                                                                    | Recommended wording or scope          |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| [call reads](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L551)          | Source units shown to the model       |
| [spend](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L552)               | Metered usage event                   |
| [spending day](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L554)        | Daily model usage and cost            |
| [billed](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L555)              | Metered usage cost                    |
| [equivalent](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L556)          | Estimated list-price cost             |
| [reported](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L557)            | Complete cost data available          |
| [watcher](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L560)             | Background ingestion and sync service |
| [watcher health](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L561)      | Background sync health                |
| [tick](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L562)                | Background processing cycle           |
| [desk tick](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L563)           | Agent service cycle                   |
| [online](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L564)              | Model provider reachable              |
| [backup key](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L574)          | Backup repository password            |
| [relay](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L578)               | Mac connection relay                  |
| [web address](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L579)         | Public connector address              |
| [exchange move](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L590)       | Interpersonal action                  |
| [read (of exchanges)](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L591) | Exchange analysis pass                |
| [read reply](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L592)          | Model analysis result                 |
| [decision log](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L603)        | Replay case decision history          |

**Keep**

- projection engine, refusal, appointment, voice, speaker recognition, Past calendar, processing run, processing step.
- background operation, release step, step run, logged run, model spending, source use, gateway, status.
- status snapshot, status reads, setup page, phone access, setup window, AI pick, sign-in command, menu bar.
- sign-in keys, connector, Mac link, web relay, mention, mention placement, relation word, talked about.
- exchange counts, exchange, exchange batch, finished exchange, two-way chat, prompt digest, exchange reads, question case.
- question-case snapshot, measured copy, replayed copy, replay intent, replay case, replay proxy, outside agent, passage.
- router, route, embedder, Scribe slot, record.

### The phone

| Current term                                                                                                               | Recommended wording or scope       |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| [read state](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L618)     | App data loading state             |
| [read flights](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L619)   | In-flight app reads                |
| [answered cards](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L623) | Answered requests                  |
| [read version](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L624)   | Response version                   |
| [pushed card](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L625)    | Request opened from a notification |
| [held ask](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L652)       | Held request                       |
| [fix ask](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L654)        | Repair request                     |

**Keep**

- component link, deep link, screen link, latest read, out of reach, Mac reach, pairing fence, paired life.
- pairing target, pairing stamp, phone copy, answer route, action runs, action state, page chain, page stack.
- Messaging, app tab, compact tabs, messaging rows, launch tab, page temp files, design data, frame map.
- frame spec, shown kind, sync status, design component, not designed yet, proposal, designs app, under way.
- notice, reaction, reply reacted, rated, field bar, reaction bar, message focus, message act.
- edits.

### Folders

**Keep**

- owner data dir, Life state dir, machine dir, Life code dir, time zone, settled day, travel day, derived era.
- boundary zone, observation restoration, people file, closeness line, projected agent status.

### Kit and phone client boundaries

| Current term                                                                                                              | Recommended wording or scope     |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| [card marker](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L690)   | Request card indicator. UI only  |
| [opened card](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L691)   | Opened request                   |
| [read store](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L693)    | App data cache and loading state |
| [read reply](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L694)    | Versioned API response           |
| [delivery mode](https://github.com/eric-edouard/life/blob/5c23216c3f744597557e23f3d6200cd4ee86bb54/docs/glossary.md#L696) | Answer delivery policy           |

**Keep**

- network name, storage incident, capture condition, background budget.

## Clean break amendment · 2026-12-13

- D22 · Owner. Supersede D12 model selection and any earlier compatibility exceptions for active names. Use Gemini for the plan audit and parallel builders, Astra for independent PR reviews. Group changes as tightly as validation permits. Retire old models without fallback. A full migration is acceptable. No live conversion from this checkout.
- D23 · Evidence. At 23b338bdf, a word search finds 225 server files including 126 tests. Runtime fallback line 38 and test-agent-service line 513 still describe a renamed parameter. Prior checks missed code-formatted prose. Inspect tracked filenames, compound identifiers, quoted and unquoted text, generated help, hidden rules and fixtures without relying on a list of words following the retired term. Include the other legacy contracts below and every previous table, even when a spelling is valid in a different context.
- D24 · One current vocabulary. Use agentService for settings, code and JSON properties, agent-service for the helper command, log category, state folder and agent-service.sqlite, agent_service for the reserved actor and MCP namespace, agent_service_off for errors, LIFE_AGENT_SERVICE_* for environment. Match exact MCP names across launch, SDK allowlists, hooks, runtime events, send guard and plugin. Reject retired, foreign, nested and lookalike names. Prove CLI write denials survive the environment change. Keep IDs of actual user agents stable. Refuse reserved-name collisions. No new dispatch, sends, approval, spend or re-pairing.
- D25 · Reconcile all earlier retained contracts before building. Trace request/answer and contested keys, agent identifiers, readiness, spend completeness and cost fields, prompt stage names, paths, package launchers, caches, setting selectors, queued work, session resumption and backup restore. Record source, target, consumer, preservation and proof per semantic field. Do not rename unrelated English, provider-owned formats or opaque historical IDs. Eliminate obsolete active names, including old readers, aliases and tests teaching them. Only migration input, exact refusal tests and immutable evidence may name retired semantics. No wildcard exclusions or allowed counts.
- D26 · One migration. Coordinate with the [legacy effort](2026-12-13-legacy-retirement.md) and its single [conversion plan](../docs/plans/2026-12-10-final-archive-migration/plan.md). Supply naming rows to its 2026-12-13-migration-manifest.md and a data-change note. That effort owns startup, restore, locks, snapshot, digest, activation and rollback. It owns core/final-migration-contract.ts. Naming supplies async inspectNaming(source), stageNaming(source, staging), verifyNaming(staging) over explicit MigrationRoots returning MigrationReport counts and reason codes. No ambient roots, raw values, archive writes or writes to source. Lower layers never import host. Only versioned store steps may change store contents. Phone and Voice stores use their own migrators.
- D27 · Conversion order. Under coordinator preflight, stop writers and preserve the original log for anchor resolution. Reject overlaps, symlinks, malformed input, ambiguous identities, unknown versions, mixed names and target conflicts before writing. Stage the entire state subtree including SQLite via consistent backup, companion files, queued and parked work, runtime results and permissions. Convert settings and structured references by schema, preserving disabled state, credentials, evidence, order, IDs, deletion marks, ownership, spending and pending actions. Never replace arbitrary strings in messages or logs. Prove fresh install, older snapshot, interrupted staging, repeat, collision, integrity and restore with synthetic fixtures. Compare exact counts and relationships and assert no new effects. Coordinator rejects unverified output, retains snapshot and restores original binaries and roots on failure. No release with incompatible readers until coordinator proof and owner approval on exact list.
- D28 · Integration. Three independent Gemini worktrees prepare disjoint changes against one base. Exchange patches with the coordinator for coupled changes. No partial contract lands. Separate mechanical edits from behavioral work. Split above roughly 100 changed tests or 1,500 handwritten lines at a safe seam, keeping inactive staging code isolated. Use scoped checks in parallel, one heavy lane, one coordinated prompt receipt refresh after inputs settle. Bump terminology only. Test old-name refusal and exact permissions across runtimes, clients and plugin. Recheck generated docs, fixtures, parity and baselines. Require Astra verdict per PR, merge through tools/merge-pr.sh, then repeat full inventory and independent verification at fetched main.
- D29 · Resume. Reconcile this file with Git, current manifest, active tasks and reviewer findings. Never duplicate a running builder or conversion path. Preserve the four earlier failed verification attempts. The owner reopened the scope to remove compatibility. Keep the existing 16 landings as history, with final acceptance reopened below.

### Gemini plan review resolutions · 2026-12-13

- D30 · Owner. Start fresh Claude sessions after migration, on the next authorized turn. Keep old transcripts as history. Do not re-key Claude projects, launch sessions on restore, abandon pending work or retry uncertain actions. Stop if an in-flight operation cannot be safely reconciled.
- D31 · One coordinated candidate. M18 is additive. M19 and legacy M7 remove readers together after both sides test the same revision. Retirement owns core/final-migration-contract.ts, agent-service/life-entry.ts injection, host/final-migration.ts, startup/restore, both helper locks, worktree repair and rollback journal. No host import of agent-service. Preflight protects both desk.lock and agent-service.lock. Activation repairs moved Git worktrees and verifies pointers. Rollback restores pointers and original roots. Never repair an external repository while staging.
- D32 · Naming owns agent-service/naming-migration.ts exporting inspectNaming(source), stageNaming(source, staging), verifyNaming(staging), all Promise<MigrationReport>. Internal agent-service/store/naming-store-step.ts exports inspectNamingStore(source), stageNamingStore(source, staging), verifyNamingStore(staging) with the same types. All roots are MigrationRoots. Import types only from core/final-migration-contract.ts. Readonly absolute state, ownerData, machine and finalState. Use finalState for logical paths only, never I/O. Reports contain counts by stable step and blockers of step and code only. Coordinator supplies a populated isolated snapshot at old relative names including consistent DB backups. It owns index rebuild and cursor reconciliation. Explicitly verify the staged store version and integrity because runStoreSteps may skip app state.
- D33 · Apply all N1–N4 rows below. Prompt stages desk-brief and desk-gate become agent-service-brief and agent-service-gate with terminology versions and required checks. MCP prefix mcp__agent_service__, launch keys LIFE_AGENT_SERVICE_AGENT, LIFE_AGENT_SERVICE_URL and LIFE_AGENT_SERVICE_KEY. Notification categories life.decision and suffixes become life.requestForOwner and suffixes. decisionLife, decisionClient become requestForOwnerLife, requestForOwnerClient. Keep opaque references, case evidence and external provider literals distinct from active names.

Naming rows v1 → v2 owned by naming, in order. For every row reject collisions, mixed formats or unknown versions, verify synthetic fresh/upgrade/repeat/interrupted/restore and parity, rollback by discarding staging or restoring full original roots + binaries and worktree pointers from coordinator snapshot. No activation before approval.
N1 state settings.desk→agentService, desk/→agent-service/, desk.sqlite→agent-service.sqlite via consistent SQLite backup, desk.key→agent-service.key, doors/→session-tool-credentials/, pi/terminal-launch.json and other children retained under new root. Preserve bytes/permissions, queues, locks excluded. Both locks protected by coordinator. Git worktrees repair only at activation.
N2 store: versioned staged step after existing steps. assignment.opened_by desk→agent_service rebuild CHECK + four indexes, agent.folder + assignment.notes_path under old root only, decision_owner→request_owner, spending_stop_decision→spending_stop_request, decision_id→request_id with related indexes. Preserve relationships, spending, pending actions and unrelated paths. Fresh Claude session on next authorized turn only, preserve original transcripts, no project re-key. Never resume uncertain work.
N3 memory/decisions.jsonl→requests-for-owner.jsonl and ledger.jsonl, typed asker/after.agent desk→agent_service, preserve row order, evidence and IDs, no free-text rewrites. Rebuild affected memory index and remap cursors by processed line boundary. No new effects.
N4 chat-changes.sqlite network_reach.state ok→unknown (never ready), preserve reads/why. Wire and cached structured fields billed/equivalent/reported→meteredUsageCost/estimatedListPriceCost/hasCompleteCostData only for usage summaries. Request payload decision→requestForOwner, contested input decision→requestId. Phone team migrate persisted notification keys and caches. desk_off/unreachable/accepted/full→agent_service_<suffix>. Test no stale approval, duplicate send or cost inference.

- D34 · Build split. M17 Gemini owns retirement inventory, two comments and gate tests. M18 Gemini store builder owns naming-store-step.ts and its tests. M18 Gemini adapter builder owns naming-migration.ts, sibling naming conversion helpers outside store, their tests and conversion note. Store and adapter are integrated before publication. Keep experimental code off main until required types are available. M19 contracts use D28 disjoint worktrees after inventory.

- D35 · Restore evidence. The same pre-anchor open turn survived with the historical log and was cut with an empty replacement log. Retirement must prove the mapping and surviving destination before preparing a v5 snapshot. N2 converts only verified v5 to v6, validates v6 on repeat and refuses older, mixed or unresolved input unchanged. Never replay historical steps against the ambient log. Prove refusal preserves the turn and assignment. Preserve lifelog vendor bytes, backup format IDs and the jobs/ audio namespace.

## Open questions

No outstanding vocabulary decisions. Preserve existing behavior and permissions. Confirm the exact list of any stored migration before running it. Prompt changes beyond terminology require separate approval.

## Milestones

Approved delivery batches: internal terminology, coordinated server and tool switch, client language, final retirement verification. D19 sequencing update. Moving the server directories changes the paths of receipt inputs and their imports. Land the independent identifiers from milestones 6–8 first. Move the affected server directories from 4–5 with the coordinated switch, so the required live evaluations run against their final inputs. Keep all original acceptance checks.

One owner for the shared plan. Each batch owns its tests and all affected active documentation. Split at module boundaries if a measured diff exceeds the size limit. Mechanical PRs include their reproducible script. After each merge record the URL, verified revision and next action here.

- [x] Inventory and approval (D01–D12). Main 5c23216c3, original source 20ba8da5d. Blocked by: none.
- [x] Foundation (D01–D04, D14–D15). Rules, glossary direction without changing registered names, and scripts/gates terminology checks with positive and negative cases. Protect both generations of strict paths in .work-on-code.json and gates. Non-production direct landing. Blocked by: independent plan review.
- [x] PR 1 (D01, D14, D20). Remove retired test names and require zero in the naming gate. Blocked by: foundation.
- [x] Automation (D11, D20). Inventory stored keys and queued actions, build the deterministic rename script and classify the dry run. The offline scanner and tests ship with the plan. Apply the preview only at the coordinated switch. Blocked by: PR 1.
- [x] PR 3a (D01, D21). Rename seven request and answer types in the server. Require byte-identical JavaScript for all changed TypeScript files and a clean second pass. Blocked by: automation.
- [x] PR 3b (D01, D05–D06). Request model, host/cards, memory/decisions, wire mappings, draft handling and replay protection. Prove typed messages, conflicts, approvals, partial delivery and uncertain outcomes with synthetic sends. Blocked by: PR 3a.
- [x] PR 4 client batch (#3104, 7d34bae6a). 5,416 main and 589 voice tests, Swift packages, Xcode build for testing, Android tests and debug build passed. No device or data changes.
- [x] Internal terminology (#3105, c7406cf69). 31 identifiers across assignments, reassignments, forwarded asks, integration state, model results and matter eligibility. 318 targeted tests and all eight attention cases passed.
- [x] PR 4 server paths (D01, D05). Mechanical request symbol and module moves across server and clients, imports, package references and matching tests. Preserve serialized spellings and validate decoding, permission gates and notification identifiers. Blocked by: PR 3b.
- [x] PR 5 (D02, D11). Mechanical agent service and read-layer moves, tools, host entry points, packaging, CLI, gate paths and associated import tests. Preserve installed job labels, settings and credential paths. Blocked by: PR 4.
- [x] PR 6 (D02, D07). Assignment, service lifecycle and recovery terminology, agent service diagnostics and test ownership. Exercise restart, assignment transfer, runtime switch and agent isolation. Blocked by: PR 5.
- [x] PR 7 (D07, D10). Memory readers, matters, history and transport response names. Test filters, controls, all completion states and cached reads across clients. Blocked by: PR 6.
- [x] PR 8 (D03, D11). Model connectivity, messaging availability, cost types and reports. Preserve old response shapes, verify connecting, fallback, partial costs and independent billing totals. Blocked by: PR 7.
- [x] Coordinated switch (D16–D20). Switch tools, all clients, guard, agent and plugin help, glossary, fixtures and prompts in one revision. Recheck affected cases on the final inputs. Blocked by: PR 8.
- [x] PR 9 (D08–D10). App copy, settings, Voice, message controls, instruction labels and client accessibility. Verify labels and consequences with synthetic data, live surfaces and existing device tests. Blocked by: coordinated switch.
- [x] PR 10 (D04, D11, D14–D15). Shrink exceptions and remove stale references in active sources and checks. Re-run contract and fresh-reader checks, record outstanding legacy readers and completion proof. Fold into PR 9 if no independent code changes. Blocked by: PR 9.

### Rules for every milestone

1. Refresh the source and caller inventory. Include the 57 current prompts, recheck fixtures, plugin, agent guidance, examples, notifications, app extensions, server CLI, desktop setup, relay schemas, tests, gate configuration and generated docs. Preserve historical records. Update each affected teaching surface alongside its implementation.
2. Publish one name and one description for each operation. Compare permissions, schemas and results across the change. Test that removed tool calls cannot act.
3. Preserve existing opaque IDs, token authority, ID-only pushes and pending actions. Convert schema names once under D30–D33. Never rewrite owner history or migrate live data from a worktree.
4. Verify a coordinated upgrade on synthetic data, including pending actions, pagination, restart, partial delivery and recovery. No test may cause a real send.
5. Run targeted checks for each changed area, the repository gate and independent debt verdict on each production change. Recheck versioned prompts with their cases when approved. Keep one shared review of this plan before implementation. Use the repository merge door. Stop a rollout on a contract regression and restore the previous registration or release without rolling back owner data.
6. Have an unfamiliar reviewer choose tools for saving a fact, changing future behavior, delegating work, ending an assignment and approving a message using tool help alone. Require the right tool and predicted effect in all five cases. Any ambiguity goes back to its definition.

- [x] M17 Naming inventory and retirement proof · D22–D25. Blocked by: none. Isolate mechanical test and comment cleanup first. Own tools/life-naming.py and tests, scripts/gates/naming.test.ts, rules and historical classifications. Reproduce both stale comments before correction. Run the scanner in reporting mode for still-live contracts until M19 removes them. Keep prior prohibitions enforced.
- [ ] M18 Staged naming conversion · D25–D27. Blocked by: frozen mapping and shared interface. Own the isolated naming adapter, versioned store conversion, synthetic tests and data-change note. No startup wiring. Prove refusal, replay, restore, evidence and ownership before reader switch.
- [ ] M19 Coordinated contract switch · D24–D28. Blocked by: M17 and M18. Server builder owns apps/server excluding M18 files. Client builder owns apps outside server, packages, packaging and plugin. Contract builder owns prompts, docs, rules and remaining scripts. Coordinator integrates gates, receipts and zero-use proof. Run client fixtures, authorization and migration suites, required live synthetic cases and repository checks. Publish only the complete switch.

## Outcome

The original PRs below landed. Final acceptance reopened after independent verification found obsolete parameter names in comments. The clean break amendment remains pending.

In #3127 the naming check caught the obsolete Android error example before correction. All 12 Android connector tests and all three naming tests passed with the server’s current message and unchanged wire code.

Follow-up in #3125 distinguishes a recorded complaint awaiting caretaker receipt from a confirmed receipt. The naming gate checks the former response value. Neither state claims the problem is fixed.

Follow-up in #3124 extended the naming check to service descriptions in agent rules, skills, reference docs and source comments. The crash alert now names the agent service while preserving the logged command. The standing instructions test checks the current wording on both the initial and later turns.

The coordinated switch, client updates and final retirement landed on main. All 35 replaced tool names are refused. A fresh reader selected the intended action and predicted its effect in five of five scenarios. All 40 synthetic cases across 20 stages passed on Astra after the last agent wording change. All 73 tests shared with #3122 passed together and the four removed timing exemptions stayed removed.

Run `python3 tools/life-naming.py --verify` on the delivered tree. The final inventory had zero missing, unexpected, duplicate, changed-evidence or unresolved matches. Stable external identifiers, historical material, negative fixtures and unrelated uses are classified separately. No callable aliases remain. The separate store change for #2789 records which matter a turn began on. The app applies it under lock. No owner data was migrated from a worktree.

## Rollout debt plan

Size: big
Risk: strict (agent dispatch, connector authority, messages, prompts, memory and stored compatibility)
Signed: Codex/gpt-6.3-astra (effort: medium), thread: Find Renaming Change and Merge Status (1b6802e9-32a7-40cb-87e8-b74a8d06103a)
Inventory: apps/server/src/desk/door/work-tools.ts:92, apps/server/src/host/http/tools/decision-tools.ts:90, apps/server/src/memory/matters/matter-events.ts:491, apps/server/src/models/llm.ts:156, apps/server/src/host/integrations/integration-health.ts:67. Ran `rg -n 'isOnline =|isIntegrationWorking =|name: "(read_thread|read_inbox|finish|write_notes)"|isOpenMatter =|isRunning =|hasCompleteCostData|estimatedListPriceCost|meteredUsageCost' apps/server/src -g '!*.test.ts'`. Tables A–E record the broader inventory.
Shape: Current glossary owns meanings. Each tool keeps one handler and one permission check. Source names, app descriptions and agent instructions refer to that definition.
State: None proposed. Any later stored change has its own migration and approval.
Deletes: Retire overlapping domain aliases, obsolete phase definitions, duplicated agent vocabulary and ambiguous operation names. Remove obsolete readers after the upgrade is proved safe.
Behavior: Preserve send authorization, action results, state membership, thresholds and access. Distinguish connecting from ready in reporting. Do not change scheduling or silently close additional matters.
Net lines: Estimate +950 / −750 handwritten lines across the rollout including tests. Mechanical moves should be neutral. Recheck each batch before building.

## PR 3a (merged in 5f1589c73)

Size: medium
Risk: normal (PR 3a, erased TypeScript types and their references only)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Find Renaming Change and Merge Status (1b6802e9-32a7-40cb-87e8-b74a8d06103a)
Inventory: `rg -lw 'DecisionAnswer|DecisionOption|DecisionKind|DecisionMatter|DecisionHolders|DecisionInputs|InboxDecision' apps/server/src` identified 30 files, including 16 tests.
Shape: Keep one definition per type and rename imports, type references and their documentation together. RequestForOwnerKind describes the category, OwnerAnswerOption a choice and OwnerAnswer the response. RequestInputs feeds assembly, RequestMatterSummary describes the related matter, RequestHoldersById locates agents and InboxRequestForOwner carries the inbox fields.
State: none.
Deletes: Seven ambiguous type names, with no aliases.
Behavior: Compare Bun-transpiled output before and after formatting. Preserve every runtime value, permission, serialized field and prompt input.
Net lines: +120 / −117 for source and tests.
Regression case: none: type names only. Verify unchanged JavaScript, run affected tests and reject leftover identifiers.

## PR 3b (merged in 23b9e7598)

Size: medium
Risk: strict (PR 3b, mechanical request model and operation names in the agent, HTTP, answer and delivery paths)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Find Renaming Change and Merge Status (1b6802e9-32a7-40cb-87e8-b74a8d06103a)
Inventory: `rg -nw 'Decision|readOpenDecision|isTypedCard|withdrawDecision|answerAgentQuestion|askTypedCard|answerDecision' apps/server/src scripts` and the full PR replacement map cover 170 files including 86 tests. Start at memory/decisions/life-decisions.ts:206, agent-questions.ts:382, agent-question-lines.ts:108, decision-ask.ts:115, answer-agent-question.ts:231, host/http/tools/request-decision.ts:151, decision-tools.ts:179, host/cards/answer-result.ts:549 and host/outputs/report.ts:57 under apps/server/src.
Shape: One request model includes computed and submitted requests. Distinguish the submitted event fold and owner-composed messages. Name answer, withdrawal, reads and push operations at their current definitions and callers. Keep the submission type and functions imported by events.ts, and prompt-linked references, for D19.
State: None. Keep stored keys, typed origin, replay versions, tool and wire spellings intact.
Deletes: Retire replaced symbols without aliases. Retain literal examples of real decisions and references to the current Swift model.
Behavior: Preserve phone authority, preview, withdrawal, answer replay, draft conflicts, partial delivery and uncertain sends. Compare runtime tokens after reversing only the mapping and normalizing imports. Run the affected tests and the full landing gate.
The duplicate check found two existing structural matches under new hashes. Share the optional nonempty string validator and group optional raw index text fields by type. Remove four obsolete duplicate entries.
Net lines: +1,381 / −1,183 before this note, including a formatted documentation table.
Regression case: none: behavior-preserving renames with existing synthetic authorization and delivery cases.

## PR 4 client batch (merged in 7d34bae6a)

Size: medium
Risk: normal (PR 4 client batch, mechanical identifiers, package paths, parity assertions and documentation)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Find Renaming Change and Merge Status (1b6802e9-32a7-40cb-87e8-b74a8d06103a)
Inventory: `rg -lw 'Decision|DecisionGroup|ThreadCards|ThreadCard|DecisionNotification|TypedCard|answerDecision|CardBody' apps scripts openspec` plus Android Card, CardOption, AskCard and the design registry. The initial script identified 123 files.
Shape: RequestForOwner is the model. RequestCard is the view. RequestThreadItem can be open or closed. ThreadRequests holds the phone's state and pending answers. Rename the group on both sides and keep the Swift and Bun assertions identical.
State: None. Preserve serialized keys and values, push categories, device pairing, tap keys and pending messages.
Deletes: Old model, view and API names, with callers, tests, filenames and evidence links. No aliases. Update comments in receipt inputs at D19 with the server moves that change those inputs.
Behavior: Preserve rendering, decoding and permission checks. Run mobile builds, existing offline and notification tests, wire parity checks and product-map generation. No installation or real actions.
Net lines: Neutral swaps apart from formatting, reference documentation and shrinking any stale checks.
Regression case: none: mechanical type and method names with unchanged contracts.

## Internal terminology (merged in c7406cf69)

Size: medium
Risk: strict (assignment selection, agent runtime changes and forwarded asks under apps/server/src/desk)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Find Renaming Change and Merge Status (1b6802e9-32a7-40cb-87e8-b74a8d06103a)
Inventory: `rg -nw 'handOutOf|handOutNext|applyHandOver|switchRuntime|readToldAsk|ReadReply|isRunning|isActiveMatter|isIntegrationWorking' apps/server scripts docs`. Under apps/server/src, desk/wakes/hand-out.ts:22, hand-out-tick.ts:97, desk/moves/agent-moves.ts:169, desk/runtimes/runtime-fallback.ts:62, desk/main-session/spoken-and-told-ask-intake.ts:269, records/read-reply.ts:224, memory/matters/matter-steps.ts:460, matter-events.ts:495, host/integrations/integration-health.ts:67.
Shape: Compiler references identify each symbol. Use plural names for the selector and command because each handles multiple matters. Keep the shared move recorder distinct from the operation switching one runtime. Separate model results from cached responses and review eligibility from list membership.
State: None. Preserve persisted instructions, outcomes, SQL, wire labels, settings, tools and prompt inputs.
Deletes: Retire 31 ambiguous symbols with no aliases. Migrate the historical constant comparison by name while retaining its exact value.
Behavior: Keep automatic assignment limits, timeouts, fallback and replay logic. Verify the normalized diff, compare all receipt inputs and run the assignment, matter, integration and stored-schema cases.
Net lines: Mechanical swaps plus formatting, documentation and checks.
Regression case: none: unchanged behavior covered by existing cases.

## Coordinated switch (merged in 0408df6b6)

#3113 switched all 35 names. All 245 authenticated calls using retired names were refused. The server and voice suites, Swift, Android, Xcode, 38 live synthetic Astra cases and the retirement scan passed. No stored data changed.

Size: big
Risk: strict (agent service, request processing, connector, permissions, packaging and prompts)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Find Renaming Change and Merge Status (1b6802e9-32a7-40cb-87e8-b74a8d06103a)
Inventory: `python3 tools/life-naming.py` and `rg -nw 'Desk|Door|AgentQuestion|isOnline|readPacket' apps scripts`. At c7406cf69, apps/server/src/desk/store/desk-writes.ts:46, desk/runtimes/send-guard.ts:170, memory/decisions/agent-question-lines.ts:347, models/llm.ts:156 and scripts/evals/prompt-versions.ts:123.
Shape: Switch the 35 approved tool names in one revision with the service and request paths referenced by live prompt checks. Keep one registration per tool. Distinguish internal delegation from external sends by exact qualified name.
State: No migration. Keep durable IDs, credential locations, pending payloads, installed job labels and persisted keys.
Deletes: Remove superseded active names, files and imports without aliases. Preserve historical baselines and compare each affected contract at its current name.
Behavior: Verify discovery, authorization, replay, isolation, imports, packaging, test fixtures, all affected prompt cases on fabricated data and client compilation. No real actions.
Net lines: Mechanical substitutions and moves plus guard tests, case contracts and regenerated evidence.
Regression case: none: names and matching authorization controls change together without granting new actions.

## Client language (merged in 6f3298bff)

Milestones 7–9 shipped across #3105, #3113 and #3115. The last revision passed 5,449 main tests, 589 voice tests and Apple builds. Synthetic messaging screens verified in both appearances. The re-review caught missing charge information. Session, matter and category totals now preserve that uncertainty.

Size: big
Risk: strict (owner requests, messaging actions, cost reporting and agent controls)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Find Renaming Change and Merge Status (1b6802e9-32a7-40cb-87e8-b74a8d06103a)
Inventory: At 0408df6b6, apps/server/src/host/messaging/network-reach.ts:29, apps/server/src/host/outputs/spending-read.ts:101, apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift:11. Searched for ReadReply, reported, equivalent, billed, isWorking, isOpen, Hand back, Delete for both and Delete for me across clients, server and fixtures.
Shape: Apply tables B–D to client language, cached reads, readiness, cost evidence, owner controls and instructions. Separate connecting from ready and distinguish incomplete estimates from metered charges.
State: Preserve existing cost keys, read validators, receipt preferences and approval requirements. Use the existing network state string with legacy decoding and explicit unknown handling. No historical backfill or new write authority.
Deletes: Replace ambiguous active wording and response types without aliases. Share cost and network wording across screens and accessibility.
Behavior: Verify synthetic ready, connecting, disconnected and legacy states, partial spend, local hiding versus remote unsend, cached reads, receipt eligibility, instructions and assignment control. Check native builds and visible surfaces on fabricated data.
Net lines: Mechanical swaps plus typed decoding, clearer shared formatting and tests.
Regression case: network-readiness-evidence

## Debt plan

Size: big
Risk: strict (agent lifecycle, tool permissions, requests and prompt wording)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Find Renaming Change and Merge Status (1b6802e9-32a7-40cb-87e8-b74a8d06103a)
Inventory: At 6f3298bff, apps/server/src/agent-service/test-support/test-desk.ts:146, apps/server/src/host/http/tools/agent-tools.ts:141, prompts/desk-brief.v4.md:1 and apps/server/src/memory/asks/needs.ts. Scan active sources and teaching material alongside the 35 tool contracts.
Shape: Finish service, registered agent tool and request terminology together. Name internal identifiers by their jobs. Keep distinct names for step and matter completion. Check actual tool selection with an unfamiliar reader.
State: Preserve persisted settings, database paths, session credentials, MCP identity, wire keys, event names and stored prompt stage identities. No migration for terminology. The owner separately approved #2789, adding nullable turn.matter_id under the store lock. Capture it on both turn paths. Keep old costs in overall totals, preserve the existing cap at upgrade without guessing a matter or transferring approvals.
Deletes: Retire misleading names without aliases. Keep history and negative examples separate from active references.
Behavior: Check typed callers, role restrictions, assignment lifecycle, synthetic prompt cases, client compilation and the merged tree retirement scan.
Net lines: Mostly mechanical substitutions, changed prompt evidence and regression checks.
Regression case: desk-turn-matter

### Final integration · 2026-12-13

- The approved D1 change from the debt burndown (#2789) shares the spending prompt input. Run the cases once on the combined revision. See [store step 5](../docs/plans/2026-12-10-rebuild-data-changes/2026-12-12-desk-turn-matter.md). No live data operation.
- The five revised prompts cover step completion, worker and main session guidance, setup and waiting on a spending request. All 40 synthetic cases across 20 stages passed on Astra. A fresh reader chose the correct tools in all five scenarios from descriptions alone. Clarified owner approval of a message and when to report a memory problem versus delegating a code change.
- Keep Swift's scoped RequestForOwner.Need and use RequestNeed for the unscoped server schema. Request kinds sharing one representation remain variants of the same type. Preserve existing prompt stage names, persisted key values and stable ask identity inputs. No negotiating client or legacy tool aliases.

## Debt plan

Size: big
Risk: strict (identity, authorization, persisted state, prompt and wire contracts)
Signed: codex/gpt-6.3-astra (effort: medium), thread: Find Renaming Change and Merge Status (1b6802e9-32a7-40cb-87e8-b74a8d06103a)
Inventory: core/paths.ts:76, core/settings.ts:154, core/life-names.ts:15, host/cli.ts:240, agent-service/runtimes/send-guard.ts:190. Ran git grep -ilw desk across active trees. D23–D25 extend tables A–E.
Shape: One active contract and one staged conversion in the shared rebuild workflow.
State: Existing data at new canonical locations. Activation and rollback belong to the shared coordinator.
Deletes: Retired names in active schemas, runtime permissions, launchers, instructions, examples and clients. No fallback or alias.
Behavior: Current clients upgrade together. Preserve state, refusals, spending and authority. Old clients and commands cease working.
Net lines: expected +950 / −400 handwritten, mechanical substitutions approximately neutral. Recheck per PR.
