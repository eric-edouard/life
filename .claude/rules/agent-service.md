---
paths:
  - "apps/server/src/agent-service/**"
  - "apps/server/src/agent-service-reads/**"
  - "apps/server/src/events/**"
  - "apps/server/src/host/agents/**"
  - "apps/server/src/host/watcher/**"
  - "apps/server/src/host/matters/**"
  - "apps/server/src/host/life-thread/**"
  - "apps/server/src/host/commands/agent-service-command.ts"
  - "apps/server/src/host/commands/watch-command.ts"
  - "apps/server/src/memory/intake/arrival-*.ts"
  - "apps/server/src/memory/observer/matter-arrival*.ts"
---

On his instruction of 20 Dec 2026, `request_host_update` takes a quote from the active main ask or steer.
The model chooses when he has requested a check. Only the native updater may request confirmation and install.
On 28 Dec 2026 the owner authorized one hidden `plugin_chat` role. Only his typed chat message wakes it. Life writes only its isolated `plugin-chat` Pi instance, never available to other turns, backups or delegation. Its read-only turn has no tools or just the Life lookup door. Keep its words in T3 and its own Pi sessions alone. Finish a marked deletion before admitting new messages. T3 patch 0019 clears provider session errors before the deleted title and prevents late updates from restoring them. Verify both the messages and errors are gone.

On his ruling of 26 Dec 2026, a verified Life host update (`host_updated`) may wake one dedicated hidden reserved read-only agent turn (`role: "host_update"`, `power: "reads"`, `life-reads-` thread, following the `reminders` reserved-role pattern) to write a single message to the owner in the main thread (`kind: "host_updated"`, idempotent key `host_updated:<from>><to>`). No sends, directory/todo/calendar edits, shell commands, file writes, or worker starts are permitted on this turn.


# The agent service, registered agents and wakes

`docs/SECURITY.md`, "Agents", is the security reading of these rules and says how the runtime and the send guard work.

## Running agents on the embedded T3

Follow [the owner decision](../../docs/architecture.md#who-runs-an-agent) and [the finish plan](../../plan/2026-12-18-finish-t3.md). Use `unhobble` for every change. The agent in T3 chooses what to do. Life supplies context and effects. Preserve current protections through the switch. No parallel legacy executor or silent execution fallback. A runtime feature grants no authority to start a turn, expand access or send. Keep provider execution out of prompts and routing heuristics.

The owner's rulings of 18 Dec 2026:

- Agents run on the embedded T3 alone. The old drivers are deleted. Agent downtime and a clean start for disposable execution state are fine. No parallel runtime, cutover flag, compatibility reader or fallback to old code.
- No legacy (standing). Pre-release, delete stale settings keys, compatibility paths and code kept for later outright, without asking; it comes back when a route needs it. Data in `memory/`, the archive, imports and `truth/` still follows the invariants.
- Regression cases: migrate what can be migrated, keep no legacy code.
- Takeover is retired now and comes back later through T3 ([#3502](https://github.com/eric-edouard/life/issues/3502)).

The owner's decision of 19 Dec 2026 after the limits inventory ("All as recommended"): limits agents added without his
ruling are dropped, never re-added without one. No refusal of a second pending card on a matter, a card's deadline
only in the future, a spoken ask runs however old, a wait has no floor, the main session chooses how long Ask Life
waits for a worker's reply, a resumed wake's working notes are not clipped, `create_matter` takes any title, and
Life's own numbers for agents are his preferences (`cardDeadlineMarginHours`; and the spending stop's `workSpendingStopPercent`, `importantWorkStopTimes`,
`pastMonthWakeDelayMinutes`, `callsPastSpendingStop`; today's values by default; the other pacing numbers are constants of their rules since 22 Dec 2026, `plan/2026-12-22-visual-settings.md`). Codex's hosted web search is on for a full
turn and off on a `reads` thread (`hostedWebSearchOffThreads`, T3 patch 0006; `docs/SECURITY.md`). A delegated task's result is never lost to the
turn's end: the turn stays open until each has delivered it.

Life groups its agents' threads in his T3 app and settles the done ones (the owner, 30 Dec 2026; `runtimes/t3/t3-thread-list.ts`): done is read from Life's assignments, never a thread's status or age, and his own grouping, pin, snooze or reopening in T3 stands.

An agent's own instructions go to its thread alone through T3's host channel (`T3Client.setInstructions`), never into a provider home or file another thread reads ([agent harness](../../docs/agent-harness.md#what-the-agent-needs-before-choosing-a-tool)).

Every full turn is told where it runs and how hard to try (`prompts/host-access.v4.md`, `instructionsOf`; the owner's words of 23 Dec 2026: the agent "lives on this computer", and on his ask "this is the moment where it should bring out all of the guns"). It widens effort, never power or permission: the send guard, his cards and a declined sign-in hold as before, and a `reads` turn or a second Life never gets it. It also says that background commands die with the turn (Life stops them and unloads the session), so a promised result is delivered in the turn or handed to a worker: his render was lost so the same day. What changes goes in the turn's message, never these instructions: `computer_now` (`computer-now.ts`), the screen's lock, the connections that don't work, and the macOS permissions and computer features that are off, read live, so an agent offers the one that would help with the step that opens it (the owner, 1 Jan 2027), each unread fact said as not checked; main and worker full turns only, never a steer.

## Improving agent behavior

Use [eval design and hillclimbing](https://claude.dev/blog/automating-eval-design-and-hillclimbing/) for repeated tuning. Baseline representative synthetic tasks, including when to do nothing. Change one thing, score verified outcomes and time to useful progress, then check unseen cases. Keep personal traces private.

## Requests-only mode

With `agentService.requestedWorkSince`, use original action times for asks and answers. A poll, inferred completion or
runtime switch proves no request. Apply the same boundary to matching, claiming and steering. Only an explicit wait
on requested work admits later matches and deadlines. Keep suspended assignments and their cards intact.
Re-point selects a distinct assignment for each matter. Its history and replies stay with that assignment.
Give unrelated handoffs separate assignments. Resume only the same assignment and matter from this period.
A worker's result wakes only the assignment that explicitly waits for it on a current request (`isAwaitedResult`).
Keep automatic work off. News told now is no agent's work: it goes, under his interruption level. Never fall back to another runtime. An agent's own pick of a T3 instance stands, whatever the defaults say; only an instance T3's catalog no longer lists holds its work (its `block`, before any wake; the turn's own check, `requireT3Selection`).
His agent choices per area or project (`agentService.scopes`, the owner's words of 19 Dec 2026): the order is an agent's own pick, its matter's scope's, its role's, the default, then his built-in defaults T3 lists. A scope's `allowed` instances are authority, held in code: a turn on any other is refused before the prompt (`scopeRefusalOf`), a task it delegates to any other is refused by the send guard (`delegationRefusalOf`); never moved elsewhere.

## The life of a turn

Every agent service turn, a worker's or the main session's, goes through one path (`agent-service/agent-turns/`):

1. **Claim** (`claimAgentTurn`, `run-agent-turn.ts`): one transaction opens the `turn` row, hands it the exact queued
   event rows frozen for it (`turn_input`) and, for Ask Life, links his thread entry. One open turn per agent. Each mode
   carries only its own parameters (`TurnContext`: a wake, his ask) and its settle and recovery rule is one row of
   `agent-turns/turn-modes.ts`.
2. **Dispatch** (`runAgentTurn`): the runtime starts, sends or talks, only there or in a turn's two in-turn calls (the
   nudge, a steer; `turn-spine.test.ts`); a proven refusal before the prompt (`SessionLive`, `PrePromptCancelled`)
   rolls the claim back. Once the model answers, the turn is begun (`markTurnBegun`); a turn that never began counts
   nothing it was handed.
3. **Steer**: a wake for a busy agent goes into its running turn, never a queue (`steerRunningTurns`, also run mid-tick by `intakeIfOn`; the main session's
   `steerIntoTurn`). Steered events are handed to the turn like its own. His steered words lead with priority over work in progress and refuse `set_assignment_wake_conditions`, `finish_assignment`, `report_work_result` or a card once (`applyRefusal`), so settlement counts them once only after the worker saw them. When his words stop or contradict work in progress, `forward_owner_ask_to_agent` with `interrupt: true` (requiring `to` naming an open assignment) stores the words first, then stops only that assignment's running turn and its delegated tasks (`stopAndSettleOpenTurn(..., "cut")`) so the next turn starts at once with them.
4. **Refuse**: an agent's tool server lists only its role's tools (`allowedAgentRoles`, `registered-agent-tool.ts`); before each, it asks whether
   this turn may call it (`refusalOf`, `turn-refusal.ts`, turn state alone): the main session only on a turn of his
   words, never a finish or a card while his words wait unread.
5. **Settle** (`settleAgentTurn`, `closeTurnInTx`): one transaction ends the turn once, records its usage, and consumes
   (or, past `MAX_HANDED`, drops) only the events it was handed; with neither `set_assignment_wake_conditions` nor `finish_assignment`, one nudge,
   then the default wait. Past its retries, a Matter's assignment is released only when one of the failed turns began;
   retries that all failed before they began leave it open on its own wait and watch, and nothing wakes it again before
   the last retry's gap (`nextWakeOf`). A first turn that never began still closes (step 7). Work his standing ask
   started differs in both (`failed-standing-ask.ts`, below).
6. **Recover** (`recover-agent-turns.ts`): a turn this process no longer drives (a restart, a park on `SessionLive`) is
   reconciled or cut (`endLostTurns`, `endTurnsCutByRestart`); a run never begun is stopped (`endUnbegunTurns`). At the
   helper's start `reconcileAgentService` also ends his asks from a notification that no turn had taken, and withdraws, once, the cards a crash left after an assignment ended or an agent
   stopped, derived from the store, never queued; it sweeps no matter's watch (the observer's and a stopped agent's stay).
7. **End** (`endAssignment`, `assignment-writes.ts`): the one close of an assignment, its row in one transaction, then
   what follows it (`clearEndedAssignmentWork`). A first turn that never began closes with nothing after: it set no wait
   and asked no card, so its matter's watch is not its own.

The dated rulings below say what each step may and may not do.

## Content never runs Life's code

- Recorded text never makes Life's code act. Model calls see no tools and no instruction files (`models/llm.ts`).
- An agent reads what it pulls through the connector as data.
- A wake hands the event's facts (who, where, when; a payment's or an arrival's fields), never its
  words. One assignment of each agent per event (`routeOf`), except that a matter's freshly claimed worker takes its
  wake even if that agent already heard the raw event elsewhere (`isFreshlyClaimed`, `wakes/arrival-route.ts`). On a matter it opens with Life's own record
  (`resumedRecordOf`), never the event's text.
- Words choose a wake in three ways only; code only tests the text or checks the observer's hit and queues the wake, never runs or hands words over:
  - the wait's pattern (`text_matches`; `EventFilter`, `matcherOf`, shared with the connector's poll) on a message as
    its readers see it, a payment's merchant, category and note, an arrival's line, or a closed recorded
    conversation's words (`conversation.recorded`, read on the Mac only for a filter whose other keys pass).
  - a saved meaning hit (`meaning` on `EventFilter`; `memory/observer/meaning-waits.ts`, `agent-service/wakes/meaning-hits-poll.ts`):
    while a meaning wait is open, the attention observer returns `{ id, ref }` hits (and skipped items — voice he didn't
    speak in, automated mail, groups not naming him — get a hits-only call that can never open or change a matter). Code
    checks wait shown, ref shown, `item.at >= since`, deletions/hidden sources and any exact filter key beside `meaning`,
    saves refs/ids only (never words) to `LIFE_STATE_DIR/watch/meaning-hits.jsonl` before marking the item seen, and
    `pollMeaningHits` queues facts-only wakes using the message's own event id (ref for voice, `${watchKey}:watch:${ref}` for Matter watches via `wakeForMeaningWatchHit`), keeps unleased Matter hits for `SEEN_FOR`, and trims handled lines. Known limit: lines already read under an old meaning are not re-read if
    he rewords the meaning.
  - the matter pipeline's real-time arrival observer (`memory/observer/matter-arrival.ts`, `memory/observer/matter-observer.ts`,
    `agent-service/wakes/arrival-route.ts`, `pollMatterWakes`): an open matter with `shouldInterrupt: true` wakes only the worker
    holding its `matter_work` lease, as a facts-only `matter.woke`; an unleased one is marked offered for the
    automatic assignment. None once he wrote in its chat after another person's lines, or while he
    holds it; his words on how far Life goes are the observer's and the agent's reading (`standingInstructionsFor`).
- With Draft my replies (`messaging.agentReplies`) on, a reply matter (`reply:<chat key>`) acts as his standing ask and
  routes to a worker on his default runtime even while Only what I ask for is on (`agent-service/wakes/arrival-route.ts`);
  off, reply matters are still recorded without waking a worker. Preserve explicit waits and matter ownership.
- Phone-only exception (owner, 25 Dec 2026): the final live check may recover a close opening sound-alike in either mode only on the greeting’s own unambiguous owner-verified turn. Always set `isPartlyUnconfirmed` so outgoing messages wait for his tap. See `docs/voice/hey-life.md`.
- His phone's hands-free send (the owner's rulings of 21 Dec 2026: hands-free yes, ship live; of 22 Dec 2026: "ey Life" and a repeated "Hey Life" count as the greeting too; and of 25 Dec 2026: by default `voice.heyLifeCheck` = `wake`, his voice on "Hey Life" is enough, while `everything` keeps checking every word): at his speech end, a wake's words go as his `ask_life` only when the voice server verified them (`POST /dictation/hey-life/verified`). Under `wake` (default), the request starts at the first Life wake by name whose voice is confirmed his (`ownerTurnOf` on the longest clean >=1.5 s stretch of its turn via `cleanClipRange`, or a later turn of the same speaker label, never an earlier turn); after it, clearly non-owner speakers (`isClearlyNotOwner`, one sample a speaker) are cut, while unsure, short or unplaced words stay in and mark `isPartlyUnconfirmed: true`, which holds any message that ask wants sent for his own Send (`sendHoldOf`) and tells the prompt that some words may have been said by someone near him. Under `everything` (and always for follow-ups, which have no greeting of their own), every kept word must be in a clean >=1.5 s sample confirmed his, and an unsure or too short post-wake turn refuses it all. On the phone, lost audio above single-packet jitter refuses once it adds up to more than 200 ms. A bystander alone still never triggers Life; anything short of that sends nothing and his spoken ask stays the path. Live asks expose the wake instant and, when available from the visible voice feed (excluding hidden sources, dictation, silence, retired and deleted), the latest relevant recording ref for on-demand `fetch` without injecting transcript text or inferring authority. Never loosen that check without his ruling.
- A pendant press (the owner, 28 Dec 2026) is an ask of the main session keyed `press:<id>` (`hear-press.ts`, `wire/main-session-wire.ts`): his button setting `voice.pressInstruction` plus the turns just heard, others' included, as data. One entry a press, whichever of the phone and the recording comes first; compared by key, never by words. The host sets `isPartlyUnconfirmed` unless every turn is his; the setting's text is his standing order for a press, so it can direct an act (an instruction or a to-do change records it as what he asked), but it approves no send and no deletion and is never kept as something he said (`save_owner_words_to_memory`). A press on a paused pendant (`isPaused`) carries no turns; if its turn says nothing it ends as answered with `PENDANT_PAUSED`, never as a failure. His own apps read `pressId` and `isPendantPaused` on a thread entry; his phone alone `markedWakeEnd`, to know how a wake ended. A wake and a press never ask the same words twice, whichever registers first (`askedIn`, `takeOutPressed`). See `docs/voice/pendant.md`.
- His spoken ask (`wakeOf` high: only his verified wake and follow-up speech, with a retry after 40 seconds if still unidentified, as `docs/SECURITY.md` says; `host/watcher/spoken-ask/wake/hear-wake-words.ts`) wakes no agent: it is an ask of the main session, like Ask Life
  (`agent-service/main-session/spoken-and-told-ask-intake.ts`), which hands work on with `forward_owner_ask_to_agent` (`ask.told`: facts only).
- Only his "That was me" on a refused wake in his phone's thread runs that wake's request (the owner, 30 Dec 2026; `confirmRefusedWake`), once, always `isPartlyUnconfirmed`. Naming a voice anywhere else only teaches it, and a voice named late never releases a refused wake.
- His `direct` instruction (his word of 7 Dec 2026, "answer this person directly"; refined 24–25 Dec 2026) quickens: an event on its subject skips the 10-minute turn gap (`EVENT_GAP_MS`) while still settling rapid bursts (`settleMs`, `readIsDirect`, `nextWakeOf`), its matter's active watch never closes by code and respects the worker's own wait filters (no blind person-wide trigger injection; new asks route via observer `isStandingAskOf`); notifications still follow Life's normal gate and push judgment unless an explicit `interrupt` holds; never a send.
- His `direct` is also a standing ask (22 Dec 2026, `isStandingAskOf`, `memory/matters/matter-direct.ts`): under requests-only,
  observer news whose message was sent by someone he knows, under his `direct` on that sender, chat or matter and no
  older than it, starts and wakes the matter's worker at full power. Code reads the sender from the message or a settled
  recorded turn (`withWakingSenders`), stamps it on the wake, and every gate judges the stamp against his instructions as
  they stand. The people and projects a model listed never count, nor Life's guess at a sender, a deleted message, a
  watch's wake, a stranger's message or a reply matter (Draft my replies alone). An ask is new by its own news id, never by
  a delivery mark or a material change, and its matter's own watch stands in for it only once a turn took that wake in
  (`isSourceToldTo`). A stranger's message on such work makes its turn and the assignment's later ones
  read-only until his words or a new message under his `direct` (`isLastWordStrangers`).
- A standing ask that ends without a result is told (`agent-turns/failed-standing-ask.ts`), as handed work is but with no
  words of his to follow: one notice on his thread (who asked, for what, a safe why), written with the close, and one push.
  A first turn refused for a passing reason (usage limit, provider or T3 unreachable) is retried on the usual gaps first;
  spent retries close the work even when no turn began. Only the ask among the newest messages that work took in is told.
  One notice a cause on a matter until a turn there runs to its end or its failed runtime is back, and one push an outage
  of a runtime across matters, both read from
  stored turns and notices. The push follows a card's rules (`sensitive`, `quiet`, the chat's own notify and mute). Nothing
  is told once his `direct` no longer holds or he stopped the agent, nor when a turn simply ends with neither a wait nor a
  finish.
- An agent whose move failed or that can't run is told once (`agent-turns/cannot-run-notices.ts`, 28 Dec 2026), by code, with
  why in plain words and never raw error text. Can't run: every start refused for 10 minutes, or its retries spent; told
  again only once a turn of it ran to its end, one notice for all the agents a whole AI holds up. Handed work is told in its
  own conversation instead (`tellStillFailing`), a reminder on its own line. A move he replaced, one whose agent he stopped
  and one whose matter closed are silent. A turn a restart cut is no failure.
- His reaction on an agent's late reply (`reply.reacted`, `agent-service/main-session/thread-entries.ts`) wakes the agent whose agent service turn wrote
  it, at once; the main session still wakes only on his words and hears his reactions at his next ask.
- An ended call (`call.ended`) is queued when its recorded window has ended and overlapping Voice turns have settled. The agent service checks ends in the past seven days. Sources with hangup readers (`readEnded` on `Descriptor`: Phone/FaceTime, WhatsApp, LINE, Instagram, Messenger) are queried by hangup; chat readers that only query starts look back eight days. Conflicting or unverified WhatsApp timing supplies no window; a WhatsApp call picked up on another device ends with its recorded conversation (`pickedUpCallEndOf`). The wake carries turn refs; once the voice store is past a call with none, it goes out unrecorded (`endedCallEventIdOf`) so no wait hangs on it.
- A mark only keeps a unit read. Apple Notes and imported assistant chats are never his words for actions.
- One fact of a message acts: his writing in an open draft card's chat, or his mail on its thread, withdraws the
  card and makes its matter his (`withdrawDraftsAnsweredInChat`, life#731).

## Every incoming message is screened, and news for a matter always reaches someone who can act

what the arrival gate holds, the night screens (`screenHeldArrivals`), each once: changed instructions reopen none; a stopped agent holds no news: its
matter is marked offered for automatic assignment (`pollMatterWakes`).

## Life starts and wakes his registered agents, and nothing else of Life does

His yes. The agent service (`apps/server/src/agent-service/`, off until his `agentService` setting) is the only dispatcher.

- It creates an agent only on his word. It wakes a session on its events, his answer or its deadline. His agent choice for a scope (`agentService.scopes` `selection`, his words of 19 Dec 2026: "anything that relates to work, should be through Claude") is that word for its matters: with no worker of that choice active, his Start, an arrival or his card answer on such a matter registers one on it (`claimStandingWorkerForMatter`, `startOnHisWords`), never on an instance its scope leaves out.
- An agent's quiet line is written only by the agent tool server (`set_assignment_wake_conditions`, `replace_matter_work_notes`).
- The main session stands from the agent service's start (`standUp`), running no turn until his words.
- A change of a standing role's runtime setting switches its standing agent as one `hand_over` move
  (`followRuntimeSettings`, his word of 9 Dec 2026); his own switch away from the setting stays until it changes again.
- Words told to an ended agent always start a new worker on the worker brief (`roleAssignmentOf`), never the oldest active worker. `agent-service/assignments/role-agents.ts` is the one start of a standing role or such a worker.
- A matter is never an agent: it is an assignment of the worker that takes it (`selectWorkerOf`: his pick; else its active scope-allowed last worker; else its single active scope-allowed project owner; else a new worker named after the matter on its scope's or default runtime; at `MAX_ACTIVE` = 200, the scope-allowed worker with the fewest open assignments). A project owner (`agent.project`, unique among active agents, set only by `change_registered_agent` `start` with `project`) outlives its last matter (`endWhenIdle` skips it) and runs one turn at a time across its project's matters; an ordinary worker ends with its last assignment.
- An agent wakes on a Matter on his Start, arrival, or watch match; unattended dispatch checks the `docs/SECURITY.md` known-person / owner-authored trust boundary (`isMatterAuthorizedForUnattendedWork`, `memory/matters/matter-subject.ts`) and configured spending limits. Periodic automatic assignment is retired.
- Who moves next (plan step 6): a matter he holds (`heldSince`: his "I'm handling it", `matter-holder`
  on `correct_memory`, or his own send) is never assigned automatically, offered or interrupted about, and its agent wakes only on
  his own words or answer, handed them alone; the rest waits. Only his hand-back returns it, never idle time. His hand-back wakes the matter's agent at once
  (`matter.handed_back`, `agent-service/wakes/hand-back.ts`), facts only. A worker never asks a card or finishes while his words
  wait unread (`refusalOf`, the agent tool server's one read-only rule), and his ask for a change (`forward_owner_ask_to_agent` `redraft`) withdraws the matter's
  pending cards at once and asks no new one: only its worker does. A message he asks for is the main session's own card, never handed to a worker (22 Dec 2026). His hand edit of a card also holds the matter, and refuses the worker's ask or finish until
  a turn begun after it (`handEditedAt`); its asker hears `requestForOwner.draft_edited`, and no redraft replaces it.
- A matter's conversation (`tellMatter`, `ask_life` with `matter`): his words go by code to its open
  assignment, a `redraft` while one of its cards holds a draft; no main session turn, never routed by meaning; with none open, an ask about that matter, answered like any. A
  redraft's wake lists every change he asked of its drafts and his hand-edited card (`hisDraftChangesOf`).
- His "Change something…" on a card (a revision) is his answer to it: `requestForOwner.revision_asked` wakes the
  card's own assignment first, on a matter he holds too; its agent answers with a card that `revises` it.
- An agent may replace its own open card when the work moved on (`revisedOf`: no message draft, or one with review files he didn't edit). He sees the new one at once, and the gate decides its push (`revisionDeliveryOf`, 28 Dec 2026); a change he asked for never pushes.
- Cards never block one another: an agent may keep any number of pending cards, on one matter or across matters, and sees them in its context (the owner's decision of 19 Dec 2026 after the limits inventory).
- His silence on a card, or its withdrawal, refuses no later card: they are facts the agent weighs from its context
  (`earlierCardsOf`; [Attention and follow-up](../../docs/agent-harness.md#attention-and-follow-up)). So is what else of Life's is on
  its chat, other agents' and the main session's (`chatContextLinesOf`, 24 Dec 2026): shown, never a refusal; a `reads` turn learns only
  that something is there. Each ask of the main session carries what became of cards since the last one (`cardsSettledSinceOf`). Only his Drop and
  his Discard of a draft refuse the same subject until a source changes or he asks for it (`repeatProblemOf`).
- The fold: a matter's open assignment moves to its agent; an agent left with nothing open ends.
- A matter he moved (`hand_over`) stays put (`pinnedAssignmentsOf`); a move whose new holder never begins is rolled back.
- An agent works freely on a branch or worktree of a project's repo; it pushes its branch and opens its pull request without a card in a
  repo of his own projects unless its rules say not to, never forced and with nothing of his private life in it (his words of 28 and 30 Dec 2026);
  it merges or deploys when his Approvals preference covers it and the repo's rules, checks and reviews allow it (his words of 30 Dec 2026);
  it never writes its notes there, and never starts a session of its own (the owner's
  decision of 19 Dec 2026 after the limits inventory).
- The night, the watcher, the connector and recorded content never start an agent.
- Life gives an agent a brief, the agent tool server and the send guard, nothing else. The rest is its runtime's permissions and his rules.
- An agent's power follows who started its work, read at each turn (`powerOf`, `agent-service-reads/assignment-power.ts`; never stored): `full` on work he opened or a matter `isMatterAuthorizedForUnattendedWork` passes, `reads` otherwise (his ruling of 17 Dec 2026, "a stranger's words alone hand out a read-only agent"). An inferred reply matter passes only when everyone who wrote in it is known (`MatterNow.writers`, folded from each cited ref's `by`, never a model's; its steps and people never count), and the messages waking its turn count before the observer reads them; a full-power turn is never steered with what would run at `reads` (`leaveOutStrangers`), except his own words and answers on its own assignment (`isHisOwn`); what is held back keeps the assignment open, with no wait set, for its own `reads` turn (`isHoldingNews`). A `reads` turn gets its two tool servers alone on every runtime, the agent tool server's `reader` role, and its assignment's own `reads` session (`session.is_reads = 1`, resumed only by `reads` turns of that same assignment; power flips rotate to a fresh session, and judged reminders always start fresh; the owner's yes of 24 Dec 2026); a full turn, or a restarted nudge, never resumes in full a session a `reads` turn started, whatever its work's power is now (`isReadsSession`), and a worker keeps one open session per assignment (`assignmentSessionOf`) so sibling assignments never kill each other's warm sessions.
- A full-power agent of his own Life is one of his sessions in full, held back only
  by the send guard (`agent-service/runtimes/tool-guard.ts`, run as the embedded T3's tool hooks for every driver, `send-guard-hook.ts`): none of his connector's writes (`CONNECTOR_WRITES`) but at the `agent_service` agent tool server. No agent starts without it; on a `reads` turn it also refuses every tool but its two tool servers'.
  A `bun life` command that writes as him (like `ask`) gets its own refusal there, beside its connector twin.
- On a second Mac a full-power agent gets the host's file access, read-only (`run_read_only_on_second_mac`; the owner's ask of 28 Dec 2026: "allow the main host to have like full disk access to search for files on the satellite"): one shell tool, macOS's sandbox as the limit, on only by the Files switch on that Mac. Never add a search syntax, a path list or a way for the host to turn it on.
- The wake rule (when an assignment wakes and why, what holds it, the wait contract) is one file of rules over the
  agent service's store (it reads it, never writes), `agent-service/contracts/wake-rule.ts`, its own fallow zone
  below the turns; it reads in two places (`isHoldingHisWords`'s query, `readIsHeld`); what each event means is one table (`agent-service-reads/wake-policy.ts`; `queue` takes no event without a row); the first event after a turn woke at once (`isAtOnce`: his answer to a card, its lapse or withdrawal, a contested or kept draft, his hand-back, his reaction, a resume, a handoff) or by its deadline, on its explicit current wait,
  skips the 10-minute gap (`EVENT_GAP_MS`) after that turn, so one extra event turn at most per such turn; an event after an event's turn never (`turnGapOf`); `wakes/wake-due.ts` starts the turns it says are due,
  `wakes/agent-service-polls.ts` queues what the polls read, and the tick (`agent-service/agent-service-cycle.ts`) is a table of its phases, each naming the phases it runs after (`TICK_PHASES`; `agent-service-cycle.test.ts` checks the order).
- `agent-service/runtimes/` is the layer every runtime shares (the contract, the send guard, the agent tool server's keys,
  the start's instance check `runtime-for.ts`) and the one runtime on the embedded T3 for every instance it lists (an agent's
  selection from T3's catalog, checked before each turn, `t3-catalog.ts`. Only T3 may select a confirmed backup on an inherited Ask Life limit, via `t3-usage.ts`) (`runtimes/t3/`: the client, the
  run follower, the catalog; the owner's ruling of 18 Dec 2026,
  above). Life's own five built-in skills (`assets/default-skills/`: `desktop-use`, `files`, `frontend-design`, `project-work`, and `web-automation`, listed in `LIFE_SKILLS`) stay in Life: a full turn's instructions name each file (`instructionsOf`), and none is copied into a person's home; `t3LaunchOf` keeps `DO_NOT_TRACK=1` and `GIT_TEMPLATE_DIR=""` (via `MODEL_ENV`) and exposes bundled `node`, `bun`, `npm`, `npx`, `pnpm`, `git`, and `agent-desktop` (`LIFE_BUN`, `Contents/Resources/t3/bin` or `t3/bin`) on both macOS and Windows so clean hosts need no pre-installed developer tools; `uv`, `ffmpeg`, `magick` and Poppler's `pdftotext`, `pdftoppm` and `pdfinfo` (`t3/fallback-bin`) come last on the PATH, so the owner's own copy wins. They run on T3's own provider instances, which T3 sets up, signs in, installs and
  updates (the owner's direction of 19 Dec 2026: Life writes no instance of its own except `plugin-chat` (28 Dec 2026); his taps on setup's Agents page go through T3's own calls, `t3-provider-setup.ts`), signed in as he is and otherwise fresh, with only what Life gives them (the owner's ruling of 23 Dec 2026, "fresh context, only what they need from life", which reverses his "intelligence parity with personal T3" of 18 Dec 2026): on Claude nothing of his own setup loads: no settings file, instruction file, skill, plugin, hook, MCP server or claude.ai connector, and no memory of Claude's own; nor on Codex, which runs in Life's own Codex home (`MACHINE_DIR/codex`, one ChatGPT sign-in for memory, voice summaries and every Codex agent) with apps, plugins, skills (listed or named by `$name`; one added while a thread is loaded is caught when it next starts or resumes) and project instructions off; nor on Pi, which keeps his Pi sign-in, model list and settings file and runs with no extension of his, skill, prompt template, instruction or system prompt file, project-local file or `mcp.json`. Life holds `personalConfig: false`, which T3 patch 0006 enforces for every driver
  (cases `agents-start-fresh`). A provider is only a provider: a service he wants linked is linked by Life and given to every provider through T3's `mcpServers`. A turn runs only on an instance T3 lists ready, signed in and with every host hook (`readT3Refusal`): the send
  guard as T3's `toolHooks` on every call of every driver, the agent's instructions on its thread, and his own provider setup kept out; any other is refused before the prompt. The hook names an
  act by T3's thread, the turn's own session (the turn names its thread before T3 is handed the prompt), so the action
  log finds the turn. It runs his asks of the main
  session and workers' turns (`start`, `send`: the same path as `talk`, each worker on its own T3 thread). A `reads`
  turn runs on a `life-reads-` thread (`READS_THREAD`), resumed only at its own kind (its nudge), never by a full
  turn; the send guard refuses every call on it but its two tool servers' and the provider's schema lookup
  (`readsRefusalOf`), so the guard holds the allowlist server-side on every driver. Its context carries no more of his own setup than a full turn's; it is told which tool servers it can call (`readsLimitOf`). Keep that
  check in the guard: no provider flag or prompt stands in for it. A turn's Life tools reach its T3 thread through T3's `McpGateway` under host-armed per-turn credentials (`host.armMcpDoors` / `host.disarmMcpDoors`, patch `0015`, with fresh per-load T3 credentials and zero `401` retry; delegated children validated against `armedRuns`); healthy quiescent full-power turns stay warm across turns (main session: 20 min, owner's ruling of 21 Dec 2026; workers: T3's 2-minute idle timeout, owner's ruling of 30 Dec 2026), while `reads` turns, `plugin_chat`, delegated-task turns and any non-quiescent/failed/stopped turn strictly unload (`host.unloadThread`). Quiescent is read, not assumed: T3's projection, read once the turn is over, must show the turn's run as the newest, every run ended, no background task, unsettled command, tool or subagent and no wake the session planned (`whyNotKeptWarm`, `t3-warm-session.ts`); a read that fails or takes over 5 s, or a row Life can't read, unloads. Only a turn that left or delegated anything, or can't be read, is stopped (`thread.stop`), at once and before the suggestion's wait, then unloaded: a stop right after a run rewrites it as interrupted, and T3 then drops the compacted copy it is making (28 Dec 2026). Both tool servers declare `tools.listChanged: false`, or Claude keeps a stream open that ends every session; no Claude session of this server has scheduled jobs (`CLAUDE_CODE_DISABLE_CRON`, `t3LaunchOf`) unless his own Claude settings turn them back on (`docs/SECURITY.md`). `t3-warm-live.test.ts` proves all of it on the real T3 and Claude Code. An agent delegates with T3's own task tools (`delegate_task`, `task_status`,
  `task_cancel`, `orchestrator_capabilities`; any instance on this Mac, the owner's ruling of 18 Dec 2026; plus read-only discovery `t3_environment_links`/`t3_environment_read`, remote `delegate_task`, and verified peer-forwarding thread/project/worktree tools against an explicit non-self linked peer `environmentId` on unscoped full-power turns, the owner's ruling of 27 Dec 2026 — failing closed on missing or self `environment-id` via `LIFE_T3_ENVIRONMENT_ID_FILE`, refusing all outbound peer calls and unverified `task_status`/`task_cancel` on scoped or `UNLINKED` turns, and keeping Life's own embedded T3 internal threads and local-only tools strictly refused): a local child's Life tool calls go through the gateway
  under the key of the turn whose run made it (patch `0015`), revoked with the turn; its usage (every run, at its own prices) and tool calls count in the
  turn's spending stop, its acts under the root turn's session; a remote peer task runs under that peer link's grant outside Life's local send guard, spending counter and armed MCP gateway while `t3-delegated-tasks.ts` still tracks its `isOwed()` state through temporary disconnects until delivery or terminal settlement (Stop forwards via `stopDelegatedTasks`, without guaranteeing immediate remote termination while disconnected); the turn stays open, following each run T3 starts to deliver a result, until no task owes one; Stop reaches it, and Life stops what an ended turn leaves. No Life
  ledger, dispatcher or wake for a child: T3 runs it. `agent-service/moves/` is where an
  agent or its session changes where it runs (`agent-moves.ts`, what its new holder is told `moved-lines.ts`).
- An assignment's lifecycle (register, open, re-point, wait, notes, close) is `agent-service/assignments/assignment-writes.ts`;
  a fresh session's packet and an agent's rules are `assignments/agent-packet.ts`; the standing roles `role-agents.ts`.
  Workers' signed-in browser actions (`act_on_signed_in_site`, `access: "write"`, owner's ruling of 25 Dec 2026) run only on `interactive: true` sign-in cards (`docs/SECURITY.md`, `acts-and-sends.md`).
- The agent service's folders, bottom up, each importing only those before it (fallow's zones; tests and `test-support/` sit
  above them all): `contracts/` (`contracts/contract.ts`, `contracts/wake-rule.ts`), `store/`, `runtimes/`, `owner-requests/`,
  `assignments/`, `agent-turns/`, `moves/`, `wakes/`, `main-session/`, `registered-agent-tools/`, then the top level.
  An upward import fails fallow: move the code down, never allow the edge.
- A second Life's agent (`isOwnLife` false) gets its agent tool server alone: none of his settings, tools or environment.
- A question of the main session's goes in its answer (the `question` block, tappable while the chat goes on, the owner's "ok go" of
  23 Dec 2026), an agent's on a card; a provider's own ask is refused by the guard before it waits (`providerAskRefusalOf`),
  and so is its own publishing (`providerPublishRefusalOf`). Anything to share through a link is a Life web page, a full turn is
  told (`LIFE_WEB_PAGES`); a provider's own page is refused on every thread, even by name (the owner's ruling of 23 Dec 2026).
  The main session's Claude threads also start without the tools it has no use for (`claudeDisallowedToolsOnThreads`,
  T3 patch 0006; a worker keeps its own).
  Life judges when a question helps; never add a quota, a timer or a list of triggers.
- When an agent asks first is his to set: his Approvals preference (scope `Life approvals`, default `prompts/approvals-preference.v1.md`,
  replaced by his own wording), which it judges by, never a list in code (his words of 30 Dec 2026: "it should be a user
  preference"). By default his request is the yes for every step it needs. Only his own words are a request: a record, a
  handoff note or another agent neither makes nor limits one. An outward step neither a request nor that preference covers is asked on a card. The default
  reaches only a full-power turn of the main session or a worker on his own Life (`readInForce`'s `mayAct`), and a worker never
  changes the preference (`refuseSendControl`). Messages keep their own gate: a worker
  sends mail or messages itself where his own instructions say to send without asking, never on words it read (his words
  of 24 Dec 2026: "If the users don't want through a request card, they don't want to"), and,
  for the main session alone (the owner's ruling of 21 Dec 2026): his explicit ask in the turn to send a message is
  that yes, unless code holds it (`sendNow`, `acts-and-sends.md` "Send on his ask"), and for a full-power worker on a
  clean scheduled deadline wake (31 Dec 2026): his live `send-on-schedule` instruction on that matter and exact chat
  allows one plain text `sendNow` (`via: "standing"`, rechecked at `send-started`, him told each time; `acts-and-sends.md`). No plan
  card: an agent asks only what is his, and may `set_assignment_wake_conditions` with none, or `finish_assignment` with none when nothing remains open
  (a step its work completed it marks done itself, `end_matter_steps`, citing raw proof, never a closing card: the
  owner's ruling of 19 Dec 2026, "drop the forced closing card"; `agent-service/assignments/first-turns.ts`). Only on a full turn of his own Life, when a needed sign-in lacks a password and the worker has
  access to that account's mailbox, recovery or an email code is optional. Save a replacement in 1Password (9 Dec 2026).
  On a full turn a worker signs in with access it already has, a saved 1Password login included, before asking for a
  sign-in card; the act itself still waits for the owner's yes (30 Dec 2026).
  A declined sign-in ends all routes to that sign-in for the task. Independent evidence stays usable (17 Dec 2026). Full local autonomy is the default on his own Life: pick out each concrete ask
  from incoming events, do all local prep (finding assets, filling, writing, signing on this Mac), and hand him the
  finished draft on a card rather than the chore (his ruling of 9 Dec 2026). An agent service brief edit that grants agents a new power lands with its
  `agent-service.md`/`docs/SECURITY.md` line and the owner's dated ruling in the same PR.
- A turn holding the main session's question ends only once it read his words (`main_question`); the main session
  chooses how long it waits for the reply (`wait_seconds`, 0 by default for async delivery on his thread, max 120).
- A paused export (`pausedImportsNow`, `host/integrations/paused-import-requests.ts`) is offered directly by watcher code as an owner-request email draft card of its zero-PII shape report to `DEVELOPER_CONTACT` (sent only on his Send; no agent or model call).
- The main session (`agent-service/main-session/main-session.ts`, one at most) wakes only on his words, never the clock, an
  event or automatic assignment; low-confidence words run no turn. His words are its prompt as he sent them (a fresh
  session's opens with his last exchanges, as data). Its conversation is its runtime's to keep and compact, whatever its length or idle time (his word of 17 Dec 2026, "unhobble this and give max freedom to native/default implementation"); never add a size, idle or compaction rule of Life's. His one exception (28 Dec 2026, "ok let's enable that then and make it all plays nice with context injection"): no ask waits for a compaction. From about 65% of where Claude compacts, T3 summarizes the session on a copy beside it and swaps the copy in 15 seconds after a turn, while nothing runs or waits (`claudePreparedCompactionOnThreads`, T3 patch 0018, by thread id prefix: the main session alone; Codex does its own; T3 decides when, never Life). The copy opens neither of Life's tool doors and refuses every tool, as the send guard does not run in it; its tokens are in no turn's spending. An ask sent meanwhile goes on in the original session and is carried over. Life hears of no compaction between asks, so each ask reads the newest one's id with the session's state (`Runtime.session`) and tells everything again when it is not the one `main-told.json` was written under; unread, it tells everything. Where Claude compacts it stays the owner's own number (400,000 tokens), held in `t3LaunchOf` since agents no longer read his settings file. Another T3 setting, no timer of Life's: T3 keeps the main session's idle process loaded 20 minutes after a turn instead of its own 2 (`MAIN_SESSION_READY_MS`, `t3-settings.ts`: change it there; T3 patch 0017, by thread id prefix, so workers, `reads` and delegated threads keep T3's 2; decided on the owner's behalf on 23 Dec 2026 under his "Feel free to make recommended decisions on my behalf", not his own ruling). It loses nothing: past it, his next words resume the same conversation, more slowly. Only a gone or full session or a deletion since it began starts a fresh one, told his last 12 exchanges whole, a bounded tail of his older words and the open work, as data (`main-session-fresh.ts`). A changed brief starts none (his yes of 22 Dec 2026): every turn gives the thread its instructions as they are now, on a warm session and after a compaction too (T3 patches 0003 and 0016). Each ask carries, as data (`main-session-digest.ts`), his situation whole on a fresh session and after compaction, then amendments in full page order with unchanged paragraphs by id or the whole replacement if shorter, the running matters digest (the 20 most pressing, a line each, whole on a fresh session or after a compaction, then what changed), and the latest chat messages digest (up to 10 single chats, up to 3 messages each, deletions and hidden dropped, redacted then clipped to 120 chars, filtered by his own choices; whole on a fresh session or after a compaction, then only chats whose newest message id changed) and the last day's phone calls (`latestCallsOf`), his reminders, Life's open questions and the learned suggestions (whole, then what changed or is gone; a steer brings them whole, and so does the ask after it; an empty one is said), what it was last told kept as fingerprints in `main-told.json` so a restart resends nothing; a slow or failed read never holds his ask. A chat page's draft ask (`DRAFT_ASK`) also carries that chat as `read_chat_history` gives it (`readDraftChat`, in this process like that tool: one chat, a year, 12,000 characters; its synchronous database reads are not cut by its 1.5 s wait), and `submit_request_for_owner` is the one tool Claude starts with loaded (`isLoadedAtStart`): each lookup before a draft is a model step he waits through (his ask of 30 Dec 2026). His words are the last line of every ask and steer, after one dated timeline of what happened since his last ask (`messageOf`; 27 Dec 2026): anything new told with an ask goes before them. The gateway reads all three (`GET /owner-situation`, `GET /running-matters`, `POST /latest-messages`), never the agent service, matters in a worker (`runningMattersInWorker`) and latest messages on the shared warm `liveFold`: a cold read holds its thread for seconds, and the phone's requests (dictation's live words) pass through the gateway's. It stays quick (glossary, "main session"):
  it starts as fresh as any agent ("Running agents on the embedded T3", above), and MCP servers join as they connect while Life's tool doors are still awaited (`t3LaunchOf`),
  never Life's embedded T3 servers but its task tools (no agent starts or steers Life's internal T3 threads except through Life; the send guard
  refuses them, while a full-power turn keeps normal local access to his personal T3 on the machine, e.g. via the `t3` CLI — the owner's ruling of 20 Dec 2026) (the web for a public fact he asks, his word of 8 Dec 2026).
  Its agent tool server's extra writers (`docs/SECURITY.md`, "Agents"; also `read_assignment`) are no other agent's.
- **A Siri ask is his ask of the main session** (the owner's ruling of 19 Dec 2026: "If I ask Siri to do something within
  life, it should be able to do so… If the user says never do an action with Siri, then that's it", and "Require
  unlocked"): `ask_life` with `siri` goes `askLife`'s path like Ask Life, its words his, told as Siri's model's composition
  and when (`wordsLineOf`); a new one steers a running turn like any ask. His iPhone enforces the unlock (every Siri intent
  `requiresLocalDeviceAuthentication`: the phone itself, never a nearby Watch); the Mac adds no lock check. His word against acting from Siri is an instruction the session
  reads, never code. Off while his `phone.siri` is off.
- **A wake for a busy agent steers its running turn; it never queues** (his ruling), on every runtime, main
  session and workers alike. The main session: every ask while its turn opens or runs, written or spoken, however many,
  goes into it (`steeredOf`), its words then the turn's `said`; spoken words never set his phone (`isSpokenWords`). A
  worker (`steerRunningTurns`): its own assignment's waking events, his words included, handed to the turn (his words
  then refuse the `finish_assignment` and card calls of its next step, applied by that refusal through the agent tool server, `applyRefusal`: the
  same step by its runtime's `Run.step`, `ONE_STEP_MS` where none is named;
  never consumed unread at its end, nor when applied in the step it ended on); what is due on its other assignments (`assignmentWakeOf`,
  the clock's one wake rule) as facts, never handed, its agent tool server acts staying on this assignment. Only a runtime that
  refuses the steer leaves a wake for the next turn; never add a path that waits behind a running turn instead.
- **No clock ends a main session turn that works** (his word of 17 Dec 2026: "we shoujld not have arbitrary cutoff, only make sure for the user experience that the user is notified or can follow what's going on"). His Stop, a turn that never began and its runtime's own failures end one (`main-turn-end.ts`). A follow-up it took is answered at once on its own entry (`answer_follow_up`); the turn keeps its one final answer. In a live voice conversation only those two are spoken: `deliver_part` reaches the chat, and the voice as background (`prompts/host-access.v4.md`).
- **Nothing of Life's lands in his thread while the main session answers him** (his words of 28 Dec 2026: "it would not even show up in the UI, it would wait for you to be done with your work"; `agent-service-reads/main-turn-hold.ts`): what Life posts is written as ever, and shows with its push once that turn is over; a worker's card gets the gate's first look then (the requests list has it at once); news told now waits before it is written. Nothing is stored, and a turn over 10 minutes holds nothing more. Never held: his own words, the turn's own parts, answers and cards, his reminders, a Face ID check, a card under his `interrupt`, a card's new version, and a card or news that closes within 10 minutes.
- **An interrupted ask is never run again by itself**: its entry and turn end together, and his Continue is new words naming it (`continues`), told what was cut and what it handed on.
- **His reminders ring by code, never by a turn** (his ruling of 23 Dec 2026, "remind me" stays in Life): `change_reminder` sets, changes, stops and answers one on his words; the tick's `reminders` phase rings it (`main-session/reminders.ts`): the entry, its push and the next time in one transaction, whatever the AI, the budget or requests-only mode. One late ring after a sleep, then the next time ahead. Its rings are never told as recent posts: every open reminder goes with each ask, as data. The times on his screen are code's (`reminder-words.ts`, his phone's clock), never the model's; an answer lists reminders by `life:rem_…` refs alone. Never cap what he asks for.
- **A judged reminder is told by code after a read-only turn says so** (23 Dec 2026; glossary, "judged reminder"): one for an event or a good moment waits as one assignment of the reserved `reminders` agent (`assignments/reminder-assignment.ts`, kept in step by every write of a reminder), heard by the same polls and wake rule as any wait. That agent is hidden, woken only for reminders, never steered, on none of his lists and his to neither pick, move nor stop. Its turn has Life's reads and `settle_reminder` alone, always at `reads`; the call names an outcome, a revision, a time and, with a tell, one line on what happened (`happened`), checked as the first message is (`refsLinkedBy`; its record links must open): refused, he is told without it. So what it reads can cause one ring of his own reminder at most, under his own title, with no link out. `settleReminder` checks the turn, the reminder and the revision, and tells in the transaction that settles the turn: once an event, across a crash too. One he asked for every time (`everyTime`) keeps its wait after each tell until he stops it, with no cap. Nothing it waits for is dropped: a failed, blocked or unpaid look keeps the reminder and says so once in his thread, with no push (`tellUnchecked`). When in doubt it rings: `wait` with `until` hands the next look the same events (`Looked at before`), and changing what it waits for carries the unjudged ones over. Code's source line goes only when one event came. His `quiet` doesn't stop it; a tell resting on something `sensitive` rings, its notification showing his title and line alone (`isDiscreet`, the push's read). His own ask, so requests-only mode admits it. Never let it start work, ask a card or ring by itself when it can't be judged.
- **A look before a set time can only skip that one ring** (24 Dec 2026; `schedule.look` `already_done`): code rings it, never waiting for the look, which starts 10 minutes ahead (`LOOK_AHEAD`). `quiet` counts only before the ring time and at the same revision: that occurrence is skipped with one unpushed line, the judge's whole second line of its row ("Paid at 8:12, so I didn’t ring", `ShownReminder.skipped`), with "Not done?" (his Undo), and `tellRingingPhones` has each phone drop it. The revision stands, so a Later or Done from a phone that rang it all the same is taken. The main session is told it was skipped, never done (`skippedOccurrenceOf`): wanted after all, a `change` puts it back, or it is a new one-time reminder. A ring that came while the look ran is never settled by it. `tell`, `wait`, a failed, blocked, unpaid, cut or late look: it rings on time. One look per ring however it ends (`reminder-looked:`), so a failure never loops and his Undo is never looked past. A later ring he asked for (`again_at`) gets none. A phone that can't be reached before the ring, or holds it inside its last 60 seconds (`ReminderRinger`'s `imminent`), still rings.
- **The main session is his chief of staff: it settles what is quick, hands on what takes digging or is to be made, and is free for his next words** (his words of 28 Dec 2026: "always pretty much idle", "It can't be doing like any deep work itself"; 29 Dec: not literally all digging, quick lookups stay with it; this replaces his 23 Dec rule that it finds whatever he asks to know). The main session judges which it is, with no lookup counter, clock or classifier; code holds the rest: it starts no helper inside its own turn (`mainHelperRefusalOf`), which would hold the chat and show nowhere, and a start's receipt names its `assignment`, so his later words reach the same work. His words go verbatim, his attached files with them, and what Life knows beside them as `context`: data, never his words.
- **Handed work owes its result to his conversation** (his "go" of 17 Dec 2026; `store/handed-results.ts`), an agent started through Ask Life too, by a tapped answer as by typed words (26 Dec 2026: with that route closed, news he asked for came as a card with nothing to decide): `forward_owner_ask_to_agent` names one assignment that answers for it, the worker publishes it (`report_work_result`, else its finish or failure) once on his thread with one push (without a sound with `silent: true`, never without a notification: his report of 27 Dec 2026; a sound of its own with `sound`, as the main session gives any answer, its final one with `set_reply_sound`: his "add it" of 31 Dec 2026, no rule saying when; and follow-up/recurring updates with `update: true` on a live owner-handed ask: his ruling of 25 Dec 2026), or hands it to the assignment it reports to (`work.reported`, facts only), or both: each ask's result goes where that ask named, never inherited from an earlier one. What is owed is kept per told ask, so a worker given several may report each on its own (`asks`). A result is never his words, and never starts a main session turn.
- Each such act requires an active owner turn (`turn-refusal.ts`, `hisWordsIn`) and records owner evidence. Only a current or recent retained owner quote can be saved as his words or handed to an agent. Keep action arguments separate from that quote. `forward_owner_ask_to_agent` goes to one assignment, never routed by meaning; with `matter` (open or closing, checked before anything is opened), to that matter's open assignment, else one opened on it, never another agent's or a stopped agent's, and `create_matter` opens no second matter for it. The send guard still applies.
- A start of his from Ask Life answers `handed` once the agent service took it, never waiting for the worker's first turn (`startOnOwnerAsk`); an AI signed out or a folder gone is refused before anything opens (`cannotRunOf`).
- Its answer's blocks are checked as they close (`wire/answer-blocks.ts`): each `life:` ref must open, a `visual` keeps its drawing without the refs that don't, and `settings` offers are not permanently suppressed. A file an agent made is shown only by `keep_file` (his own Life, never a `reads` turn) and the block it returns, `pictures` for an image, `files` for the rest: kept bytes held by the answer's `refs` or a result still waiting (`ask-files.ts`), never published on a page.
- An agent's state lives in `agent-service.sqlite`, never `memory/`; Matter work notes live in the matter log. In the optional agent notes folder (`agentService.agentsRepo`), keep current state at the top and date decisions, sends and finished work in the log. Life makes no commits there.
- A first turn that never began closes its assignment (`why_not_started`), never retried but for a standing ask's passing failure; words of his it held are taken once more on another
  assignment (`giveBack`), then told in his conversation and ended (`isGivenBefore`). One cut by a restart is due
  again (`endTurnsCutByRestart`). An agent ends with its last open assignment.
- An agent is known by its pairing or its turn's revocable key (`trn_`), never by what it says. Nothing branches on an agent's name.

The local phone overview includes active reminder checks and T3 subtasks. The agent service replaces a private disposable `active-helpers.json` snapshot for the connector, cleared at startup. Only show pending or running helpers while their parent turn is open. Their negative display ids never authorize a turn. Keep prompts, results and progress out of the snapshot and keep Live Activities worker-only.

## Matters' workers and wakes (#2443, the owner's yes of 6 Dec 2026)

- Registered agents are runtime profiles (runtime, model, permissions, brief): no project, no role but the
  standing `main` and the reserved `reminders`, no fold. A matter step's need picks its worker (`selectWorkerOf`: his pick; a coding
  step, a coding-capable agent in a worktree of the repo; the matter's last active worker in that pool; else the
  default agent); the agent service keeps one `matter_work` row per
  matter (worker, session, lease, last result).
- `create_matter` on the agent tool server replaced `promote` and one-off projects: an agent opens a matter with a contextual title and goal separate from his ask (`said`); it never writes `truth/` and starts no agent. On a worker's direct task (`matter_id === null`), `attach: true` binds its assignment (and active turn credential) to the opened Matter, and `drop_own_matter` drops an open, step-less, non-protected, non-owner-held Matter that assignment opened itself (his ruling of 25 Dec 2026).
- Recurring wall-time waits (`schedule`, optional `zone`, `end_schedule`) on `set_assignment_wake_conditions` reuse `reminder-schedule.ts` via the `schedule:<assignmentId>` cursor (cleared on `end_schedule`, default `cancel`, or `closeOpenAssignment`); `owner_day` (`owner.day_started`, `isAtOnce`) wakes workers when his day starts (app open or owner ask) across both direct and Matter watches (his ruling of 25 Dec 2026).
- One wake loop (#2060): the agent service's own polls hear an assignment's wait (`filtersOf`, also read by `wakesOn` and
  `unreadLinesOf`; `routeOf` and `queue` make one wake of overlaps). `host/matters/matter-waits.ts` tests every open matter's
  watch: a narrow ending match closes by code; any other match emits one facts-only `matter.woke`, routed to the worker
  holding its live lease (`pollMatterWakes`, a match its wait already heard skipped) and offered otherwise; a watch's `until` (the model's: `set_assignment_wake_conditions` writes a watch with no deadline, `wait_until` is the one) wakes
  its leased worker, else is offered. `set_assignment_wake_conditions` writes or clears the matter's `watch`; finish and close clear it. `agent-service/wakes/close-over-matter-assignments.ts` wakes nothing: it only closes an
  assignment whose matter is over (`endAgentsOnOverMatters`); candidates by meaning are `matter-candidates.ts`'s.

## Every spoken ask ends with something he sees

His thread entry, a receipt and a separate outcome push (opaque IDs only), then the answer or why
not. A wake his phone marked that the hearing dropped (another voice, a voice not identified as his, no request, its words never written down) still
ends as an entry with its reason and no turn (`markedWakeEnd`, `host/watcher/spoken-ask/wake/marked-wake-ends.ts`), never anyone's words, and with no push but for lost words or a voice never taught (`isFalseWake`, the owner, 25 Dec 2026). One already received never runs again; however old, it runs, told when it was said (`askLife`, `spoken-and-told-asks.test.ts`). Words Life has held for over 10 minutes are no new ask when only whose they are changes (`LATE_NAMING_MS`, 30 Dec 2026).

Before device delivery, `nightly-qa.ts release-check` runs `spoken-and-told-asks.test.ts` (feed to outcome)
and `host/watcher/watch.test.ts` (outage recovery) in separate Bun processes. A failure stops delivery.

The health snapshot checks each recent wake by ask and entry id. It alerts after 5 minutes without an
entry or Apple acceptance, 15 minutes without a transcript or an hour without an outcome. These are
alert thresholds only. A refusal goes straight to its outcome. Apple acceptance never proves display.

## Hearing a conversation

For a wake, the watcher checks the transcript 5 seconds after the last relevant update when speech
is complete, or 60 seconds after it while still open (`speechIn`, `SPEECH_WAIT_MS`). A press sets its own
boundary. The agent service's ordinary recording reads wait for the voice server's completion signals
(`endedOnSilence`, `closed`, `recordingsOf`).
