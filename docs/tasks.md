# The agent, the connector and actions

Developer reference: how Life acts, hands work to the agent and serves the connector.

Life is a memory: it reads. It acts in a few narrow ways, each logged in `memory/ledger.jsonl`, and hands deep work
to his agents through the agent service, which starts and wakes them.

## The agent

**Only what I ask for** starts a requests-only period. New asks, answers and requests for changes still reach their
workers. A worker can wait for a reply or a deadline on that work. Earlier waits and automatic assignments stay asleep.
Pausing and resuming the service keeps the start time. Switching this setting off makes earlier work eligible again.
When a default runtime is set, a worker waits for its configured runtime, model and effort before starting.

- His agents are the agent service's registered agents. An app paired as an agent (`bun life pair <name>`, any name but a role's,
  `ROLE_ASKERS`; the grant's agent claim) submits requests as itself; a grant with no claim (a plain app, `bun life pair`
  alone) reads only. The word stored for an agent's source (the ledger's `target`, its source's name, its units' sender)
  is one constant, `AGENT_WORD` (`core/life-names.ts`), kept as first written because stored data is append-only.
- **The agent is outside Life's boundary.** With the Mac's terminal it can read `.env`, the archive and `chat.db`, and send
  from every account. This is a known, accepted risk (`SECURITY.md`, "Agents"): an unattended run reads others' text with full
  access, within his grants. Its rules (when it asks him first, what it may send) are its own, not Life's.
- Only these become asks: a "hey Life" turn that isn't someone else's and his word about a registered agent,
  both asks of the agent service. Nothing else Life reads ever does.

- Life does not hand off an agent session to a native Mac terminal or desktop app.
  Any client that reopens an agent’s chat must preserve assignment boundaries.
  When the owner types in a chat that holds several matters, the agent identifies the intended matter, names
  it before acting, and asks in the same chat when the words leave several. The agent service must bind any change to that
  turn's selected assignment, and an authenticated packet carries that assignment's agent wait, notes and new events.

## Asks

- An ask is the owner's words handed over, never acted on by Life's own code. A spoken one comes from a "hey Life" turn
  (`apps/server/src/host/watcher/spoken-ask/wake/hear-wake-words.ts`: the two words, no model call), and the agent service hands it to one agent ("Marks", below).
  - A verified owner wake is high confidence. A misheard "hey live" is low confidence. Someone else's turn ends the span, as does a new wake or a pause over 15 seconds.
  - Every turn in a wake or follow-up must be his. Unidentified speech waits up to 40 seconds from arrival. On timeout, an empty low-confidence entry asks him to repeat without starting an agent turn. Later naming cannot reactivate it.
  - His "That was me" on that refusal in the thread runs it, once (the owner, 30 Dec 2026; `ask_life` `confirmVoice`, his phone app only; `host/watcher/spoken-ask/wake/confirmed-wake.ts`): the computer learns the voice, reads the turns again by the hearing's own rules and records a second ask under its own id with `ownerConfirmed`. The refusal stays. The tap replaces the voice check alone: with no "Hey Life" in the words, a turn that is someone else's, or a request already asked another way, nothing runs. Outgoing messages it asks for wait for his Send. Every other place that names a voice only teaches it.
  - For a timeout or a marked wake ending in `voiceUnknown`, Life checks the current voice profile once per batch. Only `needed` means the profile is missing. A ready profile means the wake was unrecognized. An inconclusive check asks him to try again. No refusal starts a turn. A cancellation during the check still takes precedence.
  - A wake his phone marked ("On it") never vanishes: when the hearing makes no ask of a marked recording, `endSilentMarkedWakes` (`host/watcher/spoken-ask/wake/marked-wake-ends.ts`, each poll, wakes from the last hour) records one ask with no words and its reason (`markedWakeEnd`, ref `wake:<job>`, its turns' refs as ids), which the intake ends at once with its line and no turn. These are mostly talk or a TV, so they end in his thread and Live Activity with no notification (the owner, 25 Dec 2026); `wordsFailed` and the voice setup line are pushed as `thread.failed`:
    - `notYou`: every turn at the wake is a named other person's. "That wasn't your voice, so Life did nothing."
    - `voiceUnknown`: no turn at the wake is his and at least one is a voice the voice server could not identify (a guest saying "Hey Life"). "Life didn’t recognize your voice. Say “Hey Life” to try again."
    - `noRequest`: his voice at the wake with no ask (a misheard name, a greeting the hearing dropped), or no turns at all. "Life didn't hear “Hey Life”, so it did nothing."
    - `wordsFailed`: the job's `state` is `failed`. "Your words didn't come through. Say it again."
  - It reads only the job's `state`, `wakeRange` and its turns' speakers, never their words. Unmarked speech stays silent.
  - A late re-credit (the voice server names his voice after the end was recorded) makes a real ask of the same turns, which still runs when Life first got them at most 10 minutes earlier (`LATE_NAMING_MS`). Older words credited to him later, as teaching his voice does to old recordings, are never a new ask or follow-up. Words that only just arrived run however old. If the intake has not shown the end yet, it drops it (`isOvertakenEnd`). If it already showed it, both stay: the end, then the answer.
- `ask` (`apps/server/src/host/acts/asks.ts`) records it in `memory/ledger.jsonl` (`kind: "ask"`, `target` `AGENT_WORD`), once
  per `ref`; `asksFor` is how the agent service reads his changes of it.
- An ask line's `instruction.quote` keeps the owner's words whole (clipped at 50,000 characters). This is the one place memory
  stores more than a short quote of speech.
- `bun life asks [--from d --to d]` lists where each ask's time went: spoken, ended, arrived, recorded.
- On a whole-turn recording page, the main session’s `fetch` labels visible request starts by their original turn ref and thread entry. A label records the wake decision and thread outcome only. It proves no action or delivery. Missing labels, including on time cuts, leave the decision unknown. Current speaker guesses cannot recover it.
- Each export copy Life cannot read yet (`pausedImportsNow`) is offered directly by watcher code (`offerPausedImportReports`, `host/integrations/paused-import-requests.ts`) as an owner-request email draft card carrying its zero-PII shape report to `DEVELOPER_CONTACT`, sent only on his Send; the import resumes by itself after an update.
- Old ledger lines of an agent's updates and replies (`TASK_LINES`) are history, parsed and never written; `read_memory_changes`
  with `about` `task:<id>` is an ask's whole history, and for one before 2 Nov 2026 its agent's lines.

## Actions: one backend

- **Life's code acts in one place only, on the owner's clear request in a Claude session or a chat: his items in one
  actions backend per install**, Apple Reminders or Google Tasks (`gog`): add, edit, done, undone, remove,
  restore, through `changeTodoItem` (`apps/server/src/host/acts/change-todo-item.ts`). `changeTodoItem` is the only code that decides an action. It records its intent
  before each write and its outcome after.
- When the owner asks for a to-do item change, use `bun life change-todo-item '<json>'` (kinds, fields and `said`: `Change` in
  `apps/server/src/todo-list/contract.ts`), never Apple Reminders or `gog` directly: it logs what changed, from what, and why.
- `changeTodoItem` refuses an add whose title an open item has (`duplicateOf`), for every caller. Google Tasks refuses timed due dates. "Remind me" alone never becomes an item: it is a reminder of Life's own ([product](product/phone-outside-and-updates.md#a-reminder-he-asked-for)). Apple Reminders requests an alarm at a new timed due date in the Mac’s zone.
  Readback can confirm the due date and alarm count. Existing alarms can have their own times. Delivery is unknown.
- **One contract, `TodoListBackend`** (`apps/server/src/todo-list/contract.ts`): his lists (not groups) and whether one is shared, a
  list's items (open, or ticked too), the deleted ones, one item, add, edit, done, undone, remove, restore, sections,
  `checks`. Items are one shape (`Item`), their ids strings; a ledger target is `<prefix>:<id>` (`reminder:412`;
  Google's `gtask:<list>/<task>`, not `task:`, which names an ask in `read_memory_changes`). `idOf` is the one place
  the connector's numeric `target` becomes an id (and `read_open_todo_items` gives a numeric id back as a number). The
  ledger's items are keyed by their whole target, and the read-back and `duplicateOf` see only the current backend's:
  after a switch, the other backend's items are never read, marked lost or matched.
- **Ids are strings** (Google Tasks' are `<list>/<task>`); the connector's `target` takes one, or a Reminders number as
  it first did, and `read_open_todo_items` gives ids as strings. The tools say what they do (`change_todo_item`,
  `read_open_todo_items`), whichever backend the install uses.
- **What a backend lacks is a capability (`can`), never a branch on its name**: `changeTodoItem` refuses a change that needs one
  (`lacks`), saying so. Reminders can do everything (sections, urgent, priority, alarms, `listMoves`, restore, subtasks,
  recurrence, the Claude link, sharing). Google Tasks has a title, notes, a day (no time, so no alarms) and subtasks,
  and none of the rest; its lists are never shared. Restore is an optional method: a backend without it cannot
  restore.
- Only `todo-list/` touches either backend (`docs/architecture.md`, "The code"); `changeTodoItem` (`host/acts/change-todo-item.ts`) decides and
  `inbound` (`host/watcher/todo-list-changes.ts`) reads the owner's changes back.
- **The to-do list output** is on only with the `todoList` setting, which names the backend: `{"backend": "reminders"}` or
  `{"backend": "google", "account": "<his Google account>"}` (`isOn("todoList")`). Off: `backend()`, the one gate, refuses every
  call, the minute pass skips it, the connector offers no `change_todo_item` or `read_open_todo_items` tool, `changeTodoItem` refuses, and the
  rest of Life runs the same. The read-back and the auto-add permission exist only while
  it is on. Settings reads pick up file changes; values captured when modules load still need a service restart. The connector's
  tools keep their names and arguments whatever the backend.
- Reminders reads Apple Reminders' local SQLite store (`apps/server/src/todo-list/apple-reminders-store.ts`) and writes through Life.app's bundled `life-eventkit reminders` helper (inheriting Life.app's TCC permissions). Google Tasks goes through `gog tasks … --json` as the setting's account. Google's
  answers as Life reads them are `apps/server/src/todo-list/gog.json` (written from the Tasks API's resources, never run against an account). Without a backend
  Life still works from the ledger.
- Nothing Life hears or reads makes it act by itself.

### Reading the backend back

The owner's changes in the backend (tick, untick, edit, priority, urgent, add, delete) come back through `todo-list-changes.ts`
each minute as state only: one `via: "todo_list"` line each, with no `instruction` (they are not the owner's quoted words).

- They may close, reopen, reschedule, re-rank, rename, drop or add an item, and nothing else (no ask, send, approval
  or auto-add permission).
- A value Life wrote or tried to write since the field last settled is Life's own, whatever Reminders shows; so is a
  partial write's, and anything read within 30 s of one of Life's writes (reads lag writes).
- Section, order and a repeating to-do item's next due are Apple's, never read. Shared lists are never read. The first
  pass imports a baseline.

### Open things

The SQLite index projects each matter from `matter-log.jsonl`. An open matter still needs work. A closing matter has indirect evidence of an ending and awaits confirmation. Both remain active until closed or merged (`memory/matters/matter-events.ts`). Reopening a matter protects it from being closed again on the same evidence. The matter book (`memory/matters/matters.ts`) combines these records with observations, the ledger's to-do items (`todoItemsOf`: what `changeTodoItem` wrote and
what sync read back) and the chats; an open observation or to-do item no matter holds is an owner step, and a to-do item made from an observation joins it. `openItems` (`apps/server/src/memory/lookups/open-items.ts`) times them and code ranks them (the owner's urgent flag and priority, what is due today or missed this week, what was said this week, who owes whom, the owner's goals' order,
closeness, newest first); each is shown to an agent's review at most twice (counted from the ids its `read_day` calls were logged
with). `read_day`'s Due and `changeTodoItem`'s duplicate check read the ledger, never Reminders; a to-do item made by hand counts once sync read
it, within seconds (Reminders; a minute for Google Tasks). `read_open_todo_items` alone reads Reminders, for the sections the ledger does not hold. A 1:1 chat is
`isDirect` (`apps/server/src/memory/units/sources.ts`), for replies owed and closeness alike.

`read_matters` (the running matters, open, not dormant and not asleep, of a person, project or area, in `read_day`'s Due rank with one step before it (`rankedMattersOf`: a matter whose next step is an open request first, then as its most pressing open step: his urgent flag and priority, what is due today or missed this week, what was said this week, promises before to-dos before waits, his goals, closeness, then the newest; a day missed longer ago stays overdue but lifts nothing), those with no open step last: id, name, matter status, goal, next step, people by role, areas, projects, newest open step, last step, the registered agent holding it) and `read_matter` (one matter, by its id or the id of one of its steps, so an agent anchored on a record finds its matter again after a re-group: the same fields, its steps in time order with dates, quotes and endings, and the agents on it now and before) are the connector's reads of them, in JSON (`memory/needs-owner/matter-list.ts`, the same for his apps and the models); they read only. Each card of `read_pending_owner_requests` names the matter it belongs to (the one holding its subject, else its ref).

Each running matter has a direction: its goal (where it is going) and its next step (what moves it now: `do`, `wait_event`, `wait_owner`, or `wait_owner_request` while his decision on one of its steps is open), maintained as events in `matter-log.jsonl` by the matter observer and nightly sweep, read through the SQLite matter index. Every agent's packet opens with its matter as read now (the worker `selectWorkerOf` picked for it), under short headed sections a person can scan: the matter as readable lines in one data block (its goal, next step, people, how he writes to them, its steps; the ids tools take kept, picture ids and style digests left out), his starting words, its wait and the events waiting (`agent-service/assignments/agent-packet.ts`). When its matter belongs to a project, the packet then gives each project's context, read as data: its line (name, id, status, deadlines), his notes from `truth/projects/<id>.md` (clipped, as an area page holds them), and that `read_matters` reads its running matters, and where it stands (its project situation: Life's reading of those matters, nightly, as data); a project gone from his directory gives none. Every later wake on a matter opens with its matter record (`resumedRecordOf`, `agent-service/assignments/packet-records.ts`: the matter as read now, the steps it was never shown, its notes), so a resumed session never rests on its memory. An agent writes its notes only through `replace_matter_work_notes` (one file per assignment in his agents repo, `agentService.agentsRepo`; the agent service commits it, with the agent's home there, after each turn), works freely on a branch or worktree of a project's repo pushes its branch and opens its pull request without a card where the rules of a repo of his own projects allow it, merges or pushes anywhere else only on a card he approved, and never starts a session of its own to track a matter: the agent service is the only dispatcher.

What only he can do (a payment by his hand, a call) an agent asks as a card whose "Done" option is marked `ends` (`step`, the subject step; `matter`, every open step of its matter): his pick of it alone, in his app, closes it by his word (`endByHisWord`, `host/matters/correct-matter.ts`: its to-do items ticked, its observations by an `outdated` correction with Life's words naming the card), the card's `ended` line is the proof, and `requestForOwner.answered` carries `end` (its error, if any). With his words added, or another option, nothing closes: his words go to the agent. A session's `bun life` command never closes one.

An agent never writes his memory or his to-do list itself (the send guard refuses his connector's writes): a step its work finished it marks done with `end_matter_steps`, citing the raw record that shows it (a `step_ended` by code, or one `closed` for a matter with no step of its own, whose goal `read_matter` shows as its step; one he reopened stays his until a newer record), and a step only he can finish closes on his pick of its card's option marked `ends` (`endByHisWord`). An agent follows a matter by one of its records, never by the matter's id alone: a re-group gives matters new ids, and `read_matter` opens the matter holding a record.

Agents are created only on his word; the agent service also registers a worker itself, on the worker brief, for a matter it staffs and for his words to an ended agent (`roleAssignmentOf`, `agent-service/assignments/role-agents.ts`). A matter's worker is picked by one rule (`selectWorkerOf`, `memory/matters/held-matters.ts`): his pick, else its active last worker, else its project's owner, else a new worker (falling back to the scope-allowed worker of no project with the fewest open assignments whenever a new worker can't be made); his Start on a matter opens an assignment of that agent, his words its `said`. The agent service keeps one `matter_work` row per matter (its worker, session and lease). No matter moves between agents by itself (no fold).

A matter's open step that is his is never forgotten (his yes of 21 Nov 2026; his rule of 27 Nov 2026: it stays asked until it ended or his word): every open matter, dormant or stuck too, holding an open to-do, promise or to-do item of his (`yourMoveOf`, `OWED_BY_HIM`) gets one your move card, worked out when read like Life's other requests (`yourMovesOf`, `memory/needs-owner/your-move.ts`), unless an open request is on it, its project is parked, or an active agent's open assignment holds it (an agent waiting on him, `wait_owner`, still shows it; a stopped agent's, or any while the agent service is off, holds nothing here). A step no matter holds (an owner step) gets no card: it is only noticed, and `read_day`'s section `open` lists it (his ruling of 22 Dec 2026, replacing the 27 Nov one for lone steps). Nothing parks a matter's: not its age, a missed day (which comes first, its day the deadline) or a mailer's notice. Only attention move-hiding (`matterMoveHiddenOf`: `private`, `uncertain`, `low` impact, or `snoozedUntil`) puts it on its matter's page alone, with no Start, never assigned automatically. A unit read again gives its facts new ids; each takes its earlier readings' places in their matters (`succeedsOf`, the same source line). Its step is the question (the one due first, else the newest), its due day the deadline (it never counts on the badge; it is ordered after every agent's request), and a `place` need (name, Google and Apple Maps links) when an appointment was read from it; Life holds no address and no ride link, so it gives none. Mark step done ends its step by his word, the matter with it when it was the last open one (`endByHisWord`; the card is titled by its step, 4 Dec 2026); Hand over starts an agent on it; Not now is his Later on it (`deferred`, any request's: until the time Life picks, `laterOf`); Drop ends the step as Mark step done does, recorded as dropped (`outcome: dropped` on its `outdated` correction), its to-do items removed from his list (Reminders can restore them; Google Tasks cannot). Either tap leaves one `move-ended` correction of what it closed; his Undo (`answer_request_for_owner` with `undo` on the card's ref, `undoMoveEnd`) takes back exactly that while no later Reopen pinned its steps and the matter store holds no newer version (`moveEndToUndoOf`): its items unticked, or restored after a Drop (refused, nothing written, when an item changed on his list since), the version before his tap written again, then one `matter-reopened` on its steps. The ended card stays settled for an hour with its Undo, and `read_matter`'s steps carry `undo` while it works.

Unattended Matter work is event-driven (arrivals, watches, and owner asks) rather than periodically polling a queue; `isMatterAuthorizedForUnattendedWork` (`memory/matters/matter-subject.ts`) preserves the `SECURITY.md` trust boundary at unattended dispatch (`agent-service/wakes/wake-due.ts`), and `automaticAssignmentBlockOf` (`memory/needs-owner/matter-list.ts`) + `isHeldOf` (`memory/matters/held-matters.ts`) guard Matter admission and holds. Cards never block one another: an agent may keep any number of pending cards, on one matter or across matters, and sees them in its context (`pendingOwnerRequestsOf`); a card lapses on its deadline for its agent, still his to answer until a newer card takes its place. A mail draft's preview lists his own mail to its recipients of the last 14 days, from every inbox (`readHisMailTo`), so the agent reads it before asking. Every send still needs his yes on that card.

Who moves next on a matter (plan step 6, his ruling of 3 Dec 2026): Life, unless he holds it (`heldSince` on its matter). He takes it by saying "I'm handling it" (`correct_memory` with `matter` and kind `matter-holder`, `holder: "owner"`), or by sending himself: his message in a draft card's chat, or his mail on a mail draft's thread (its subject; his other mail to the same people is the card's agent's to judge), withdraws the card and makes the matter his (`withdrawDraftsAnsweredInChat`, `memory/needs-owner/answered-himself.ts`). While he holds it nothing is assigned automatically or offered on it, no arrival interrupts about it (`shouldInterrupt`), and its assignment's agent wakes only on his own words or answer, handed those alone (`wakingEventsOf`, `agent-service/wakes/wake-rule.ts`); the rest stays queued. Only his hand-back (`holder: "life"`) returns it: never idle time or a closed window. A worker reads his latest words before it proposes or finishes: `submit_request_for_owner` and `finish_assignment` are refused while his words wait unread (an `ask.told` never handed to its turn, or work handed since the turn began). His ask for a change (`forward_owner_ask_to_agent` with kind `redraft`) withdraws the matter's pending cards at once, so the old draft is never sent and the redraft is a fresh card.

His Later on a whole matter (4 Dec 2026): `correct_memory` with `matter` and kind `matter-later`, his token or the main session on his words. With `until` (a time to come) the matter is snoozed to it; without, it is deferred until something about it changes (new evidence re-offers it). Either way it leaves his list and its your move card is hidden meanwhile (`isMatterMoveHidden`). A your move card's Not now does the same through its own Later. His words putting an open card or question off through Ask Life are his Later on it: the main session's `correct_memory` kind `deferred` with its `ref` writes the same Later his tap does (`checkLaterByHisWord`). His words dismissing one of Life's own questions about who someone is ("I don't care") dismiss it for good: kind `owner-request-dismissed` (`dismissRequestByOwnerInstruction`), never asked again; a card with answers of its own is refused.

A matter's conversation (plan step 6, "The matter and its seat"): his words on one matter (`ask_life` with `matter`) are told by code to its open assignment (`tellMatter`, `agent-service/main-session/main-session-handed-work.ts`), never routed by meaning and with no main session turn; while one of its cards holds a draft they are a `redraft`. With no agent on it, his words are an ask about that matter, answered like any (`askLife`): it acts on the matter (closed, dropped as someone else's, held, or work started) and says what changed; never a dead end (4 Dec 2026). `read_matter` gives them back (`told`, from the agent service's `handed_work`, by the matter's id) with `heldSince`. A redraft's wake lists every change he asked of the matter's drafts, oldest first, so none is lost on a redraft (`hisDraftChangesOf`, `agent-service/assignments/packet-records.ts`). His hand edit (`answer_request_for_owner` with `edit`, `editDraftByHand`, `memory/needs-owner/hand-edit.ts`), typed or dictated, replaces the card in one append by its copy with his words (every bubble he changed in one call, its files and reply kept; `changed: ["edit:hand"]`, refused from any asker), still its asker's card on the same chat, options and deadline, sent exactly as shown on his later pick (delivered at once and silently, never gated; "someone wrote since" counts from the card's own send cursor, carried as `since`, so a message that already blocked the card never blocks its copy; a mention his first bubble drops is dropped); it makes the matter his, and the worker may not ask or finish in a turn begun before it.

An assignment closes when its matter is closed (`MATTER_DONE_OUTCOME`); a closing matter closes only an automatic assignment (`MATTER_OVER_OUTCOME`), after which it holds nothing. An open matter stays open. A matter absent from a readable log closes with `MATTER_MISSING_OUTCOME`; an absent, unreadable or empty log, or an index holding no matters, closes nothing. Merged ids follow their target. On an open target, duplicate agent service assignments across a merge close with `MATTER_MERGED_DUPLICATE_OUTCOME`: `canonicalAssignmentOf` uses the same order as lease routing (owner before agent service, then direct before alias) over active agents. No winner closes no duplicates; owner-started assignments always stay, so a direct agent service automatic assignment can close in favour of an owner-started alias; two direct assignments are never duplicate closures. An agent ends only when its last open assignment closes (`matterEndOutcomeOf`, `endAgentsOnOverMatters`, `agent-service/wakes/close-over-matter-assignments.ts`, on the agent service's message poll). His answer whose `ends` option closed the matter is queued like any answer: it may wake its asker for one turn before the next poll ends it by the rule above, so nothing waits long on a matter that is over. When he starts an agent on the project or matter of a stopped agent, that agent is handed over to it in the start (`startOnHisWords`, `agent-service/moves/agent-changes.ts`); several agents may share a project, and one stopped beside another stays stopped.

A wait's filter is the connector poll's (`EventFilter`, `text_matches` included). A registered agent is also woken when a call matching its wait ends and its recording's words are in (`pollCalls`): the next poll queues it, and it wakes the agent like any event (`nextWakeOf`), in one turn with the chat's messages.

What will wake a waiting agent is read, not stored: its **wake list** (`wakesOn`, with `statusSince`) on each agent of `read_registered_agents` and of `read_matter`, from its wait's filters (`wakesOnOf`; docs/glossary.md). A chat's name there comes from his directory, else from the newest event the agent service queued for that agent in it, else none.

A wait may also name an event channel (`EVENT_CHANNELS`, `events/event-channels.ts`), today `payments`, `places`, `pages` and `voice`: the agent service reads the
payments of the last 35 days every 5 minutes while some wait names it, and queues `payment.booked` once per agent for
each payment its wait wants (by `quantity` `eur_out` or `eur_in` with `above` and `below`, or by `text_matches` on the
merchant, the category and his note), paid since the agent was created. `set_assignment_wake_conditions` refuses a channel that is unknown,
off or cannot be read (an app he turned on that cannot be read for a while is accepted and stays quiet until it reads), and keys its channels cannot answer; a read that fails is said in the agent's next wake. For
`places` the agent service reads the voice server's stays of the last 48 hours (`/visits`) at every poll while some wait names it, and
queues `stay.arrived` once per agent for each stay that began since the agent was created and within those 48 hours,
near the wait's `latitude` and `longitude` (within `radius_m`, 100 by default) or matching `text_matches` on
`arrived <place>`; one real arrival can wake an agent more than once. Departures are not events yet: the voice server ends a
stay after 2 hours without a point, and the phone sends positions only near the pendant, so a silent phone would read
as a departure; they come once the voice server says why a stay ended.
For `voice` (the lifelog, `voiceChannelOf`, `events/event-channels.ts`) the agent service reads the watcher's own store at every poll while some wait
names it, and queues `conversation.recorded` once per agent for each conversation the voice server closed in the last
48 hours, after the agent was created: its id, span, who was on it and its first turn's ref (which survives
regrouping), never words. It comes again each time its end moves while it is closed: the event's id is that ref
and where it ended. A filter on it must name `person`, `text_matches` or a window (`after`, `before`),
else it is refused as too wide; its words are read from the voice server on the Mac only for `text_matches`, only for
a conversation the filter's other keys already pass, once per conversation. Every filter, on any channel, takes
`after` and `before`: only events overlapping that window.

The connector's `read_people_and_organizations` with a name returns the `now` part as JSON (`personNowOf`, `memory/reads/person-now.ts`): their party and closeness level, the last exchange, `needsYou`, their reach, details (a work line with the `ref` of the organization of his directory it names, a family line with the `ref` of the person its name resolves to: `detailRefOf`), the first picture of each source (`pictures`, what his pick can name, only for someone of his directory; the one in use their `picture`), communication style, what their time together was about (the titles of the last 60 episodes they took part in, by month, `episodeTitlesOf`), the Situation, the parts Life holds (`knows`), an organization's people and domains, and their running matters as `read_matters` rows (host reads them once, `readMatterRowsNow`, the most pressing first). The whole answer but the Situation keeps within `PART_CHARS` (the Situation is given whole, on top): its lists are cut from their ends, the episodes first, and `more` counts what each left out (`read_matters` with `person` for the matters, the `evidence` part for the episodes); `reach` keeps to a third of the room, the accounts it has no room for listed in `details`, and `moreReach` is the ref of the `reach` part that opens every account, a page at a time (`fetch person:ana/reach`, then each page's `next`, `person:ana/reach/18`: the span is how many accounts to skip); a shared name's `candidates` take a quarter of the room at most (the list with `query` gives them all). The other parts are `page`, `persona`, `story`, `year` and `month` and `evidence` (the observations, episodes and conversations), prose of about 6,000 characters each ending with the refs of its deeper reads, which `fetch` opens (`openById`, `read-part.ts`), and `latest`, their newest one-to-one exchanges and conversations in person as JSON, five a page (`readLatest`, through `readPersonUnits`). A person only heard has no parts: their read is the evidence, paged with `before`. With no name it is the list, by closeness. `fetch person:me/conversation/<first turn ref>` opens one conversation summary: the summary, its subjects (each with the `fetch` of the turn it opens), quotes checked against their lines, doubts about who spoke and the next part. `read_day` lists the day's summaries after its episodes, and `search` its best matches after the episodes, each with the ref that opens it; a subject whose line is out of range and a quote not on its line are never shown.

### The auto-add permission

The only other authority, off until the owner's words in a Claude session turn it on (his `autoAdd` setting, `bun life settings set
autoAdd true --said '<their words>'`, an `auto_add` line in the ledger, the latest standing). The owner's "stop" may come through the agent, because off only
takes authority away.

- While on, `change_todo_item` with `obs` in place of `said` adds a to-do item (title, list, due, section) from the owner's current
  importance-3 to-do or promise in a voice turn the store credits to the owner at that moment.
- At most 20 a day (`AUTO_ADDS_A_DAY`, a flood guard: below it the owner's words and the agent decide), one at a time, never on a shared list, and not again once one it made was removed (through Life or
  by hand) until the owner's next yes (`autoAddRefusal`, all derived from the ledger).
- An unconfirmed automatic add reserves its original day's slot and pauses automatic adds until the owner explicitly re-enables them.
  Re-enabling preserves the count, never retries the uncertain item and leaves manual changes available.
- Its authority is the observation alone: never a fact-check answer or a chat `said`. It binds the connector, not
  the agent's terminal.

## The Past calendar

A one-way projection of the episodes (`apps/server/src/memory/reads/past-events.ts`), kept by `syncPast` (`apps/server/src/host/outputs/past-calendar.ts`), on with the `pastCalendar` setting: each tick brings in line the episodes ending in the last 3 days (the calendar listed from a day before), the night's turn the whole calendar (a backfill, his corrections, renames);
one event per episode, overlapping as they happened (a big episode holds smaller ones), found by its private
properties `lifeEpisode` and `lifeHash`. A changed episode is updated in place, a gone one deleted; events without
`lifeHash` are never touched; one with no `lifeEpisode` (an older Life's) is deleted. An event's location is where he
stayed most of it (else the episode's place), with one-tap Google and Apple Maps links at the end of its description, never clipped (`mapLinksOf`,
`calendar-events.ts`: by coordinates when Life has them, else by name); a new description layout (`LAYOUT`) writes
every event again, one call at a time. It reads back only its own events' published bounds to reconcile fold-ambiguous episodes, and never alerts. If that calendar ever becomes a source, its
events with `lifeEpisode` are Life's output and must be dropped.

## Appointments

His request of 8 Nov 2026: what he is due at, from any channel, in his own calendar before his agents plan his day or
week. Each night `appointments` (`apps/server/src/memory/appointments/appointments.ts`) reads his active facts ahead (plans and
bookings, never a hypothesis; recent undated plans too) with the appointments held, and writes `memory/appointments.json`: a trip and the dinner in it are two;
a later message (his tickets) moves the same appointment, which keeps its id by the facts it shares. The night never
creates one (his answer of 6 Dec 2026): a reading that is neither held nor found from messages goes, and no time is
guessed (a day alone is a whole day). By day, an appointment agreed in new lines (his word of 21 Nov 2026: the arrival reader's `arrival_appointment`
read, `memory/appointments/arrival-appointments.ts`) joins them within minutes; the night takes over its id when its facts cite the
same messages. `syncAppointments`
(`apps/server/src/host/outputs/appointments-calendar.ts`, the `appointmentsCalendar` setting: account and calendar), run only by
the watcher, every 30 minutes, brings that calendar in line, through the client the Past calendar shares (`google-calendar.ts`, `reconcile` in
`calendar-events.ts`), touching only events with `lifeOutput=appointments`:

- Until confirmed an event is titled `(Life) …` and shown as free; one he agreed in new lines (the arrival's) is busy
  at once (his word of 21 Nov 2026). An agent confirms one with him by setting the
  private property `lifeConfirmed=yes` (`gog calendar update <cal> <id> --private-prop=lifeConfirmed=yes`); Life keeps
  amending it, without the mark, as busy.
- One deleted by him or an agent is his no: recorded `refused` (`appointment-events.jsonl`); no appointment citing all
  its facts is written again. One Life deletes is recorded `removed`, so it may come back. His phone's Remove
  (`remove_or_restore_life_appointment`, his token or the main session on his words) deletes it and records `refused`; its Undo records `restored` and writes it
  again, while Life still holds the appointment (confirmed if he had confirmed it; restored once its own event is
  written, whatever else the sync failed on). His Remove holds in any calendar the setting later names.
- Its first event pushes `calendar.added` (quiet: it never interrupts; none under Only what I ask) with an opaque id;
  the phone reads the event sheet with `read_life_calendar_appointment` (`pushId` or `appointment`). An arrival's event names the
  unit it was read from and a meeting link copied exactly (https only), and stays until it ends.
- A timed appointment with no venue zone keeps its published instants when he travels. The event's private
  `lifeTiming` digest records its source times so a later change can move it. For an older event the first sync
  adopts the published times. The night and watcher use those same published bounds to decide which arrival they took over.
  A new appointment and Undo use where he is now, including before a pending zone cut.
- Times are the place's (`zone`, when it is not where he will be); a reading that forgets a held appointment keeps it
  while its facts hold and no new one cites them. An event turning all-day or timed is written again (Google cannot
  change it in place). The Past calendar never touches an event with `lifeOutput`, so both may share a calendar.
- Its location is the appointment's place, with Google and Apple Maps links by name in the description (`mapLinksOf`).
- Only a popup reminder, never mail (it would come back as a message). No guests, no invites sent.
- An agent's event (his word of 21 Nov 2026): a card with one `event` need (title, start, end, 1 to 3 reminders in
  minutes, place) and one option marked `adds` ("Add to calendar"). His pick of it alone, in his app, writes that event
  once into this calendar through `googleCalendar`, marked `lifeOutput=decision`, busy, with popup reminders, no guests
  (`addEventByHisWord`, `host/owner-requests/owner-request-event-calendar.ts`); the card's `added` line is the proof, `requestForOwner.answered` carries
  `added` (the event's id, or the error); a failed write is not retried. It is never touched again by the sync or
  the Past calendar, so one he deletes is never written again. An agent is never "sure" in Life's sense (that is Life's
  own reading's confidence), so its event is always asked; what Life reads as agreed reaches his calendar as an appointment, unasked.

- An event that ended is never touched.

## Marks

A mark is his words to Life, to keep: the unit is always read, every fact extracted, each at its own importance (at least
`KEEP_AT`). Three ways in, none of which acts or sends. "hey Life" in a recording is Life's own wake word
(`LIFE_WAKE`, `core/wake-words.ts`): the hearing records the span (`spansIn`, `writeMarks`, refs only; someone else speaking in between is left out; their wake ends it, and his words after them join only within 15 s of his last turn before them) and an ask of the agent service,
which asks it of the main session (`agent-service/main-session/spoken-and-told-ask-intake.ts`: his words in his thread, one push "Life
heard you", then its answer or a line saying why not; the main session hands work on with `forward_owner_ask_to_agent`).
The watcher keeps pending conversations in `LIFE_STATE_DIR/watch/cursor.json.hearings` through transcript outages and restarts.
A confirmed owner wake supersedes a low-confidence wake by appending the same ask id. Only an unclaimed, undeleted
refusal can reopen. All words used for the turn come from the confirmed span.
A message to himself (mail he sent only to his own addresses; every
message of a chat with himself, `chatPerson` in `units.ts`) is marked by its reader. What he tells Life in a chat
(`save_owner_words_to_memory`) is the source `told-life`. The unit carries its marks (`marked`) and says so in its text (`MARKED`), so only its
hash moves and only it is read again, with no prompt change. Extraction shows its lines `(marked)`. The nightly lists
each once read, with the observations citing it ("Told Life").

## The connector

`apps/server/src/host/http/mcp.ts`, its tools one file per family in `host/http/tools/`, served at `/mcp` for Claude and ChatGPT. It reads, forwards the owner's explicit corrections and fact-check answers, appends his words (`save_owner_words_to_memory`), changes his directory in `truth/` by his words (`change_directory_entry`), keeps his instructions (`apply_owner_instruction`), deletes what he says from his memory (`delete_from_memory`) and acts
only on the owner's explicit request (in the chat, or through an agent's `change_todo_item`) or on the auto-add
permission. Each tool's description says what it is for, within 600 characters (all within 16,000: `mcp-descriptions.test.ts`); `tool()` opens it with "His token only." for a tool his token alone may call and ends it with its tool page (`fetch("ask/<tool>")`) when it has one, so each fact is written once; the rules every tool shares are said once, in the server's instructions.

- **Tools:** read-only: `read_events_since_cursor` (Events, below); `read_open_todo_items`, read from Reminders; the status reads
  `read_life_status`, `read_processing_runs`, `read_memory_changes`, `read_observation`, see `docs/status-reads.md`; `read_pending_owner_requests` (what waits on his word, from host's `readOpenRequests`: every open ask in one shape (his agents' requests, who a voice or a person is, whether a step is done), what is broken first, `limit` cards (default 50) from the first or `after` a card's ref (or, with a push's `pushId`, just that card, none once answered), with counts by group and `waiting` (the badge), each request's `isWaitingOnOwner`, and its read version (`ifNot` it: only `{version, unchanged: true}` while nothing changed; `read_matters` too, which never waits on the embedder for icons); a voice that the voice server asks him to name is among them (`voice`, answered through `answer_request_for_owner` and forwarded to the voice server)) and the memory reads. Writes: `correct_memory` (a memory correction, the voice server
  writes all go through `writeVoiceServer`, `apps/server/src/voice-server/voice-server-call.ts`) and `change_todo_item` (through `changeTodoItem`, with the owner's words
  in `said`, or an `obs` for the auto-add permission) and `change_directory_entry` (`host/acts/change-directory-entry.ts`: `said` his words, one `kind` (person, organization, project, area, goal, may_keep, me: me.md's first paragraph or his `called`) and `action` (add, edit; a goal also remove and reorder, replacing `## Goals` whole, his goals' words untouched; a reworded goal keeps its projects unless the change names them, and one made for goals that changed since (`goalsShown`) is refused), a person's or an organization's picture pick (`pictureFrom`, also his app's picture sheet, `said` the words of the tap); checked by `integrity` on a copy of `truth/` first, then written, committed in his data repo with his words and kept as told-life (`said` only); owner's token only; never deletes an entry but a goal, nor edits a person's birthday, projects or chats) and `apply_owner_instruction` (`host/http/tools/instruction-tools.ts`: his instruction kept and applied through `applyInstruction`, `memory/matters/apply-instruction.ts`, the one way in for every agent tool server, the main session's and `bun life instructions add|replace|end` included; its scope in his words and a code effect only where code enforces one (`about` its subject); `via: "tap"` when he set it on his screen; owner's token only; `read_instructions` reads them grouped by the code effect's subject, his words alone under Everything, `history` adding the lines replaced or ended) `submit_request_for_owner` (an agent's question to him as one card, or from his own app's token one asked as `owner` (`OWNER_ASKER`), the one way a session sends a message for him (his word of 19 Nov 2026), `memory/needs-owner/submit-owner-request.ts`'s `submitOwnerRequest` (its rules: `OWNER_REQUEST_RULES`, short, each part's details a `fetch("ask/<name>")` page, `memory/owner-requests/owner-request-pages.ts`; a question ends in a ?, a label is at most five words, else it is refused with the reason and the page to read; its `context` is required Markdown (1,200 characters of its own words at most) and passes the card self-check's gate (`loadProblemOf`) and each of its `life:<ref>` links must name something `fetch` opens (`contextProblemOf`), and `read_pending_owner_requests` gives each card's links with their kinds (`lifeLinks`); `needs`, `doneSeenBy`, `plan`'s steps and an option's marks are published loose and checked by `Ask`, so a new kind never changes the arguments; a plan only as `plan` steps (`gathered` with it), never a numbered list in `context`, required on an assignment's first card (`fetch("ask/plan")`); a part the asks contract parks, `drafts` or an option's `cost`, `effect` or `pick`, is refused like any unknown key: `docs/glossary.md`, "not built"), returning its id and, to an agent, an events cursor; an agent's card (at the agent tool server or a paired agent's at the connector) comes back first as its card preview, asked only when repeated unchanged with `previewed`, his own card (his app's, the main session's) at once with `shown`; or its withdrawal, by the agent that asked) and `answer_request_for_owner` (`{ref, options, note?, person?}`, owner's token only, an unknown argument refused: his answer to any request, `memory/needs-owner/answer-owner-request.ts`; a request's first answer stands; his pick of its `looks` option alone makes Life look in his accounts for the card's amount (`host/owner-requests/done-seen.ts`): seen, the card ends, and its `requestForOwner.answered` carries `slip`, the ref of its slip in his Photos (`payment-slip:<id>`, `memory/owner-requests/payment-slip.ts`); not found, it is open again, its `doneSeen` saying so, and the watcher looks every 5 minutes while it is open; the only payment of that amount naming someone else is put to him (`maybe`), his next pick its yes; on an access card (`doneSeenBy: "access"`) the same pick is his "Show on my computer" (`role: "show-on-computer"`): the permissions helper reads the computer's statuses and places the next missing step as a computer handoff in Life's menu bar / tray (`LIFE_STATE_DIR/computer-handoffs.json`, acknowledging back to the phone without opening permission prompts or System Settings by itself; only an explicit click on the computer opens the live missing step or System Settings pane), the card staying open, each step ticked and the handoff updated or cleared as the watcher (every minute while an access card or handoff exists) or his next pick sees changes, and seen once all are done (`host/platform/mac-access.ts`, `host/platform/computer-handoffs.ts`); on a Messages automation fix ask, "Show on my computer" (`role: "show-on-computer"`) only places the missing permission step (returning an access-ready notice without sending anything if live access is already complete), while the live test runs only on his tap of "Check Messages again" (`role: "run-check"`); no option with `note` is his own answer, sent to its agent; Hand over on a your move card asks the agent service to start an agent with his words (`note`, else the goal) as its brief (`said`), through `change_registered_agent`'s start) and `save_owner_words_to_memory` (`{said, asked?}`: appends his verbatim words to `memory/told-life.jsonl`, `memory/units/told-life.ts`; offered only while the `told-life` source is on, refused for an agent's token). `change_todo_item` exists only while the to-do list is on.
- **Words of his screen** (`screen-words:…`) are deleted by one hit, a time span or an app's span, alone: they are in no unit, so nothing else goes but answers citing them.
- **Deletion** uses `delete_from_memory` on the owner's token, the main session on his words in `said`, or `bun life memory delete '<json>' [--dry]` (`OWNER_WRITES`: a registered agent is refused). Search first if needed. Use `refs` for whole items and `cuts` for phrases (`{ref, quote}`). A cut and a whole deletion cannot name the same item. The preview lists dependent copies and `retained` matches by wording alone. Include only intended matches in `refs` and preview again. A matching `mev_…` opening hides its matter. A `quiet:…` ID covers one revision. Repeat the same request with `confirm` to write. A changed set gets a new preview. Source stores and backups stay intact. People, projects and areas use `change_directory_entry`.
- **Ask Life:** `ask_life`, his app's token only (the send guard refuses it to an agent): his words, the photos and files he attached (each uploaded first to `POST /files`, his token only, of any size, streamed to disk and kept by its sha256 beside the agent service's store; `agent-service-reads/ask-files.ts`), and his screen's refs to the main session (`agent-service/main-session/main-session.ts`) over the agent tool server's loopback path (`/main-session`, the local key), each ask a thread entry (its files in `thread_entry_file`, in his order; the answering agent gets each file's path; `GET /files/<id>` gives back one his thread still shows, and `GET /files/<card>/<n>` a card's draft file `n`, as stamped when asked; `?form=thumb` a tile's picture of it, a video's first frame by ffmpeg, made in a throwaway folder and never kept, none where ffmpeg is missing); a follow-up steers the active turn. Only a refused steer waits for another turn. Accepted steers identify the original answer entry with `replyEntry` in the stream and in settled phone history. No mark says Life got an ask: it always does, and his phone shows it thinking (his word of 4 Dec 2026); Life's 👀 means only work handed on. While streaming, the connector sends message-free progress every two seconds. The latest page includes deleted entry IDs and, for the paired phone, their original ask keys, even for older history. The phone drops those entries, unused files and pending retries on refresh. After a drop the active phone reads the conversation, matches a finished entry by its phone-only `askKey` UUID, or rejoins with the same key. The phone skips the prefix already drawn from the same key’s ordered replay, keeping partial words and never repeating a reaction. The delay doubles from one second to a maximum of thirty seconds. Stop cancels reattachment. A turn runs as long as it works. A steered follow-up gets its own answer as soon as Life has one. An interrupted ask comes back with `code: "interrupted"` (`canContinue` in the thread) and Continue sends new words with `continues`, never the same ask again. The session's lines come back as progress notifications (steps, words, checked answer blocks, Life's reaction) and the call ends on its answer: its Markdown after its last tool call, each block checked when its fence closes and dropped when it fails, with its acts. With no words: his Stop, his reaction to an entry (kept on it, never his word for an act), or his presence, which warms the runtime without starting a turn. It acts on his words through its agent tool server (`agent-service/registered-agent-tools/agent-tool-mcp.ts`, served by `agent-service/registered-agent-tools/agent-tool-server.ts`): cards as his own, his word about his agents (`hand_over` included), his words to one agent (with the kind of work handed), corrections and a matter done, with his current or recent words as evidence for `said`; sends stay a card he taps. It reads an assignment's record (`read_assignment`) before asking its agent. On his Mac, a session of his relays his words verbatim the same way (`bun life ask '<his words>' [--matter <id>]`, his yes of 8 Dec 2026: a parity run, Life handling his ask while that session watches); refused under a registered agent (its tools' `LIFE_AGENT_SERVICE_AGENT`, `UNDER_AGENT_ENV`).
- **Messaging** (`host/http/tools/messaging-tools.ts`), his token only, any of his apps, never an agent (`isHisOnly`;
  agents keep `read_chat_history`), offered while a messaging source is on but `read_chat_list`, always there (no source: no
  chats): `read_chat_list` (the chat list, `host/messaging/chat-list.ts`), `read_messaging_chat_page` (a chat page, `host/messaging/chat-page.ts`;
  each file, link image and sticker as a chat file token, `core/chat-file-token.ts`, served by `GET
  /chat-files/<token>?form=full|thumb|playable|lottie`, his token only, `host/http/chat-files-routes.ts`),
  `read_message_versions`, `search_chat_messages` (the chat search index, his hidden messages never hits),
  `adapt_message_to_chat_language` (`host/messaging/translate-text.ts`),
  `read_voice_note_transcript` (a voice note's timed words from the voice server) and
  `change_local_chat_state` (Life-only chat marks through `changeLocalChatState`, `host/messaging/chat-marks.ts`; a reversible write, each
  mark one action-log line naming the app; also Ask Life's on his words, and `bun life chat-marks '<change>' --said '…'`
  in his own sessions). Either paired owner app (`phone` or `macApp`, `isOwnersApp`) can use `act_in_chat`
  (his chat acts, `actInChatByHisWord`, `host/messaging/chat-acts.ts`: unreact, unsend, read, typing), `reconnect_messaging_network`
  (signing in to a network that needs it via `reconnectMessagingNetwork`, `host/bridges/network-sign-in.ts`, its bridge added first
  where it isn't yet; never takes app keys, never swaps a working login), `remove_messaging_network`
  (removing a bridged network's bridge files with `confirmed: true` via `removeMessagingNetworkFromApp`, keeping archived messages), `mint_pairing_code` (`mintPairingCode`,
  `host/connector/oauth.ts`: mints a fresh 5-minute one-use ordinary-app pairing code, never phone authority, annotated destructive),
  `sleep_host` (`sleepHostNow`, `host/platform/never-sleep.ts`: with his "Are you sure?", never sleep lifted and his computer put to
  sleep; his yes of 21 Dec 2026), `change_ai_account` (`host/http/tools/ai-account-tools.ts`: with his "Are you sure?", one
  saved limit reset used or usage access allowed on one AI account, his yes of 22 Dec 2026, or T3's OpenRouter runtime
  turned on, his ask of 24 Dec 2026), and a typed card, asked through
  `submit_request_for_owner`'s `typed` part and answered through `answer_request_for_owner`. `fetch("chat:<source>|<chat>")` (a `life:`
  link in Life's words) opens the chat as agents read it (`read_chat_history`), never a Messaging read.
- Settings' writes outside the gate, owner's token only (or the main session at its agent tool server on his words): `open_mac_setup_step`
  (`host/setup/mac-steps.ts`'s `openMacSetupStep`: a Mac step's pane on his Mac, a notification, `waiting` until its status
  changes; nothing changed itself), `revoke_paired_app` (`revokePairedApp`, `host/connector/oauth-store.ts`: his tap's
  `confirmed`, or his typed words at the door; the app's tokens refused from its next call, its phone's Mac link gone;
  annotated destructive) and `change_design` (a thread design basic). `read_settings` lists the Mac steps with their
  statuses and his paired apps. Keys and sign-ins are never connector arguments: Mac steps only.
- `correct_memory`, `answer_request_for_owner` (a `same-person` merges two people) and `delete_from_memory` are annotated destructive so clients ask first. `change_todo_item` is not (a remove goes to
  Recently Deleted, nothing is lost), so the agent uses it unattended.
- **Events:** MCP's Events extension (`io.modelcontextprotocol/events`, SEP-3415), by poll and push, never webhook: `events/list` names
  `message.received` with the arguments an agent filters on (`person`, `channels`, `chat`, `from_me`, `account`, `is_group`, `text_matches`),
  `events/poll` returns what matched past the agent's cursor: who, where and when, never the text (`events.ts`).
  With `wait` (ms, at most 50 s) Life holds the poll until there is news, its deadline, or the client goes
  (`pollEventsHeld`): re-polled when its event's file changes (the requests file, the archive's arrival stamp for
  messages, `chat-sync`'s stamp for `chat.changed`), and every 10 s whatever (the only look for channels).
  Push (`events/stream`, `streamEvents`, his pick of 9 Dec 2026): one long request per subscription, the same reads
  from the cursor it reached; `notifications/events/active` first (and again on a gap), each event as its signal
  brings it with a cursor safe to keep, a heartbeat with the cursor every `heartbeatMs` (asked, clamped to 5–50 s;
  30 s by default) with nothing else sent. It ends when the client goes or its token expires (an hour at most, so an
  unpaired app hears nothing more); at most 32 streams at once.
  On his Mac, `bun life events wait <event> ['<arguments json>'] [--cursor c]` holds it as the owner, hold after hold,
  until there is news (`waitForEvents`), and prints it: how a session of his outside the agent service (a T3 thread's watcher)
  is woken. It ends once its caller is gone (a closed ssh), on a Mac. A card's id in place of the event (`bun life events wait dec_…`) waits on that one card, whoever asked it: his answer, a change he asked,
  its lapse or withdrawal, at once when it came before the wait (`readCardEvents`). An installed Mac runs `events`, `pair` and `visual` by hand too:
  `/Applications/Life.app/Contents/Helpers/life events wait …` (`isHandCommand`). `life visual <file>` draws a card's visual as his phone will,
  at four card widths and in large text, before it is asked, and names cut or colliding words (`visual-command.ts`). A read with its own cursor: the agent service's agents waiting on the same events wake as before.
  `call.ended`, `payment.booked`, `stay.arrived` and `conversation.recorded` are the agent service's own events, for any paired agent (his yes of 4 Dec
  2026; `channel-events-poll.ts`): the same readers, filter check (`filterRefusalOf`, `wait-filters.ts`) and facts as
  an agent service wake; a call goes once its words are heard, with its turn refs (`fetch` one with `at`/`until`). Their reads
  look back days, so their cursor is the poll's start and the ids already handed, each kept 36 days. Its
  `channels` are the apps he turned on, readable this second or not (one briefly unreadable keeps its place). Any
  paired app may poll. A paired agent hears how its requests settled since the cursor returned by `submit_request_for_owner`.
  In `requestForOwner.answered`, `answer.via` distinguishes an automatic sign-in (`auto`) or a scheduled send under a standing grant
  (`standing`) from a fresh answer by the owner. The event carries no grant ID. With `doneSeen` alone, Life observed completion.
  The agent also hears `requestForOwner.lapsed` with its `onSilence` or `requestForOwner.withdrawn` with the reason (another card took its place, `replacedBy`, or he answered in its
  draft's chat himself or mailed its recipients: the watcher reads each open draft card's chat, and his sent mail, every 30 s, `withdrawDraftsAnsweredInChat`), all in one page (`settledBetween`). A card with a draft into a chat another asker's open card holds waits on it (`waits` in the result: `on`, `until`, `why`; state `waiting`, not among his open requests): the holder hears `draft.contested` (a registered agent, at once, facts only), reads it (`read_contested_request` at its agent tool server) and yields (withdraws its own), merges (`merges`: one card for both) or keeps (`keep` with `why`; the waiting card's agent hears `draft.kept`); silent 10 minutes, it is asked with `replaces` (the card shows "replaces an older draft"), and his Send of a card withdraws the other cards into its chat (`replacedBy`, heard as `requestForOwner.withdrawn`; of two messages of his, asked for or shaped, neither, `isReplacedBySendOf`); a send that runs holds the chat. The main session's card, asked on his words, waits on none: every other asker's card there is withdrawn for it at once (not one he edited or had changed), and while it is open an agent's new card there waits until it settles or passes its deadline (`until`). The same asker's second card into its own card's chat, or a card into a chat where one waits, is refused. A paired agent or his own app's session is not woken: it reads the result's `waits`. A source has events when its descriptor has `incoming`. `read_events_since_cursor` is the same poll as a
  tool, for a client that can't send `events/poll` (a Claude app's mod, ChatGPT).
- **Auth:** every request needs a JWT for this resource with `life:read`, from Life's own issuer, the only one
  (`apps/server/src/host/connector/oauth.ts`, at `<origin>/auth`: an app is approved with a pairing code
  from Life's menu, "Pair an app", or minted for an ordinary app on his phone via `mint_pairing_code`; PKCE, one-use codes, refresh tokens replaced on use and kept 90 days (a used one serves one more time within a minute, for an answer that never arrived), its key in
  `LIFE_STATE_DIR/oauth`), checked by `ownerTokens` (`apps/server/src/host/http/auth.ts`).
- **Logging:** a refused token (not a missing one, never its body), the SDK's own rejections (`onerror`) and invalid
  arguments (`tool()` validates them itself) are logged as `mcp.call` with `error`. Nothing reads a response back.
- **Origin:** this Mac's loopback (`http://127.0.0.1:46200`) unless a tunnel set one, worked out at read and never
  written (`connector`, `host/connector/connector-http.ts`); the iPhone app reaches it from anywhere through the Mac link. A tunnel's: the
  web address (`host/http/web-address.ts`), or an address the owner set up himself. Docs write it as
  `<your connector origin>`.

## The only sends

What leaves the Mac, sends included, is listed once, in [SECURITY.md](security/what-leaves.md#what-leaves-the-mac). Each output
Life can turn on or off (Reminders, the Past calendar, the appointments, the connector, the backup) is an entry in `OUTPUTS`
(`apps/server/src/core/outputs.ts`): its name and its switch, asked with `isOn`, and `off` says why one does nothing. Its own module
reads the rest of its settings. How the report and the alerts go out:

- To the owner only (`apps/server/src/host/outputs/report.ts`). The nightly report is kept as a page in `LIFE_STATE_DIR/reports`, with no
  notification, and mailed from his Google account to itself when `nightlyReportAccount` names one: one try a night, its outcome in the schedule's
  record (`reserveNightlyDelivery` before the send, `recordNightlyDelivery` after); one that didn't go is broken setup until the next goes or he turns it off. Every alert is a notification on the
  computer, never an email; the log's `email.sent` means it was shown.
- What lasts is broken setup, told on his phone, or on the computer when no phone can be told (`lookForBrokenSetup`): the
  parts it checks itself, a night out of tries, a run holding the lock over 3 h (never while offline), and every card red on
  the status snapshot past `RED_CARD_DEBOUNCE_MS` (`redCards`, `recordRedCards`), each once, under its cause, and only as fresh as the tick that saw it. Amber and idle cards say nothing.
- What happened and is over is an alert on the computer, once: a failed action on his own matter tap (an agent or session
  that asked one owns its failure), a crash loop that ended before a tick saw it, a spoken request that got no answer (`pastCards`).
- A crash of any `bun life` command (thrown, or a promise nobody awaited) is a `run.error` line of step `crash`; the
  daily triage reads them.
- Every send goes out once per key (`sendReport` skips one whose keys are all in the last 8 days of `email.sent`).
- A registered voice ask gets a `thread.heard` receipt and a separate `thread.answered` or `thread.failed` outcome
  with distinct opaque push IDs. A [Pendant press](voice/pendant.md) gets local feedback first. A press always
  starts a turn, in silence too. The push payload never carries his words. Voice asks come only from the voice server, so without it there is none to push.
- Each agent's card the gate delivers: its own push, `requestForOwner.new` with its `pushId` (`pushNewRequestsForOwner`, `host/owner-requests/owner-request-push.ts`);
  Life's own requests push nothing, except a broken setup's one push (`lookForBrokenSetup`). Each kind's level is his `notifications` setting (off sends
  nothing), and no push carries a badge: the app counts what waits on him itself. The first run pushes nothing. Never a title,
  name, question or ref: his phone reads the card and writes the notification's text.
- With Draft my replies (`messaging.agentReplies`) enabled, a reply matter (`reply:<chat key>`) opened by the arrival
  observer when a reply is owed routes to a worker on his default agent runtime even while Only what I ask for is on
  (`agent-service/wakes/arrival-route.ts`); off, no worker runs for it. The ordinary request gate and notification path
  handle the resulting draft card. An agent's card into an `off` chat pushes nothing and a `quiet` one's is passive
  (`pushNew`, both card paths).
- Into a chat: only a card's draft (text, files, a reply, a reaction, mentions, as the chat allows; a chat gets each file as its own message, the text on the first; bubbles one by one, 1 s apart; an edit of his own message with explicit phone approval even on direct asks, or a typed card's forward), exactly as shown, into the one chat Life resolved when the card was asked, once, when
  he picks its one `outgoing` option alone through `answer_request_for_owner` (in the app, or with Send on the card's notification, on his phone or Watch; any other client holding his token can answer it too) (`answerSubmittedRequest`, `memory/needs-owner/answer-submitted-request.ts`; `memory/owner-requests/draft-send.ts`), through
  Life's own bridge for that network (a new 1:1 WhatsApp chat is opened by its number first), or, for iMessage, through
  Messages.app (a new 1:1 chat is made by its first message, to a full number or an address, never by SMS; text, or each file then its text, each its own message; a reply, a reaction, an edit or an unsend only through
  iMessage automation after its live test; never a mention; confirmed by the sent row in chat.db), or, for mail, through gog's Gmail from one of his Google accounts, or Mail.app from any other account it has (plain text) (a new mail or a reply in the thread of one message; never reply-all, quote, signature or tracking; `bun life connect-google <account>` if gog says it lacks Gmail send). What the chat takes besides text is its send path's `takes` (a bridge's room features, Messages.app's, mail's), the one rule its refusal and `read_chat_history` (with a `chat`) both read, checked when asked and again before the send; each file is read once more and must match the
  digest the card showed. The outcome (`sent` with the sent message's id and, for a draft whose files went as several messages, `moreEventIds`; or `send-failed` with why, which may
  say it may have gone) is written on the request and reaches its asker in `requestForOwner.answered`. A send that ended `not sent:`
  (nothing went) voids his answer: the card is open again, and only his own new answer sends it (once per answer; a
  repeat of the same tap, by its `answerKey`, returns the stored result and sends nothing); a send that ended `may have
  gone:` stays answered and is never retried. A draft of Life's sent outside its chat is not sent when anyone wrote there since the card was asked
  (or since the message that last stopped it), his own messages included (the archive's copy can trail the network by its
  copier's interval); his own words and a draft sent from its chat skip that check (`isChatCheckedOf`), and mail has no chat. Nothing goes on silence or with his words added. Networks without a linked bridge of Life's don't send: a text draft into one is still asked, its chat read from the archive alone, stored with `sendBlocked` (why Life can't send now), his to copy and send himself; its card has no outgoing option, and Life never sends it (`resolveDraft`, `outgoingProblemOf`).
- Send on his ask (his ruling of 21 Dec 2026): when he explicitly asks the main session (Ask Life, Hey Life, Siri) to send
  a message, it may ask its own card with `sendNow` (quoting his words of that turn); Life answers its one outgoing option
  at once for him (`via: "ask"`, `sendCardOnHisAsk`), through this same send with every check above, unless his
  "Always ask before sending" (`ask-before-send`) holds there, it is a mail with `cc`, Life can't tell exactly
  who it goes to, or his "Hey Life" request closed because he turned to something else: then the card waits for his Send. While another message is being sent there the card is refused; the same draft again in one turn returns the first card and its outcome. Never for an agent's or Life's own card. `acts-and-sends.md`.
- His Undo of a sent draft (`undoAnswer`, `answer_request_for_owner` with `undo`, his token only): a Matrix redaction on bridged networks, or an iMessage unsend within 2 minutes when iMessage automation is enabled (`apps/server/src/sources/imessage/imessage-app.ts`), only where
  the chat's own features allow a delete for everyone at that moment (`unsendLineOf`), reported deleted once the channel
  confirms. Mail has none.
