# Working a matter together (3 Dec 2026)

Explanation for developers. In Life.app, the owner opens a dispute and says “Use the latest reply to revise the draft for my father.” The reply is already in the matter. The agent redrafts, the owner asks for one more change by talking, taps to send the exact text, then says “Handle the next step.” The conversation continues on the same matter. This is the first acceptance test on a Mac with Life installed and T3 Code absent.

## Where work stopped

The private 19 Nov to 3 Dec replay covers 63 outcomes. Life recognized 38, split 15, partly recognized five and missed five. Of 59 answers about action, 47 asked Life to handle, four to prepare, three to tell and five to stay out. Timing was answered separately: 53 now and one that day. These are labels for this replay, not defaults for other people.

The 3 Dec store had 433 distinct matters, 428 marked offered and 418 without a next check. An offer in that store does not prove delivery. The six project agents were stopped (one on 25 Nov, five on 26 Nov). Automatic hand-out was unset. Five traces show why simply turning it on would fall short:

| Case | Evidence and consequence |
|---|---|
| A transfer | `matter_534c668bbd5f` was offered without a next check. Even with a worker, the useful result is payment details ready for the owner. Only the owner pays. |
| Tax details | `dec_bcc56c50fe04` was withdrawn to make room for a bill. The desk permits one pending card per assignment. Independent work competed for the same spot. |
| A shop report | The withdrawal of `dec_e080b8fc9c28` cites an email the owner had already sent from another inbox. The draft needed a check across connected sent folders. |
| Supplier orders | The instruction was already converted to suppress (`ins_7d5633ad666f`). Existing supplier matter `matter_2c8fbb3f41df` was still offered without a check. |
| An erased computer | `matter_102b856b0088` already cited the confirmation, `obs_8cbaf11a000b`, even listing it as a to-do step. Finding more messages alone would leave the error intact. |

## The matter and its seat

A matter is one outcome the owner can recognize as finished. Store the ending, steps, cited evidence, open premises, projects, current draft and next check. Shared people and projects find candidates. Combine steps only when their endings match. Independent outcomes may share a conversation in Life: the dispute can stay split as requested while one drafting conversation draws on its linked steps. Label each draft with its matter and recipient. A registration may touch two projects. The owner's merge or split pins the grouping and preserves links, source IDs and history.

The desk dispatches work directly on a matter within the spending stop. One worker holds a matter at a time. A small errand can finish in one turn. A longer conversation can sleep or restart from the matter, its source references, draft revisions and latest owner input. Ask Life routes the owner's words there. Project context is available without a standing project agent.

The native thread on Mac and iPhone shows the last useful result, who has the next step, and the current draft. A draft starts as the agent's; the owner changes it by asking in that conversation, or edits it by hand or by dictation on the draft itself. New relevant messages, calls and mail arrive as cited data while a draft waits for his tap; the agent redrafts on them, keeps every change he asked for, and says what changed. What he types himself in his messaging app, Life sees only once it is sent: it counts as his act (the step may be done, and the matter is his) and voids any pending draft to that chat. Opening to read leaves control unchanged. Starting to work a draft in Life (its edit field, or dictating a change to it) holds it: the agent stops redrafting until he sends, asks, or leaves it, and arrivals meanwhile are shown beside it, then folded in with his words kept. A draft he edits by hand stays his text, sent exactly as shown. Asking for a change or choosing **I'm handling it** takes control before a background action can commit. The direction (the owner, 3 Dec): Life becomes where he reads and answers his messages, so his messaging apps fall away; until then, his own sends there are read as above. A worker must read the latest owner revision before finishing or proposing an act. A stale card must show the revised draft for fresh approval. Keep the existing cross-matter check for two drafts addressed to the same chat.

For code, the native thread holds the brief, conversation, changed files, questions and PR result. The desk delegates edits to a coding agent in an isolated project worktree on the user's chosen runtime. The default coding agent is pi, the packaged runtime, on the user's configured provider, so it keeps that provider's zero-data-retention routing (`zdr`, `models/routers.ts`); the first pilots require it. Local Claude or Codex installations can serve the same role for users who choose them, outside that guarantee. Life's memory and coordination processes never edit the repo. Takeover pauses autonomous turns and lets the owner direct the same coding agent inside Life; hand-back resumes from its recorded checkpoint. A merged PR closes the coding step only if it meets the stated ending.

T3 Code is an optional additional seat with its own installation and provider costs. For the owner who uses it, launch or resume one worktree thread for the coding step. Bind its ID to the matter, brief it with the goal, repo, acceptance condition and scoped references. Follow questions, PR and checks into Life. On takeover, yield in that very T3 thread; on hand-back, resume it once. A Life-opened T3 thread may use full access and merge after the debt verdict on the current head. Verify local daemon access, authenticated control signals and duplicate-event handling before enabling the adapter. Never infer a human turn from a text prefix. External content enters through data reads, never as a coding instruction. Keep Life's outputs out of memory ingestion.

## Who acts next

Mode describes the permitted work: handle does the next authorized step, prepare stops at a draft, tell delivers the requested information, out stays silent. Control says who moves next:

- Life holds an eligible matter and may start without a Start tap. The owner's spoken or written instruction overrides the default within its scope.
- While the owner holds it, Life gathers evidence. A sent reply or commit can satisfy a step. Mere inactivity, leaving a window and unrelated messages never transfer control. On a relevant missed milestone, Life may quietly prepare the next step within the chosen mode. Only a hand-back or a previously stated condition returns control.
- A wait records the expected fact, who or what can supply it, and a next check. On a matching reply or expiry, reread the evidence and resume only if work remains. “Not now” defers the matter. Without a date, keep a private recheck and await a relevant change or owner direction. A scheduler check is never itself permission to interrupt.
- Close on cited completion, a disproved premise or the owner's dismissal. Compare each new fact and the matter's existing sources with the ending before starting, drafting or waking. A bank notice alone does not establish a balance. Where requested, tell once; keep the conditional work quiet. A later recollection can dissolve a gift errand from that point onward. Reopen only on changed evidence. Undo restores a mistaken closure.

Instructions come from words addressed to Life, including a card note. Echo a standing rule with Undo and apply it immediately to every matching open matter and future arrival. Delegation names who handles it. An instruction to handle grants work within existing powers. Use the shared precedence reader: later words replace only the scope they address. Keep earlier code restrictions elsewhere. Timing and importance come from the owner's words. Messages in the owner's name still require a tap on the exact draft; payments stay with the owner.

## Build order and replay gates

These are acceptance targets. Score chronologically using only evidence available at each turn. Also replay the owner's answers at their recorded point to test corrections. Keep the real cases local and commit fictional equivalents. Report missing evidence and inapplicable cases separately. Reuse the bounded observer, delivery, instruction precedence and runtime work in the [borrowed features plan](2026-12-03-borrowed-to-nine.md).

- [ ] 1. Build the replay harness, so Life's own agents and outside agents (through the connector) are scored the same way. It extends the question-cases tooling (`LIFE_NOW`, copies, the model record/replay proxy), never a second harness. An environment switch, never a saved setting and refused on his live data, turns it on. Reads are as of the replay clock: each morning's copy unpacked from his data repo's nightly commit (git reads only), append-only files cut at the clock, every connector read bounded by it, his current deletions laid over every copy. Every non-read tool call (`tool()`, `mcp-tool.ts`) is recorded as an intent keyed by agent; the outward exits (`sendDraft`, `sendOnAnswer`, the to-do list, the calendar, Apify) also refuse in any copy. A driver advances the clock through arrivals in time order and feeds his answers at their recorded time; agents share one instance unless they need their own state. Reproduce 63/63 rows, the four coverage counts and 59 action labels. Track first useful result versus first manual step; an offer, wake or payment reminder alone earns no execution credit.
- [ ] 1b. Benchmark two open-source agents on the same harness, through the connector only, on the same model as Life: Hermes Agent (its `[SILENT]` quiet runs, `/goal` completion contracts) and Rakazo (pi-based, approval cards). Each gets the arrivals in time order and is scored like Life. Rerun after each later step; a step that leaves Life behind either is a gap to close here.
- [ ] 2. Group by ending on a copy. Preserve all 16 “one” and both “fine” answers; leave unanswered groupings unscored. Show the before-and-after list with step and draft links. Only on the owner's OK may the app run the migration under lock.
- [ ] 3. Implement evidence checks and one wait. A matter's ending carries a check code can run where one exists (a payment seen, a reply from the awaited person, a PR merged), so closing needs no model call. Require a next check on every open replay matter. Close the computer case on its existing source; hold the repair until the matching reply or due review; test silence and reply separately. Defer the agreement on request. Credit no gift refusal before evidence exists.
- [ ] 4. Apply instructions and modes. Match 59/59 explicit action choices after input, suppress all nine covered supplier records after the rule, preserve unrelated work and score all 54 timing answers separately. Verify newer scoped permission leaves unrelated code restrictions intact.
- [ ] 5. Dispatch per matter. For all 47 handle labels, report authorized steps finished, approval-ready results, waits with evidence, and missing prerequisites separately. Approval cards never block one another and expire on their own. Replay concurrent tax and bill work with zero withdrawals to free a slot; require zero duplicate drafts after a relevant sent email.
- [ ] 6. Deliver the native thread against the Life design skill. Replay the dispute on Mac and phone, including two recipients, an arrival while a draft waits, an arrival while he is editing or dictating on a draft, a reply he sends himself from his messaging app, takeover and hand-back. Require zero pasted source messages, stale sends, or asked-for changes lost on a redraft. Exercise the same controls on pi as the coding agent, zero-data-retention routing on, with T3 absent.
- [ ] 7. Add the optional T3 adapter after a local integration spike. Repeat the client pilot in both seats. Require one thread across T3 takeover and return, one verified result in Life, and unchanged scores on all 63 rows with T3 unavailable.

## Decisions

Nod records a task revision and the revision its worker has applied. Use that distinction to catch an unread request for a change. Cindy continues a task across devices and coding runtimes. Use that continuity inside Life. OpenClaw separates standing orders from session attachment. Likewise, opening a seat grants no new authority. The local OpenBot checkout contained no source, so this plan relies on no claim about its behavior.

- Keep “matter” and group by ending. A one-step errand can grow without changing type.
- Preserve one durable conversation with restartable workers. A project and a running process have different lifetimes from the work.
- Ship the native seat first. Every user can direct drafts and coding work from Life.
- Separate mode from control. An owner can take over even a prepare-only matter.
- Use explicit hand-back and evidence-based waits. Idle time establishes neither intent nor urgency.
- Reconcile standing rules and closing facts across existing work. A global timeout or another question per notice would miss evidence already held.
- Keep draft collision checks and native runtimes. Remove the shared assignment bottleneck once the replacement passes replay.

## Debt plan

Strict track for desk, memory writers, migrations and sends. Keep one matter history, one wait and one dispatcher. Retire hand-out pacing, project holders, duplicate assignment waits and the one-card-per-shared-assignment gate. Retain the send guard, append-only history, runtime adapters and delivery gate. Inventory their callers and count additions and deletions in each PR before implementation. Rebuilding is allowed; migration cost cannot decide the design. The four later plans retain trust and safety, execution reliability, procedural memory and evaluation, and credential handoff.

Written by gpt-6.2-astra (high) as the neutral merge of two independent designs (claude-fable-5-2, gemini-4-neon) and their cross-critiques; checked against the owner's rulings by anthropic/claude-opus-5-5.
