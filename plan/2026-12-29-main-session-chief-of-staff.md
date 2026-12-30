# The main session is a chief of staff: it answers, hands on, and is free again [READY]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/chief-of-staff-plan
Work-Outcome: The owner's next words find the main session free, work he hands on really starts, and nothing of Life's lands in the thread while it is answering him.

## Goal

The owner, 28 Dec 2026: "the main thread is not meant for any long-running work, and it's always pretty much idle waiting for something and just reacts and kind of like is a coordinative between things and dispatches the work and talks to me directly. It's my right hand. … It can't be doing like any deep work itself and also it can't just be interrupted unless it's me that interrupts it." On a card that came while it worked: "this should have been queued and not steered … queued in a way that it would not even show up in the UI, it would wait for you to be done with your work."

29 Dec, asked whether "all digging" is literal: no. Quick lookups stay with the main session. He then asked for this plan, "properly unhobbled".

Replaces his 23 Dec 2026 rule that the main session finds whatever he asks to know "however many lookups". What he asks to have **made** stays a worker's.

## What happens today (live store, logs and session records, read only; numbers only)

**1. A long turn is often waiting, not digging.** 77 main turns, 26 to 29 Dec, the ones whose tool calls are on record:

| Turns | Count | Share of working time |
|---|---|---|
| Under a minute | 56 | 30% |
| Over a minute | 21 | 70% |

- 40% of the time in the long ones went on waiting: `sleep` after a handoff, the start call itself, a sign-in he had to approve (one turn: over 9 minutes), a recording still being written. Without that one sign-in turn it is 27%.
- Of 19 turns that handed work on, 6 then slept 40 to 100 seconds to check on it.
- Without their waits, 15 of the 21 would still pass a minute: files, web pages, mail trails. That part is real digging.

**2. A start on a matter can go nowhere, and the main session is not told why.** `change_registered_agent` `start` with a matter took its full 20 s in all 3 cases since 26 Dec and came back `unconfirmed`. One of those workers was just finishing another turn and began 57 s after the ask. One began 5 h 50 min later. One never began: its matter closed first. Causes in code:
- `startOnMatter` never asks whether the worker can run. `startNewWorker` and `forward_owner_ask_to_agent` both do, and say why not.
- `selectWorkerOf` takes the matter's last worker, else the **oldest** one, busy, refused or not. One worker holds 29 assignments and runs one turn at a time.
- The receipt says `unconfirmed` and nothing about what happens next. `forward_owner_ask_to_agent` says it (`next`, `result`), and says not to poll.

So the sleeping is reasonable: the receipt gives the model a reason to doubt, and it checks.

**3. Things do land mid-answer, rarely.** Since 21 Dec: 5 of 99 workers' cards, 7 of 31 workers' results.

**4. The card of 28 Dec stopped nothing.** That turn ended on a Stop sent from his phone. No event can steer or stop the main session today, only he can. That stays.

## Model cases (made-up data, Opus 5.6, the real brief, stub tools)

Lookups before handing on, two runs each. "Today" is v43 with today's receipt, the others carry the receipt of change 1. D is what would land.

| Ask | Today | C: only the two rules reworded | B: says why, and what a worker is | D: B, after review |
|---|---|---|---|---|
| A mail trail over 9 months | 19, 17 | 3, 3 | 3, 3 | 3, 3 |
| Five hotels, prices on their sites | 18, 18 | 4, 3 | 4, 4 | 3, 4 |
| Plans in a repo | 8, 9 | 8, 8 | 3, 3 | 3, 5 |
| An old video in a chat | 11, 9 | 7, 7 | 7, 6 | 6, 7 |
| A failing backup | 5, 5 | 6, 5 | 3, 3 | 3, 3 |

- **Seven quick asks** (an appointment, a reply, birthdays, a message, a reminder, an opinion, a status): one run each. Every wording answered all seven themselves, birthdays with 7 to 9 lookups. None was handed on needlessly.
- **After a slow start:** today 7 and 8 more calls, with sleeps. New receipt with today's brief: none, twice. B with today's receipt: 1 and 2, no sleep. The receipt is the bigger lever here.
- **A sign-in only he can approve:** B and D asked him for it and ended, no waiting.

### Against his real asks (29 Dec, his request)

Every Ask Life entry since 8 Dec read; numbers since 21 Dec: 478 asks, 378 once obvious tests are out. 33 (7%) were said while a main turn was still running, 17 of those with over 30 s of it left, up to 6 minutes. 115 (24%) came within a minute of the one before. So he does talk to it in bursts, and a busy session is felt.

The shapes the first cases had missed, as made-up asks on wording D, two runs each:

| Shape in his history | Result |
|---|---|
| "Launch a new T3 thread on…", "tell that thread…" (41 mention a thread) | its own, both |
| A visual recap; what do you think of this call; a price; a note to save | its own |
| "Done soon?" on running work | its own, one look |
| "When you have it, put it online" on running work | to the same worker, no lookup |
| Cancel a subscription, disk use, a mixed list with one dig | the long part to a worker, the rest answered |
| Send it straight, no need to confirm | its own, sent |
| **Dig out a transcript, then send it, no need to confirm** | **handed on with a false promise: a worker cannot send without his tap** |
| **"I need to send a message to…"** | **sent at once, 4 of 4. Today: a draft, 4 of 4** |

The last two are why wording D changed (change 3). The last is not one phrase of D: taking parts out still sent in 2 to 4 runs of 4, so v43's own rule on `sendNow` was at its edge. With the final wording: a draft in 9 of 9 (two different asks), sent in 8 of 8 where he does say to send, and the transcript case says a tap is needed in 4 of 4. All 29 asks were then run once more on it: every quick one kept, every dig handed on, no wait after a handoff. The sign-in ask twice slept a few seconds for a link to print, then ended.

Small, synthetic, one model. It picks a wording; it proves nothing about his real days.

## Changes

1. **A handoff tells the truth at once.** For a start from Ask Life:
   - It returns when the agent service has taken it (a tick, 5 s at most), not when the worker's first turn begins. The receipt is `forward_owner_ask_to_agent`'s: `handed`, the assignment, `next` (starts now, or waits behind other work) and where the result goes. It counts as an act of the turn, as `started` does now.
   - A worker that can't run now is refused with its reason before anything is opened or told, as a forward is. The check is live: its AI (`runtimeRefusalOf`) and its folder. It covers a matter's present holder and a worker reused for the same brief, both returned unchecked today. The `cannot_run` record never refuses: only a finished turn clears it, so a refusal on it would lock the worker out for good.
   - **A first turn that fails before it begins is tried once more, then told in his conversation.** Found while building, and unlike what the plan review assumed: his unread words are given back and taken again on another assignment (`giveBack`), without end and without a word to him. The second try is now the last (`isGivenBefore`), and its report goes before the close, with `includeUnstarted`, because nothing can be told on a closed assignment. Only while the work was still waited for (`isWaiting`): a worker he stopped himself reports no failure. A provider's failure follows the same two tries. A connector's start has no handed work, so it stays silent.
   - Any other caller of `change_registered_agent` keeps today's stages.
2. **Work goes to a worker that can take it.** On a start, the eligible workers are ordered: not refused lately (`refusedSinceOf`), then free, then oldest. An order, never an exclusion, so one is always found and its real reason given: no duplicate worker, no false "no agent takes this matter". His own pick always wins. The matter's last worker keeps it, busy or not, unless refused lately. This lives in the start's `readTaker` alone: `agentForMatterInStore` also checks a running worker's own cards (`owner-request-home.ts`), and the automatic path does not change.
3. **The brief says what the main session is, and why** (`main-session.v44`, wording D with the two sending lines below). The two "wants" bullets become:

   > You are {{owner}}'s chief of staff: the one {{owner}} always talks to, so {{owner}}'s next words should find you free. While your turn runs, all else {{owner}} says lands inside it. A worker has your reach, starts in seconds, runs beside you and brings its result to {{owner}} itself.
   > So settle what you can settle quickly, and hand on what takes digging, a question as much as a thing to make. When a quick look turns into a dig, hand on what you found and end. A turn spent watching a worker or a sign-in keeps {{owner}} waiting for nothing: whoever has the work, or {{owner}}'s next words, picks it up. Only you can send at once on {{owner}}'s word: a worker's message waits for {{owner}}'s tap.
   > Anything to make (a page, game, document, report, code) is a worker's, the small and urgent ones too.

   The `sendNow` rule says which words are that ask. "When {{owner}} tells you in this ask to send a message (“tell Marta…”, “send it”), you may add `sendNow`…", then: "That {{owner}} has or needs to send one is not that ask: {{owner}} wants to see it first." His words, 24 Dec: "I said, I have to send, but I would want obviously to see it first."

   "What {{owner}} sees" tells it how to run an investigation inline, with updates "while a search is still running": the opposite. That passage becomes one sentence said before a look of several steps, the example a two-place check. Tools that wait for his own answer (a Face ID check, an unlock, a question to a worker) keep their waits. Messages, cards, reminders, settings and visuals stay the main session's, unchanged.
4. **Nothing of Life's lands in the thread while it answers him.** Server only, so iPhone, Mac and Android get it together:
   - **Workers' cards:** the gate puts off its *first look* while a main turn runs. A card not looked at is already out of the thread, the chat page and pushes (`DRAFT_READERS`, `pending`), and shows by itself after 10 minutes. No new state. The requests list, its count and the matter's page show it at once, as they do today before the gate's look: they list what he owes, and the asker reads its card there.
   - **What Life posts:** results, updates, late replies, notices, peers' replies. The entry is written as today. One shared rule (`entriesHeldByMainTurn`) keeps it out of `readLifeConversation` and holds its push (`sendOutcome`): its `words` are null (a file sent alone has empty words, and is his), it came after the running main turn began, and that turn is under 10 minutes old. Held pushes go as the turn settles, not a tick later; a held card with the next tick, 5 seconds at most. A read by push id needs no rule: no push has gone.
   - **News Life chose to tell now** (`told_now`): `tellNow` waits before writing the entry, on the same rule, as it already waits for a better moment. Once written it is never held, so news that rang his phone is always there when he opens it. No deadline needs storing on the entry.
   - **Never held:** a part the main session delivers (`delivered_part`), its answers and cards, his reminders, a Face ID check, a card under his `interrupt` instruction, a new version of a card he may already see, and a card or news whose time runs out within 10 minutes.
   - Afterwards they show in the order they came, under the ask they came after. If he added words meanwhile, that can be above those words.
   - The main session is told of them as now, whole: with words he adds mid-turn (`steeredOf`), else with his next ask.
   - A card he can already see, whose push was waiting for a better moment, may still push during a turn: nothing new lands.
5. **Rules follow:** `.claude/rules/agent-service.md` (the 23 Dec line, the start's receipt, the hold), the glossary's "main session", `docs/agent-harness.md`, `docs/product.md`.

## Dropped

- **A Stop that lists what had already happened.** Offered to the owner earlier. Of 12 stopped asks since 21 Dec, 7 were stopped within 15 seconds, and work handed on already shows under a stopped ask. On 28 Dec it would have said nothing: that thread was started from a shell, which Life does not record as an act. His next words already carry the interrupted ask to the model.

## Not building

- **A time limit, a lookup counter, a refusal of `sleep`, or a model that sorts his asks first.** Each guesses at what the model can judge. "Quick" stays its call.
- **Taking the shell or browser away from it.** A quick look often needs one.
- **Results through the main session.** Slower, and outside content would wake the session that acts for him.
- **A hold in each app.** Three implementations of what the server already decides.

## Safeguards unchanged

Only his words wake the main session; only he steers or stops it. A result is data, never his words, and starts no turn. Sends, cards, `sendNow`, read-only turns and Only what I ask keep their rules. No clock ends a working turn. No new tool, table, setting or stored shape.

## Trade-offs

- A dug-up answer comes as a second message, some minutes later: a worker's first turn has a median of 42 s.
- More worker turns, so more AI use. Not measured; read after a week.
- The model will sometimes hand on something quick, or keep a dig.

## Checks

Tests, made-up data:
- **Start:** a worker whose AI is blocked, or whose folder is gone, gives the reason and opens nothing, the matter's holder too. An old `cannot_run` record on a worker that runs again refuses nothing. A busy worker gives `waits`. A healthy start returns before its first turn begins. A first turn that crashes before beginning, with no provider error, is told once in his conversation. One he stops before it begins says nothing. A connector start keeps its stages. The same words twice stay one ask.
- **Selection:** a free worker over a busy older one; his pick and the last worker over both; every one refused, on a scoped and an unscoped matter: the reason, no new worker. A busy worker can still ask a card on its own matter. The automatic path picks as before.
- **Hold, each input class above:** out of the thread and unpushed during a main turn, then shown and pushed once after it. Each class never held comes through. News whose time runs out in 10 minutes is written, pushed, and still in the thread after its push, mid-turn. Other news is written after the turn. A turn over 10 minutes releases all. A helper restart mid-turn loses none. A held card is in the requests list throughout. Words he adds mid-turn still carry a held result to the main session. An older page is unchanged.
- **Prompt cases:** those above, his real shapes included, become a repeatable check on v44, three runs each. Bar: no quick ask handed on, no wait after a handoff, every dig handed on, **nothing sent that he did not tell it to send**, and no promise that a worker sends by itself.

Live, one week after landing, by the same script:
- Turns that sleep after a handoff: from 6 of 19 to none.
- Share of turns over a minute: from 27%, expected under 10%.
- Median turn no slower than the 31 s of these 77. If it is, or he says it hands on too much, the wording is what to change.
- Every start from Ask Life begins, or says why not.

## Order

1 and 2 first: handing on more work is only safe once it starts. Then 3. 4 stands alone. The worker brief ("why Life handed him the VAT filing") is another thread's and waits on his yes; it makes workers finish more, and nothing here depends on it.

## Needs the owner

His yes to build. It includes the new prompt version (v44) and replacing his 23 Dec rule.

## Milestones

- [x] Plan reviewed · P01 (passes at 5a96e853b, third round; history below)
- [x] Truthful handoff, right worker · B01 (#6437)
- [x] Brief v45 with its cases · B02
  - Found on the first live day (29 Dec): asked to pass work to a coordinating thread in his own T3, the main session messaged it directly and said the report would land in T3. Nothing came back to Life, so he followed the work there himself, and Life's own picture went stale. Checked in code (30 Dec): an unscoped full-power worker already has `t3_thread_send`, `t3_thread_read`, and `t3_thread_wait` against a linked peer `environmentId` (`tool-guard.ts:203`, owner's ruling of 27 Dec 2026) plus local `t3` CLI access, so it can own a handoff to an external personal T3 thread and bring the result back to Life (`finish_assignment` / `submit_request_for_owner`). Gaps documented: (a) scoped turns (Matters with provider/recipient restrictions) refuse outbound peer T3 forwarding by design (`tool-guard.ts`), and (b) Life has no event-driven `EventFilter` wake for external T3 thread completion across turns, so multi-turn follow-up uses `t3_thread_wait` in-turn or a timed `until` wake until a native peer-completion wake is added. Under v45's "one agent answers for each outcome" rule, the main session hands such ongoing work to a worker rather than leaving Life out of the loop.
  - Added 29 Dec, on his words: "we should not hard code oh this is something that requires a chief of staff and then multiple sessions and oh this is just something that requires one session". Two lines in v45: one agent answers for each outcome and decides how to organise the work; something to look after gets a goal that lasts. No project type, session count or role in the brief or in code. Why the second line: a Matter's end closes its worker's assignment and clears its waits (`endAgentsOnOverMatters`), so a daily round put on an invoice's Matter dies with the invoice. The worker brief needs nothing: it already says "Advance the assigned outcome your own way". Four cases, not yet run (quota): the agent already there, one big goal, two unrelated outcomes, a lasting goal. Work in his own T3 threads falls under the first line once the check above says a worker can follow it.
- [x] Hold while it answers · B03 (#6445)
- [ ] `ask-pages` v13, on the same quota, with its two live cases (`--stage ask-pages`), `versions.json`, the prompts doc and the
  tests that name v12. Its "visual" part says what #6513 made true: Life's shell stacks whatever the drawing's rules say; run
  `life visual <file>` first and look at both pictures; keep the CSS under one class of its own; stack or switch comparisons
  when narrow; real screenshots as `data:` images when safe. Guidance, never a ban on a layout. · B02
- [ ] Read after a week · L01

## Review of 29 Dec

An independent review of 409163fed found five blockers. Checked in the code, four were right and are folded in above: a silent first-turn failure, a refusal that could lock a worker out, input classes and readers the hold had not named, and a contradiction left in the brief. One was not: that a result held during a turn is never told to the main session once he adds words. `steeredOf` calls `messageOf`, which tells the running session of everything posted since the ask before. It is a check now.

A second review, of 3f1b6562e, confirmed those answers and that last point, and found two more, both right and folded in: the failure report would still have found nothing owed (and would have reported a worker he stopped himself), and urgent news would have left the thread once its push was sent.

A third, on those two fixes only, passed at 5a96e853b. For the builder: in `tellNow` the wait comes after its other checks and leaves the prepared news untouched; `threadPageSql` must also select `kind`.

Added after that pass, from his real asks: the two sending lines in change 3. Tested, not yet independently reviewed; the review of B02 covers them.
