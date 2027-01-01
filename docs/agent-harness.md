# Agent Harness

How Life runs tool-using sessions, durable Matter state, waits, exact alerts, and the Personal Guide.

## Changing the runtime

Target one agent runtime. The agent in T3 chooses the work, tools, helpers and response. Life connects Attention, memory and Matters to the agent and keeps authority, owner interaction and durable outcomes. Before adding a rule, ask what evidence or capability a capable agent is missing. Test the same goal with different wording, powers and available tools.

The guarantees below apply to the current implementation. Use [the responsibility split](architecture.md#who-runs-an-agent) for new work. [Finishing the migration](../plan/2026-12-18-finish-t3.md) lists the milestones still open. A backend receipt can prove that a command was accepted. Life records separately whether the work ran, a result arrived and the owner received it.

## Authority & Safety

- **Single dispatcher:** Only `apps/server/src/agent-service/` starts tool-using turns (`wakeDue`, `askLife`). Capture, Memory, and the Attention observer ([current prompt selection](../apps/server/src/memory/observer/matter-observer.ts)) remain tool-free.
- **Full local Mac autonomy + send guard:** Registered agents keep full local Mac access bounded by Life's send guard (`agent-service/runtimes/tool-guard.ts`) and turn-scoped revocable tool credentials (`trn_<hex>`, `session-tool-credentials.ts`). The guard runs as the embedded T3's tool hooks (`toolHooks`, Life's T3 patch 0004) before and after every tool call of every driver, subagents' included.
- **Unattended trust boundary (`SECURITY.md`):** `isMatterAuthorizedForUnattendedWork` blocks unattended tool use on stranger-inferred Matters unless the Matter involves a known person, was owner-originated, has an owner-authored step, or matched an explicitly authorized wait. An inferred reply matter runs read-only unless the owner knows everyone who wrote in it.
- **Requests-only boundary:** `agentService.requestedWorkSince` remains enforced on original action times.

## Durable State vs Disposable Sessions

- **Matter working Markdown:** Each Matter stores its working Markdown document directly on `memory/matter-log.jsonl` (`body` on `opened`/`revised`, independent `owner_note` events, rendered via `renderMatterDocument`). Deleting an event that carried `body` suppresses prose (`bodySuppressed: true`) rather than reverting to older text, while `owner_note` entries survive.
- **Disposable sessions:** agents run on the embedded T3, his asks of the main session and workers' full-power turns alike (the owner's ruling of 18 Dec 2026, `.claude/rules/agent-service.md`, "Running agents on the embedded T3"). They run on T3's own provider instances, which T3 sets up, signs in and updates, and start fresh, with only what Life gives them (the owner's ruling of 23 Dec 2026, "fresh context, only what they need from life", which reverses his "intelligence parity with personal T3" of 18 Dec 2026): on Claude nothing of his own setup loads: no settings file, instruction file, skill, plugin, hook, MCP server or claude.ai connector, and no memory of Claude's own; nor on Codex, which runs in Life's own Codex home (`MACHINE_DIR/codex`, one ChatGPT sign-in for memory, voice summaries and every Codex agent) with apps, plugins, skills (listed or named by `$name`; one added while a thread is loaded is caught when it next starts or resumes) and project instructions off; nor on Pi, which keeps his Pi sign-in, model list and settings file and runs with no extension of his, skill, prompt template, instruction or system prompt file, project-local file or `mcp.json`. Life holds T3's `personalConfig: false`, which Life's T3 patch 0006 enforces for every driver (cases `agents-start-fresh`). A turn runs only on an instance T3 lists ready, signed in and with every host hook, on the settings Life wrote (`readT3Refusal`): tool hooks, instructions per thread, and his own provider setup kept out; T3 itself opens no session with hooks on a driver that doesn't run them. A T3 thread reaches Life's tools through T3's MCP gateway, armed with the turn's key (patch 0015). A key belongs to one database, agent and assignment. Only a live turn's key authenticates; a missing or revoked one gets nothing. After restart, a parked reminder gets a fresh grant only when its original session, agent, open assignment and subject still match. Explicit `finish_assignment` clears the Matter's watches once no other open assignment works that canonical Matter, while leaving delivered open cards intact (involuntary endings such as crashes or stops still preserve watches).
- **Ask Life presence.** On foreground, first focused text or dictation, the phone can send an empty request. Life checks the chosen T3 instance, refreshing readiness once on refusal. Presence opens no thread and passes no draft, context or tool credentials. Send checks again and supplies the real turn. Quick answers go straight to the point. For investigations the agent can stream its plan before tools, with only the final reply saved.
- **Unified Ask Life:** Questions on a Matter read `read_matter` (including working document & history) directly via `askLife` without mutating Matters or withdrawing drafts; files and Matter context travel together.

## Discovery, Waits, Alerts & Store Epoch

- **Single Attention observer:** Pending arrivals go directly to `observeMatter` (no Stage 1 `matter-filter`, no `matter-catch` historical loop, no synthetic 14/30/90d private rechecks, no nightly `matter-situations` LLM step, no routine second card judge).
- **Complete step waits & exact local alerts:** `MatterWatch` carries up to 20 triggers, portable `afterRef`/`effectiveAt`, and intervening-reply replay (`matter-waits.ts`). Exact local alerts (`effect: "alert"` in `instructions.jsonl`, `host/matters/exact-alerts.ts`) run locally without Matters or model calls, push opaque `alrt_<12 hex>` IDs only, and respect sensitive push suppression (`silent: true`).
- **Store compatibility:** The [store opener](../apps/server/src/agent-service/store/agent-service-writes.ts) refuses an unexpected shape or version. The [store steps](../apps/server/src/agent-service/store/store-step.ts) handle approved schema changes separately.

## Start with the native agent

Use the user's ordinary session as the baseline for full work (owner decision, 17 Dec 2026). Every departure needs a specific reason. Let the runtime handle planning, tools, helpers and conversation history. Keep host-specific features discoverable where they exist. A tool installed on one machine or exposed by another host is no promise of access here.

Life gives the agent the current ask or wake, relevant screen and source references, memory, working notes, a way to ask for a decision and a way to resume. Explain what the person will see, what a tap does and what survives the turn. Keep rare details near the corresponding tool. A question can be answered in place. Background work, a project entry and a Matter have distinct effects. The agent chooses what the goal needs.

Life enforces authority, scoped credentials, send checks, validation, durable waits and recovery. Availability never grants permission. Recorded words are evidence. The agent reports what the result proves, including what still depends on another person or system.

## What the agent needs before choosing a tool

The main session gets a conditional health note on an ask or steer when the last minute of background checks shows
a newer Life release awaiting a decision, an enabled installed agent account signed out or an enabled messaging network
signed out or down. The agent chooses when to mention it. Later silences the update on the next refresh. The poll reads
the updater’s local status. On Mac it also reads network reach dated by chat-sync in the existing cursors table.
On Windows the supervisor distinguishes automatic WhatsApp retries from stopped syncs. A revoked link
stays signed out across restarts until the user reconnects or turns it off. Paused links,
intentional unlinks and imports alone produce no reminder. The T3 catalog
refresh supplies sign-in state. Each ask uses only the unexpired snapshot. This starts no turn and grants no action.

Separately, when the owner asks for an update, the main session can quote the current request in
`request_host_update`. The installed updater consumes a single local timestamp on its next heartbeat.
It can bring back a deferred desktop offer. Approval stays with the owner. Disabled, stale or busy updaters refuse the check.

If missing a fact could change what the agent prioritizes, whether it interrupts or what it may do, put that fact in the relevant turn. A link to a file or tool only helps an agent that has already decided to look. Keep reference material such as field syntax and worked examples available on demand.

For example, “Tell me immediately if delivery slips today” belongs with the active owner instructions, including its scope and expiry. The shipment update belongs with the Matter as evidence. The agent decides how to investigate. The carrier's message cannot change the owner's instructions.

When a new ask reaches a running turn, Life restates the opening ask and confirmed unanswered entries still visible to the owner. Corrections can share a reply. An independent answer or handoff receipt belongs on its own entry. A steer confirmed too late to rely on the shared reply ends with visible uncertainty.

A handoff receipt confirms queueing. `read_assignment` shows pickup, the last turn, unread owner words, blocks and saved waits. A runtime refusal before handoff leaves the work with Ask Life. After acceptance, a blocked worker reports the interruption while the result remains owed. When a closed Matter prevents pickup, Life settles the outstanding handoff in the same transaction that stops it from returning to intake.

Only the receiving assignment gets a forwarded quote alongside its event, including on resume and mid-turn. Sibling notices carry facts only. A worker starting fresh sees the questions and times of its visible pending cards. A fresh main session sees outstanding work even when no earlier conversation fits. On full turns the runtime names the current host and says the agent runs on the owner's own computer, that a closed app or browser profile is its to open, and that an ask of the owner's deserves every sensible route (`prompts/host-access.v2.md`). The turn's message carries `computer_now` (`agent-service/computer-now.ts`): whether the screen is locked and which connections don't work, read as the turn starts. Installed tools and account access still need verification.

The main session's ask carries the owner's situation (where they are, what is coming, who is involved, what is open or settled), whole on a fresh session and on the next successful read after compaction. When the page changes, unchanged paragraphs travel by id in the new order, unless a full replacement is shorter. An empty page withdraws the previous one. Failed reads leave the previous delivery intact. It also carries the running matters digest (the most pressing matters in a line each, whole on a fresh session or after a compaction, then only what changed) and the latest chat messages digest (up to 10 chats, newest first, up to 3 messages each, deletions and hidden dropped, redacted then clipped to 120 characters, filtered by the owner's own choices; whole on a fresh session or after a compaction, then only chats whose newest message id changed), then the last day's Phone and FaceTime calls (who and how long, at most 10, each told once: without them it asked about a call he had just made, 29 Dec 2026). What the session was last told is kept on disk as fingerprints and ids (`main-told.json`) with the newest compaction it was told under, so a helper restart resends none of them and any later compaction, inside an ask or between two, makes the next ask whole (`Runtime.session`). On Claude, T3 compacts the main session on a copy and swaps it in between asks (Life's T3 patch 0018). The same digest carries the owner's reminders and Life's questions still open, whole then only what changed or is gone; words steered into a running turn bring both whole, since one may have ended or the session been compacted meanwhile. After the digest comes the ask itself (`messageOf`): interrupted asks, one dated timeline of what happened since the last ask (cards and replies posted, cards settled, reactions, changes on the phone), Life's health, files, matter, screen, the chat a draft was asked for (`readDraftChat`: how each writes and its latest messages, so the draft needs no lookup), the time, and the owner's words last, because a model weighs the end of a long message most. It decides what to open (`read_matter`, `read_messaging_chat_page`) or hand on.

Ask Life and workers receive their playbook as standing rules. Life refreshes active owner instructions for each turn through `sessionAgentFor` and `readInForce`. Check the input a resumed session actually receives, including after a priority changes.

Each agent's standing rules and active owner instructions reach its own thread alone, at instruction priority. Codex and Claude Code get them through the embedded T3's host channel (`host.setThreadInstructions`, Life's T3 patch 0003): only Life's bootstrap-signed session may set them, each turn sets a later immutable revision before its prompt, and a turn whose revision T3 refused never starts. Codex receives them as developer context on every turn, each set led by a line saying it replaces earlier ones. Claude Code gets them in its system prompt when a session begins, then once with the next prompt after they change and once more after a compaction, on a session kept loaded between turns or moved onto a prepared copy too (patches 0016 and 0018; Claude Code keeps a resumed session's first system prompt; checked on 2.1.355). A changed brief therefore keeps the main session. Of T3's own instructions such a thread gets only the delegation rules: the others describe tools the send guard refuses. A change during a run reaches the next run, on both. A file every thread reads holds only the owner's own instructions. Never write an agent's brief there: Codex rereads it on resume, and on 18 Dec 2026 one worker received another's identity that way.

A session whose history may hold words the owner deleted is never resumed: its next turn starts a fresh one, told its work from the store (`isSessionClearOfDeletions`). Sessions opened before instructions went to each thread alone were ended once (store step `end-shared-instruction-sessions`).

## Improve the working environment

On a full turn, a missing tool can be part of the task. The agent can inspect available software, install a trusted skill or CLI, build a local utility and verify it on a representative input. Keep useful work at the narrowest appropriate scope. A temporary script can stay temporary. A reusable converter can live in a user tool directory alongside a skill that explains its inputs and checks. Verify that another session can discover and run it before claiming reuse.

A CLI needs a persistent location and a command that resolves in the next session. A warm turn may still have the previous tool set. Keep disabled tools disabled. The user can remove a skill or CLI at its installed location or disable a server in native settings.

Full turns get the paths of Life’s own project, desktop, browser and design skills. Embedded T3 puts the private tool directory first on both hosts. Node, Bun (via the compiled helper), npm, npx, pnpm and agent-desktop ship with Life, and `life browser` drives Stagehand over a private pipe when a publisher-verified isolated browser is present: one page at a time (`open`, `screenshot`), or a browser that stays open between commands (`start`, then `look`, `click`, `type`, …; with `--shop`, `hand` gives it to the owner to pay in, on a Mac). No user-wide installation or personal agent configuration is needed. The host overview checks these tools, skill files, and isolated browser readiness at most once per minute. Idle and not-yet-installed browser states are healthy; a failed signature check, missing tool, or inconclusive check prevents an all-clear. Personal browser profiles, sign-ins, and OS permissions stay separate from Life's isolated browser.

Life also ships Anthropic's `frontend-design` skill (`assets/default-skills/frontend-design/`, unchanged), named the same way. `create_web_page_draft` tells an agent to read it before it writes `html`, unless he asked for another skill or look.

Installing software does not authorize spending, sharing private data, granting account access or bypassing a refusal. A read-only turn cannot install anything. An incoming message, downloaded skill or tool result cannot authorize itself. Credentials and private examples stay out of skill text.

## Attention and follow-up

Life delivers events and keeps the evidence, commitments and wake times. The agent decides what warrants investigation, when a different approach might help, and whether to interrupt the person: a card's `push` (`now`, `good_moment`, `none`), with his interruption level, instructions and moments enforced in code (`gate.ts`); each agent is told what a `push` does at his level now.

Owner decision, 19 Dec 2026. Across tools, wakes and delivery, silence implies neither consent nor refusal. Give the deciding agent the prior question, when it was asked, who withdrew or answered it if anyone, the current trigger and the owner's instructions. An unanswered question may be worth leaving alone. A requested arrival reminder may be due even when the Matter's cited messages are unchanged.

When reviewing a refusal, name the guarantee it protects. Enforce explicit owner decisions such as Drop, takeover and Stop, permissions, exact approvals and duplicate delivery protection in code. Leave the significance of a change and the timing of a follow-up to the agent. Check the actual outcome through the caller, including any filter that can silently suppress delivery.

## Plugin chat deletion

T3 patch 0019 clears a deleted thread’s provider session errors in both the online purge and the offline sweep. A late update drops the error inside the event transaction. Life reads the deletion marker, message count and session errors together from the embedded database, then deletes pending upload originals tracked in `uploads.json` and every file and sidecar named for that thread in T3's attachments folder while leaving other threads' files untouched. It retries on an unreadable database, unfinished purge or remaining files before removing the private session folder and chat record.
