# The main session is a chief of staff: it answers, hands on, and is free again [DRAFTING]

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

Lookups before handing on, two runs each. "Today" is v43 with today's receipt, B and C carry the receipt of change 1.

| Ask | Today | C: only the two rules reworded | B: says why, and what a worker is |
|---|---|---|---|
| A mail trail over 9 months | 19, 17 | 3, 3 | 3, 3 |
| Five hotels, prices on their sites | 18, 18 | 4, 3 | 4, 4 |
| Plans in a repo | 8, 9 | 8, 8 | 3, 3 |
| An old video in a chat | 11, 9 | 7, 7 | 7, 6 |
| A failing backup | 5, 5 | 6, 5 | 3, 3 |

- **Seven quick asks** (an appointment, a reply, birthdays, a message, a reminder, an opinion, a status): one run each. All three wordings answered all seven themselves, birthdays with 7 to 9 lookups. None was handed on needlessly.
- **After a slow start:** today 7 and 8 more calls, with sleeps. New receipt with today's brief: none, twice. B with today's receipt: 1 and 2, no sleep. The receipt is the bigger lever here.
- **A sign-in only he can approve:** B gave him the link and ended.

Small, synthetic, one model. It picks a wording; it proves nothing about his real days.

## Changes

1. **A handoff tells the truth at once.** For a start from Ask Life:
   - It returns when the agent service has taken it (a tick, 5 s at most), not when the worker's first turn begins. The receipt is `forward_owner_ask_to_agent`'s: `handed`, the assignment, `next` (starts now, or waits behind other work) and where the result goes.
   - A worker that can't run is refused with its reason before anything is opened, as a forward is: its AI blocked, or its starts being refused (`readCannotRun`).
   - Any other caller of `change_registered_agent` keeps today's stages.
   - Later failures already reach his thread (`why_not_started`, `cannot-run-notices.ts`, after 10 minutes at most).
2. **Work goes to a worker that can take it.** On a start, `selectWorkerOf` leaves out a worker that can't run and prefers a free one to the oldest. His own pick always wins (refused with the reason if it can't run). The matter's last worker keeps it, busy or not, unless it can't run: it knows the work. The automatic path passes neither fact and does not change.
3. **The brief says what the main session is, and why** (`main-session.v44`, wording B). The two "wants" bullets become:

   > You are {{owner}}'s chief of staff: the one {{owner}} always talks to, so {{owner}}'s next words should find you free. While your turn runs, all else {{owner}} says lands inside it. A worker has your reach, starts in seconds, runs beside you and brings its result to {{owner}} itself.
   > So settle what you can settle quickly, and hand on what takes digging, a question as much as a thing to make. When a quick look turns into a dig, hand on what you found and end. Never hold a turn open to wait, for a worker, a sign-in or {{owner}}'s tap: whoever has the work, or {{owner}}'s next words, picks it up.
   > Anything to make (a page, game, document, report, code) is a worker's, the small and urgent ones too.

   The line on inline investigations loses its examples ("reconstructing a day, combining sources or comparing options"), which invite the dig. Messages, cards, reminders, settings and visuals stay the main session's, unchanged.
4. **Nothing of Life's lands while it answers him.** Server only, so iPhone, Mac and Android get it together:
   - **Workers' cards:** the gate puts off its *first look* while a main turn runs. A card not looked at is already neither shown nor pushed (`deliveryOf`, `pending`), and already shows by itself after 10 minutes. No new state.
   - **Workers' results:** the entry is written as today. While a main turn that began before it runs, `readLifeConversation` leaves it out and its push waits, for 10 minutes at most.
   - **Goes through at once:** what the main turn itself posts (parts, follow-up answers, its cards), his reminders, a Face ID check, a card under his `interrupt` instruction, a card due within 10 minutes.
   - When the turn ends, both show under the answer, and his next ask tells the main session of them (`postedSinceOf`, whole since #6416).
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
- **Start:** a worker whose AI is blocked, or whose starts are refused, gives the reason and opens nothing. A busy worker gives `waits`. A healthy start returns before its first turn begins. A connector start keeps its stages. The same words twice stay one ask.
- **Selection:** a free worker over a busy older one; his pick and the last worker over both; none free, the oldest; scope and coding limits still hold; the automatic path picks as before.
- **Hold, each input class:** a worker's card and result during a main turn are unseen and unpushed, then show and push once after it. The main turn's own parts and cards, a reminder, a Face ID check, an `interrupt` card and one due in 10 minutes come through. A turn over 10 minutes releases both. A helper restart mid-turn loses neither. A paged-back read is unchanged.
- **Prompt cases:** the 15 above become a repeatable check on v44, three runs each. Bar: no quick ask handed on, no wait after a handoff, every dig handed on.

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

- [ ] Plan reviewed · P01
- [ ] Truthful handoff, right worker · B01
- [ ] Brief v44 with its cases · B02
- [ ] Hold while it answers · B03
- [ ] Read after a week · L01
