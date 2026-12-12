---
paths:
  - "apps/server/src/agent-service/**"
  - "apps/server/src/host/**"
  - "apps/server/src/events/**"
  - "apps/server/src/agent-service-reads/**"
  - "apps/server/src/memory/intake/arrival-*.ts"
  - "apps/server/src/memory/matters/matter-arrival*.ts"
  - "apps/claude-plugin/**"
---

# The agent service, registered agents and wakes

`SECURITY.md`, "Agents", is the security reading of these rules and says how the runtime and the send guard work.

## The life of a turn

Every agent service turn, a worker's or the main session's, goes through one path (`agent-service/agent-turns/`):

1. **Claim** (`claimAgentTurn`, `run-agent-turn.ts`): one transaction opens the `turn` row, hands it the exact queued
   event rows frozen for it (`turn_input`) and, for Ask Life, links his thread entry. One open turn per agent. Each mode
   carries only its own parameters (`TurnContext`: a wake, his ask) and its settle and recovery rule is one row of
   `agent-turns/turn-modes.ts`. A compaction is a claimed turn too (`runCompactionTurn`), invisible to every reader of
   the agent service's runs; his ask ends it in its own claim.
2. **Dispatch** (`runAgentTurn`): the runtime starts, sends or talks, only there or in a turn's two in-turn calls (the
   reminder, a steer; `turn-spine.test.ts`); a proven refusal before the prompt (`SessionLive`, `PrePromptCancelled`)
   rolls the claim back. Once the model answers, the turn is begun (`markTurnBegun`); a turn that never began counts
   nothing it was handed.
3. **Steer**: a wake for a busy agent goes into its running turn, never a queue (`steerRunningTurns`; the main session's
   `steerIntoTurn`). Steered events are handed to the turn like its own.
4. **Refuse**: an agent's tool server lists only its role's tools (`allowedAgentRoles`, `registered-agent-tool.ts`); before each, it asks whether
   this turn may call it (`refusalOf`, `turn-refusal.ts`, turn state alone): the main session only on a turn of his
   words, never a finish or a card while his words wait unread.
5. **Settle** (`settleAgentTurn`, `closeTurnInTx`): one transaction ends the turn once, records its usage, and consumes
   (or, past `MAX_HANDED`, drops) only the events it was handed; with neither `set_assignment_wake_conditions` nor `finish_assignment`, one reminder,
   then the default wait.
6. **Recover** (`recover-agent-turns.ts`): a turn this process no longer drives (a restart, a park on `SessionLive`) is
   reconciled or cut (`endLostTurns`, `endTurnsCutByRestart`); a run never begun is stopped (`endUnbegunTurns`). At the
   helper's start `reconcileAgentService` also withdraws, once, the cards a crash left after an assignment ended or an agent
   stopped, derived from the store, never queued; it sweeps no matter's watch (the observer's and a stopped agent's stay).
7. **End** (`endAssignment`, `assignment-writes.ts`): the one close of an assignment, its row in one transaction, then
   what follows it (`clearEndedAssignmentWork`). A first turn that never began closes with nothing after: it set no wait
   and asked no card, so its matter's watch is not its own.

The dated rulings below say what each step may and may not do.

## Content never runs Life's code

- Recorded text never makes Life's code act. Model calls see no tools and no instruction files (`models/llm.ts`).
- An agent reads what it pulls through the connector as data.
- A wake hands the event's facts (who, where, when; a payment's or an arrival's fields), never its
  words. One assignment of each agent per event (`routeOf`). On a matter it opens with Life's own record
  (`resumedRecordOf`), never the event's text.
- Words choose a wake in two ways only; code only tests the text and queues the wake, never runs or hands it over:
  - the wait's pattern (`text_matches`; `EventFilter`, `matcherOf`, shared with the connector's poll) on a message as
    its readers see it, a payment's merchant, category and note, an arrival's line, or a closed recorded
    conversation's words (`conversation.recorded`, read on the Mac only for a filter whose other keys pass).
  - the matter pipeline's real-time arrival observer (`memory/matters/matter-arrival.ts`, `memory/matters/matter-observer.ts`,
    `agent-service/wakes/arrival-route.ts`, `pollMatterWakes`): an open matter with `shouldInterrupt: true` wakes only the worker
    holding its `matter_work` lease, as a facts-only `matter.woke`; an unleased one is marked offered for the
    hand-out. None once he wrote in its chat after another person's lines, while he
    holds it, or while his mode on it is `out` (`isOutOf`, also the hand-out's).
- His spoken ask (`wakeOf` high, `host/watcher/hear-wake-words.ts`) wakes no agent: it is an ask of the main session, like Ask Life
  (`agent-service/main-session/spoken-and-told-ask-intake.ts`), which hands work on with `forward_owner_ask_to_agent` (`ask.told`: facts only).
- His `direct` instruction (his word of 7 Dec 2026, "answer this person directly") only quickens: an event on its subject
  wakes at once (`readIsDirect`, `nextWakeOf`), its matter's watch hears each message of its people; never a send.
- His reaction on an agent's late reply (`reply.reacted`, `agent-service/main-session/thread-entries.ts`) wakes the agent whose agent service turn wrote
  it, at once; the main session still wakes only on his words and hears his reactions at his next ask.
- An ended call (`call.ended`) is queued when its recorded window has ended and overlapping Voice turns have settled. The agent service checks ends in the past seven days. Sources with hangup readers (`readEnded` on `Descriptor`: Phone/FaceTime, WhatsApp, LINE, Instagram, Messenger) are queried by hangup; chat readers that only query starts look back eight days. Conflicting or unverified WhatsApp timing supplies no window; a WhatsApp call picked up on another device ends with its recorded conversation (`pickedUpCallEndOf`). The wake carries turn refs; once the voice store is past a call with none, it goes out unrecorded (`endedCallEventIdOf`) so no wait hangs on it.
- A mark only keeps a unit read. Apple Notes and imported assistant chats are never his words for actions.
- One fact of a message acts: his writing in an open draft card's chat, or his mail to its recipients, withdraws the
  card and makes its matter his (`withdrawDraftsAnsweredInChat`, life#731).

## Every incoming message is screened, and news for a matter always reaches someone who can act

what the arrival gate holds, the night screens (`screenHeldArrivals`); a stopped agent holds no news: its
matter is marked offered for the hand-out (`pollMatterWakes`).

## Life starts and wakes his registered agents, and nothing else of Life does

His yes. The agent service (`apps/server/src/agent-service/`, off until his `desk` setting) is the only dispatcher.

- It creates an agent only on his word. It wakes a session on its events, his answer or its deadline.
- An agent's quiet line is written only by the agent tool server (`set_assignment_wake_conditions`, `replace_matter_work_notes`), never by the caretaker.
- The main session and the caretaker stand from the agent service's start (`standUp`), running no turn until his
  words or complaint.
- A change of a standing role's runtime setting switches its standing agent as one `hand_over` move
  (`followRuntimeSettings`, his word of 9 Dec 2026); his own switch away from the setting stays until it changes again.
- With no worker active, the agent service registers one on the worker brief for his words to an ended agent
  (`workerAssignmentOf`). `agent-service/assignments/role-agents.ts` is the one start of a standing role or such a worker.
- An `intention` instruction opens one assignment on a standing agent and starts none (`openIntentions`;
  closed when replaced or past `until`).
- A matter is never an agent: it is an assignment of the worker that takes it (`selectWorkerOf`: his pick, a coding
  worker for a repo, the matter's last active worker in that pool, else the first).
- An agent gets a matter on his Start, or from the hand-out, only one of his (`isOneOfHis`, `nextMatterAssignmentsOf`,
  `agent-service/wakes/automatic-matter-assignment.ts`), while fewer than `MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS` handed-out assignments still work and within
  the month's amount; no pace setting (#2038). His own new matter gets no Start card; another's waits for
  his Start. A matter waiting on its expected fact (its `wait`, before its next look) is not handed out.
- Who moves next (plan step 6): a matter he holds (`heldSince`: his "I'm handling it", `matter-holder`
  on `correct_memory`, or his own send) is never handed out, offered or interrupted about, and its agent wakes only on
  his own words or answer, handed them alone; the rest waits. Under his `out` mode on a matter, an assignment Life handed out waits the same way (`readIsHeld`, #2302); one he started keeps working. Only his hand-back returns it: never idle time or
  `takeBackIfLeft`, which frees only a session's process. His hand-back wakes the matter's agent at once
  (`matter.handed_back`, `agent-service/wakes/hand-back.ts`), facts only. A worker never asks a card or finishes while his words
  wait unread (`refusalOf`, the agent tool server's one read-only rule), and his ask for a change (`forward_owner_ask_to_agent` `redraft`) withdraws the matter's
  pending cards at once. His hand edit of a card also holds the matter, and refuses the worker's ask or finish until
  a turn begun after it (`edit:hand`).
- A matter's conversation (`tellMatter`, `ask_life` with `matter`): his words go by code to its open
  assignment, a `redraft` while one of its cards holds a draft; no main session turn, never routed by meaning; with none open, an ask about that matter, answered like any. A
  redraft's wake lists every change he asked of its drafts and his hand-edited card (`hisDraftChangesOf`).
- His "Change something…" on a card (a revision) is his answer to it: `decision.revision_asked` wakes the
  card's own assignment first, on a matter he holds too; its agent answers with a card that `revises` it.
- Cards never block one another: an agent keeps one pending card per matter, any number across matters.
- The fold: a matter's open assignment moves to its agent; an agent left with nothing open ends.
- A matter he moved (`hand_over`) stays put (`pinnedAssignmentsOf`); a move whose new holder never begins is rolled back.
- A matter's coding step (6c): an agent on any runtime whose folder is one of his repos works in its own
  worktree (`codingFolderOf`, `agent-service/assignments/coding-worktree.ts`), never his checkout; a Claude or Codex session begun elsewhere
  starts fresh there (#2111); made failing, the session does not start. pi starts
  no run whose route may keep data (`zdr`, `data_collection: deny`; `pi-runtime.ts`). T3 Code is never needed.
- His T3 seat (`desk.t3Seat`, `agent-service/t3/t3-thread.ts`): only while set, and never a second Life's, the worker on a matter's coding step in one of
  his repos may hand its edits to one T3 thread per assignment (`send_coding_brief_to_t3`), never a runtime of Life's (T3 spawns its own
  agent: no agent tool server, no send guard). The agent service follows it by reading (`t3_thread.changed`, facts only), sends at most once
  per turn and never while it runs or he holds the matter; his typing there (T3's store, `createdBy`, read-only; never
  the text) is his take, and his hand-back in Life resumes the same thread.
- Life work (`desk.lifeWork`, `agent-service/t3/life-work.ts`): only while set, and never a second Life's, the main
  session, on his words reporting a bug in Life or asking a feature of it, sends them to one of his two T3 threads
  working on Life's code (`delegate_life_change_to_t3`: `ui` for look and screens only, else `core`), once per ask; so does the
  caretaker, for a complaint whose cause is in Life's code. Life sends once: one row per ask (`life_work_handoff`, so a turn re-run after a restart never sends it again), no wake; on his yes (`notify_when_life_change_is_live`, the main session's on his words) it tells him once it is live, by what the running code and the phone's build carry (`life-work-shipped.json`), never by reading T3 or GitHub; he follows it in T3.
- An agent changes a project's repo only on a card he approved, never writes its notes there, and never starts a
  session of its own.
- The night, the watcher, the connector and recorded content never start an agent.
- Life gives an agent a brief, the agent tool server and the send guard, nothing else (on pi also the connector's reads through the agent tool server,
  `pi-subagent.ts`, `web_search`). The rest is its runtime's permissions and his rules.
- An agent of his own Life is one of his sessions in full (`readLoginEnv`, `permissionMode: "bypassPermissions"` on Claude, `approvalPolicy: "never"` + `sandbox: "danger-full-access"` on Codex), held back only
  by the send guard (`agent-service/runtimes/send-guard.ts`, `claude-query-options.ts`'s `hooks.PreToolUse`, `codex-app-runtime.ts`'s startup `-c hooks=...` + `readCodexHooksTrust`, `pi-extension.ts`): no send outside a card's draft,
  none of his connector's writes (`CONNECTOR_WRITES`) but at the `desk` agent tool server. No agent starts without it.
  A `bun life` command that writes as him (like `ask`) gets its own refusal there, beside its connector twin.
- The wake rule (when an assignment wakes and why, what holds it, the wait contract) is one file of rules over the
  agent service's store and the settle preference (it reads them, never writes), `agent-service/wakes/wake-rule.ts`, its own fallow zone
  below the turns; it reads in three places (`isHoldingHisWords`'s query, `readIsHeld`, `assignmentWakeOf`'s settle
  preference); `wakes/wake-due.ts` starts the turns it says are due,
  `wakes/agent-service-polls.ts` queues what the polls read, and the tick (`agent-service/agent-service-cycle.ts`) is a table of its phases, each naming the phases it runs after (`TICK_PHASES`; `agent-service-cycle.test.ts` checks the order).
- `agent-service/runtimes/` is the layer every runtime shares (the contract, `sessionRuntime`, the send guard, the agent tool server's keys,
  the runtime fallback), with one folder per runtime below it: `claude/`, `codex/`, `pi/`. `agent-service/moves/` is where an
  agent or its session changes where it runs (`agent-moves.ts`, what its new holder is told `moved-lines.ts`, `continue-on-mac.ts`).
- An assignment's lifecycle (register, open, re-point, wait, notes, close) is `agent-service/assignments/assignment-writes.ts`;
  a fresh session's packet and an agent's rules are `assignments/agent-packet.ts`; the standing roles `role-agents.ts`.
- The agent service's folders, bottom up, each importing only those before it (fallow's zones; tests and `test-support/` sit
  above them all): `runtimes/contract.ts`, `store/`, `wakes/wake-rule.ts`, `runtimes/`, `t3/`, `owner-requests/`,
  `assignments/`, `agent-turns/`, `moves/`, `wakes/`, `caretaker/`, `main-session/`, `registered-agent-tools/`, then the top level.
  An upward import fails fallow: move the code down, never allow the edge.
- A second Life's agent (`isOwnLife` false) gets its agent tool server alone: none of his settings, tools or environment
  (`claude-query-options.ts`, `codex-app-runtime.ts`, `pi-runtime.ts`), never in his Claude or Codex app; a Codex one runs in Life's own Codex home.
  A frozen copy's agent (a question case's, `isSecondLifeReading`) also gets the connector's reads of that copy.
- The brief's one gate: nothing outward in his name without his yes on the exact thing, asked as a decision. No plan
  card: an agent asks only what is his, and may `set_assignment_wake_conditions` with none, or `finish_assignment` with none when nothing remains open
  (when it completes the work on a matter that still has open steps, it asks a short closing card with `ends`;
  `agent-service/assignments/first-turns.ts`). On his own Life, when a sign-in needs a password it does not hold and it has
  access to that account's mailbox, it may use the forgot-password or email-code flow and save the new password in
  1Password (his ruling of 9 Dec 2026). Full local autonomy is the default on his own Life: pick out each concrete ask
  from incoming events, do all local prep (finding assets, filling, writing, signing on this Mac), and hand him the
  finished draft on a card rather than the chore (his ruling of 9 Dec 2026). An agent service brief edit that grants agents a new power lands with its
  `agent-service.md`/`SECURITY.md` line and the owner's dated ruling in the same PR.
- A handed-out assignment that neither asked nor waits in two hours closes (`isFirstRequestOrWaitOverdue`). A turn holding the main
  session's question ends only once it read his words (`main_question`).
- The caretaker says nothing technical, fixes memory itself with `correct_memory` (`said` from the
  complaint, `complaintWordsIn`), and sends a fault in Life's code only as an anonymized card mailed to
  `DEVELOPER_CONTACT` on his Send; on his own Life with Life work set, that fault goes to his Life work threads
  instead (`delegate_life_change_to_t3` on the complaint's words, `caretakerBriefOf`). It also wakes on a paused import (`import.paused`, `receivePausedImports`): an
  export Life cannot read yet, its shape report (no words) offered as a mail to the developer; the import resumes by
  itself after an update.
- The main session (`agent-service/main-session/main-session.ts`, one at most) wakes only on his words, never the clock, an
  event or the hand-out; low-confidence words run no turn. His words are its prompt as he sent them (a fresh
  session's opens with his last exchanges, as data). It stays small and quick (glossary, "main session"; on Codex `MAIN_SESSION_CODEX` in its own config home with only login and sessions linked): on Claude and pi,
  never give it his connectors, global instruction files, skills, or (on Claude) his own Claude settings, plugins and hooks back (`settingSources: []`; only shell, read and web tools: `MAIN_SESSION_TOOLS` on Claude, `bash`/`read`/`web_fetch`/`web_search` + `LIFE_PI_MAIN` (no `subagent`) on pi; the web for a public fact he asks, his word of 8 Dec 2026); a session past a quarter of an agent's window and quiet 10 minutes is compacted in the background (`compactMainSession`, from the tick; Claude's `/compact` runs in its own process, the only one without `disable-slash-commands`, so his words never run a command); one past half the window, or past a quarter and quiet over an hour with no compaction since, starts fresh; an ask during a compaction stops it and starts fresh, never waits.
  Its agent tool server's extra writers (`SECURITY.md`, "Agents"; also `read_assignment`) are no other
  agent's, but the caretaker's `correct_memory` and `delegate_life_change_to_t3`.
- **A wake for a busy agent steers its running turn; it never queues** (his ruling), on every runtime, main
  session and workers alike. The main session: every ask while its turn opens or runs, written or spoken, however many,
  goes into it (`steeredOf`), its words then the turn's `said`; spoken words never set his phone (`isSpokenWords`). A
  worker (`steerRunningTurns`): its own assignment's waking events, his words included, handed to the turn (his words
  then refuse the `finish_assignment` and card calls of its next step, applied by that refusal through the agent tool server, `applyRefusal`: the
  same step by its runtime's `Run.step` (Claude's message id, pi's count), `ONE_STEP_MS` where none is named (Codex);
  never consumed unread at its end, nor when applied in the step it ended on); what is due on its other assignments (`assignmentWakeOf`,
  the clock's one wake rule) as facts, never handed, its agent tool server acts staying on this assignment. Only a runtime that
  refuses the steer leaves a wake for the next turn; never add a path that waits behind a running turn instead.
- Each such act takes `said` from his words of that ask (`hisWordsIn`): proof the words are his, not that the act
  matches them. `forward_owner_ask_to_agent` goes to one assignment, never routed by meaning. The send guard still applies.
- Its answer's blocks are checked as they close and dropped when wrong (`wire/answer-blocks.ts`).
- An agent's state lives in `desk.sqlite`, never `memory/`; an assignment's notes are a file in `desk.agentsRepo`.
- A first turn that never began closes its assignment (`why_not_started`), never retried; one cut by a restart is due
  again (`endTurnsCutByRestart`). An agent ends with its last open assignment.
- An agent is known by its pairing or its agent tool server key, never by what it says. Nothing branches on an agent's name.

## Matters' workers and wakes (#2443, the owner's yes of 6 Dec 2026)

- Registered agents are runtime profiles (runtime, model, permissions, brief): no project, no role but the
  standing `main` and `caretaker`, no fold. A matter step's need picks its worker (`selectWorkerOf`: his pick; a coding
  step, a coding-capable agent in a worktree of the repo; the matter's last active worker in that pool; else the
  default agent); the agent service keeps one `matter_work` row per
  matter (worker, session, lease, last result).
- `create_matter` on the agent tool server replaced `promote` and one-off projects: an agent opens a matter from his ask, goal
  his words verbatim (`said`); it never writes `truth/` and starts no agent.
- One wake loop (#2060): the agent service's own polls hear an assignment's wait (`filtersOf`, also read by `wakesOn` and
  `unreadLinesOf`; `routeOf` and `queue` make one wake of overlaps). `host/matters/matter-waits.ts` tests every open matter's
  watch: a narrow ending match closes by code; any other match emits one facts-only `matter.woke`, routed to the worker
  holding its live lease (`pollMatterWakes`, a match its wait already heard skipped) and offered otherwise; a watch's `until` (the model's: `set_assignment_wake_conditions` writes a watch with no deadline, `wait_until` is the one) wakes
  its leased worker, else is offered. `set_assignment_wake_conditions` writes or clears the matter's `watch`; finish and close clear it. `agent-service/wakes/close-over-matter-assignments.ts` wakes nothing: it only closes an
  assignment whose matter is over (`endAgentsOnOverMatters`); candidates by meaning are `matter-candidates.ts`'s.

## Every spoken ask ends with something he sees

his thread entry, one push that Life heard (replaced by its outcome, no words), then the answer or why
not. One over an hour old (`SPOKEN_ASK_FRESH`) or already received never runs (`askMainSession`, `spoken-and-told-asks.test.ts`).

## Sessions on his Mac

- Never resume a Claude session a live process holds: the wake waits (`isSessionOpen`, `claude-sessions.ts`). One
  session, one process. Life's own warm process (a kept session) is let go the moment another holds it.
- Each fresh Claude session is listed in his app's sidebar once (`listInApp`); the import starts no process.
- It comes to the front only on his "Continue on your Mac" (`agent-service/moves/continue-on-mac.ts`), guard loaded.
- A holder quiet 10 minutes when a wake is due (the main session: always) is ended (`takeBackIfLeft`).

## Hearing a conversation

The watcher and the agent service take a conversation's or call's words only once the voice server's own signals say they are complete
(`endedOnSilence`, `closed`; `recordingsOf`), never by a timing rule of Life's (`docs/operations.md`).
