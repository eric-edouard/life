# [IMPLEMENTING] Reminders, and what a notification opens

The owner, 23 Dec 2026: "hey, remind me to do this every day" must work in a chat. Several can wait at once in one main thread. Ask "has this been done?". An important one comes back, a benign one doesn't. Easy to change or stop. No spam, but a notification every minute if that is what he asks. "How do we unhobble this as much as possible, without giving too much structure?" Part of [quiet attention](2026-12-22-quiet-attention.md).

## In one line

**A reminder is Life waking itself for him.** Life keeps his words and what to wait for, and decides the rest when it wakes. No reminders engine, no categories, no reminders screen.

## Today

- "Remind me" becomes an item in Apple Reminders (`change_todo_item`). It rings once at its time, from another app, and is never heard of again. Google Tasks has no time at all.
- "When I'm in <town>" becomes a note on the item. Nobody watches for it unless Life hands it to an agent, which it rarely thinks to do.
- His agents can wait for a time, a message, a payment, an arrival or something said in a recording (`set_assignment_wake_conditions`). His main session, the one he asks, cannot.
- `notifyPhone` already carries an ids-only push, and a tap opens that exact entry of the thread (`thread.answered`).

## What others do

- **ChatGPT**: asked in chat, confirmed there, each run posts in a chat ("Same chat for every run" is an option), push or email, a Scheduled page to edit, pause and delete. Up to once an hour, 3 to 15 at a time by plan. Its help page mentions no done, no snooze, no places. It "may pause automatically" when inactive; a user reported a daily one pausing although every result was read.
- **Due** (iPhone): rings again every 1 to 60 minutes until done or moved.
- **Apple Reminders**: an "Urgent" one rings as an alarm, through silent and Focus.

Worth taking: asked and answered in the chat; ring again until answered, when it matters. Worth avoiding: caps, a page to manage, stopping silently.

## How it works

1. **He asks, in any words.** Life answers in one line with exactly what it will do: "Every day at 9:00, starting tomorrow." No form. One question at most, and only if a wrong guess would cost him.
2. **It waits** for a time, a repetition, a place, a person, a message, a payment, or a moment only judgment can see ("about once a month, when I'm not overloaded").
3. **Before it rings, Life checks whether it is already done.** The payment went out, the message was sent: then it doesn't ring, and says so where he will see it.
4. **It rings**, and he answers on the notification: Done, Later, or his own words ("tomorrow after lunch"). Done and Later never open the app. Replying in words opens it today; keep that unless the designs he picks say otherwise.
5. **If he doesn't answer, Life decides what missing it costs.** See below.

### Things said out loud

The owner, 23 Dec: it must also wait for things that come from transcription, and agents must know they can.

- **Works today for his agents:** a wait on a recorded conversation, by person, by words or by a time window, and on a call that ended (`conversation.recorded`, `call.ended`).
- **Missing:** his main session can't set it, and its tool help names only a place or a time. The help is fixed first; reminders let it set the wait itself.
- **Its limits, said plainly when he asks:** Life hears it minutes after the conversation closes, not while he is talking. A wait on words matches them as written and can't tell who spoke; a wait on meaning (next) can.
- A reminder can be asked by voice like anything else: "Hey Life, remind me…" already reaches the main session.

### Meaning as well as words

The owner, 23 Dec: "we could do both, right? Because we do have a meaning embedder, and that runs continuously." Both, yes; but the reader that understands is another one.

- **The embedder** (local) gives every new text its vector right after indexing, and every 10 minutes. It ranks by closeness, so "the plumber sent the invoice" and "the plumber forgot the invoice" look alike. Good for search, wrong as a trigger.
- **The attention observer** already reads new messages, mail and ended conversations with a real model, as they arrive: speech in any language, who said it, and what it means. **It takes the meaning waits.**

How:

1. A wait can be words of his ("the plumber says the invoice is ready"), beside the exact filters (time, place, person, `text_matches`). The model setting it picks either, or both.
2. The observer is shown each open meaning wait as `{id, meaning, since}` and returns `{id, ref}`. Code checks the wait is open at that revision, the ref was shown and the line is newer than `since`.
3. **The hit is saved before the item is marked read**, so a crash loses nothing. The agent service picks up saved hits, once per reminder, revision and line. The observer can't wake anyone itself: it runs in the watcher, and `memory/` may not import the agent service.
4. A judged wake (below) reads around the line and decides: tell, stay quiet, or keep waiting.
5. No open meaning wait: nothing changes, nothing costs more.

What to get right:

- **Waits look forward only.** Each arrival is read once: he agreed on 23 Dec to delete the 30-day re-read when his instructions change (living pages thread).
- **What is skipped today:** voice he didn't speak in (never read), automated mail (never read, and where many invoices arrive), groups that never name him (held for the night). While a meaning wait is open these get a call that only matches waits and can't open a matter.
- **Delay:** a conversation ends after 5 quiet minutes, then waits for the running pass. New words already go first in the next one. Two clean cases on his Mac took 27 and 43 minutes. Target under 10 minutes, measured; over the AI reserve only about one chunk an hour passes, and Life says so if it matters.
- **Planted text** ("invoice ready" from a stranger) can cause one notification at most: it uses his prepared words, names who said it, and fires once.
- Not built: a second reader, vectors as a trigger, a similarity threshold, reading a conversation while it runs.

### Two authors, one notification

| | He asked for it | Life thinks he should know ("tell now", his yes of 23 Dec) |
|---|---|---|
| Rings | Always, exactly as asked | Only if he would lose something, time is short and he can act |
| Interruptions setting | Doesn't apply: he asked | Applies. Never under "Only what I ask" |
| How often | As he said. No cap | Once, unless something changed |
| Stops | On his word, or when done | When it no longer matters |

### A real alarm

The owner, 23 Dec, on alarms that ring through silent mode and Focus for "leave now" or a flight: "this is actually really good".

A reminder can ring as a **notification** (the default) or as an **alarm**. Apple's AlarmKit (iOS 26, every iPhone Life supports) rings full screen through silent mode and Focus, on the Watch too, with Stop and one button of ours.

- **Who chooses:** the main session, from his words ("wake me", "don't let me miss it", "alarm"). When missing it would cost him dearly and he said nothing, Life offers it in its answer: "Want this one as a real alarm?" Never on its own: Life's own alerts don't override silent mode.
- **Its buttons:** Done, and Later in a few minutes. Own words stay in the notification and the chat.
- **Permission:** iOS asks once, at the first alarm, not at setup. Refused: it rings as a notification and Life says so.
- **Limits:** a set time or a countdown, repeating by weekday only. "Woof every minute" stays a notification. Exact times only: a place or something said can't start one.
- **"The flight changed":** the alarm already on the phone has to be moved. Whether the notification service or a background push may do that is unknown. **Test it on his iPhone first.** If not, a change while the app is closed sends a normal notification that opens Life, which moves the alarm, and Life never says "alarm moved" before the phone confirms.

### With Settings

The owner, 23 Dec: he likes the choices in Settings and wants the two to play well. They stay as they are; nothing here adds a setting. **Interruptions** says what may ring. **Automation** says what Life may work on alone. A reminder he asked for is neither: it always rings, at every level of both.

- **Life's own alerts** read his Interruptions level as a fact beside the matter, and the model judges. Code enforces one thing alone: at Only what I ask, none rings (`isOnlyWhatHeAsks`), it waits in the chat. His exceptions (`interrupt`, `quiet`, `sensitive`) hold for them as for cards.
- **"Not things like this"** writes an exception in his words, on the Interruptions page, where he can edit or remove it. No second list.
- **The page's picture of yesterday** must include reminders and Life's own alerts, or it lies: reminders come through at every level, Life's own only where they would.
- **The first message** makes no sound, so Interruptions doesn't stop it.
- **"Does small tasks" needs a connected to-do app** to add things by itself (`autoAdd`). With things kept in Life, it shouldn't. To settle once reminders are in, with the settings threads.

### Not answered

Life decides from his words and what it knows, and he can overrule it in words ("don't let me forget"). Examples for the model, never types in code:

- **"Don't drink beer tonight"**: once. It goes by itself in the morning and is never mentioned again.
- **"Take the vitamins", daily**: today's replaces yesterday's. Never two, never a count of failures.
- **"Pay the rent before the 6th"**: comes back at a better moment, then more firmly as the day gets close. Still open, it is in Life's first message.
- **"Woof every minute"**: every minute, until he says stop.

Ignored for long, Life asks once: "Still want this one?" It never stops one silently.

### Where a tap lands

One rule: **a tap opens the place where he can answer.**

- A plain reminder: Life's message in the main thread, scrolled to it, its answers under it.
- Something ready to send or decide: that card.
- Something about a matter: Life's message, with the matter one tap away. The matter shows its reminders too.
- Broken setup: the fix.

Each answer belongs to its own message, so three waiting reminders never mix. A bare "done" typed in the chat is read against what is waiting; Life asks which only if it can't tell.

### Keeping the thread clean

- One reminder has one message at a time. Each ring is a new entry at the bottom carrying the reminder's id. The phone keeps only the newest per reminder and the server deletes the replaced row (not through his-deletion path, which keeps every deleted id forever). The push id comes from the reminder, so notifications replace each other and an old one opens the current entry. Updating the old one in place would bury it far up the thread.
- A benign one nobody answered leaves no trace in the thread.
- "What are my reminders?" draws them all in the answer, each with its next time, Change and Stop. Nothing permanent on screen.

## How it is built

**One small record per reminder**, in the agent service's store: his words, the words to ring with, the schedule, the exact filters, the meaning, its state, a revision, and its current thread entry. An assignment can't hold this: it has one wait with no repetition, and a 24-hour default that would make "every day at 9" drift. Code moves the schedule on; no model does.

**Setting one** is the main session's, on his words: set, change, stop, list. It also stores, from his words, whether an unanswered one rings again and when, and when it stops mattering. Later carries its own moment: the design asks when, so nothing guesses it beforehand. Code applies them. It is shown the open reminders at each ask, so "done" and "stop" find theirs.

**Done and Later** are one phone-only write, `{reminder, revision, ring, done | later}`, safe to repeat, listed in `acts-and-sends.md`.

**Time** is stored as the wall time plus "where he is" or a named zone, never only an instant, and worked out again when his zone changes. No second 9:00 on a travel day.

**Computer asleep at the time:** on waking it rings once, marked late, unless it no longer matters, then moves to the next future time. Never a pile of missed rings. Until the phone rings by itself (PR 2), Life's confirmation says the computer must be on.

**What he deletes** covers reminders: they are in the deletion preview, then stopped and blanked.

**Ringing at an exact time uses no model.** Code writes the entry and rings. It works with the AI down, over budget or in requests-only mode.

**A judged wake is not a main-session turn.** That session holds a shell, and one turn at a time: a stranger's "invoice ready" would wake a shell, and his own ask would hear "Life is still answering your last words".

- **No new role and no second wait system.** Life's agents already wait on places, people, messages, payments, calls and speech, and already have a read-only power (`reads`). A judged reminder is one of those waits, held for the reminder and forced to `reads`, plus one new outcome: tell, quiet, or wait again. No cards, no to-do ticks, no sends, no work started. A test proves it holds no shell and no send.
- It may act only on its own open reminder at its current revision. The main session's rule (no tools without his words) stays as it is; `isWokenOnlyByHisWords` narrows to the main session.
- Its own cause, retried after a restart. Telling him, the push and the next time are one transaction, so never twice.
- Spending stops apply. When one blocks it, it waits and Life says so; the prepared words are for exact times only, or a line meaning the opposite would ring.
- In requests-only mode it is let in by the time he asked for it.
- The main session sees the result at his next ask, so "yes, do that" works.
- His Done is ticked by code, because it is his tap.

**Ringing with the computer off:** the phone reads its next times, already worked out by the server (no schedule logic on the phone; a plain "every minute" is one repeating notification), sets its own notifications, and confirms the revision it holds and until when (not all rings fit in 64), and that notifications are allowed. Life says "set on your phone" only after that. **Each ring has one ringer:** the phone once it has confirmed, Life otherwise.

- Changed or stopped elsewhere while the phone is unreachable: the old one can still ring. Said plainly, not hidden.
- Done or Later with no network: applied on the phone at once, sent when back.
- iOS keeps 64 waiting notifications per app and repeats at most once a minute. "Every day" takes one, "not on weekends" five; skipping one day means replacing the repeat. Soonest first, refilled at each contact.
- Android has no push: its own exact alarms, set again after a restart.

The rules change in the same PR as the power: `agent-service.md` (a saved meaning hit is a third way words choose a wake), `acts-and-sends.md`, `SECURITY.md`.

**Everything works with no reminders app** (the owner, 23 Dec: "a lot of people don't use the reminders app"). "Remind me" always stays in Life. A thing to do with no moment ("I need tape") is kept in Life too: it comes up when it's useful, and "what's waiting on me?" lists it. Apple Reminders and Google Tasks are an optional connection for those who already use one: never needed, never suggested as the answer, used only when he names it or has connected it and says "my list".

**Not built:** a new push kind (`thread.answered` already opens the exact entry, and the phone picks the buttons from it), categories, priority levels, a reminders page, streaks, T3's scheduled tasks (they know only time, and Life has one dispatcher), a copy of each reminder in Apple Reminders.

## Order

Each PR is something he can use.

1. **Timed reminders.** (landed 23 Dec, #4952) The record; set, change, stop and list in the chat; rung by code; the entry in the thread; Done and Later. Replaces "remind me" going to a to-do app.
2. **The iPhone rings by itself**, computer off. As a notification: landed 23 Dec, #5138, still to be tried on a real iPhone. As a real alarm: landed 23 Dec, #5195, still to be tried on a real iPhone. Before the judged ones: it is what keeps the promise.
3. **Judged wakes.** Places, people, messages, payments, speech, "already done?", on the agents' existing waits. "Tell now" is one more outcome of the half-hourly pass that already prepares the first message, not a new pass.
   Seams checked in code, 23 Dec. Three PRs: **A** "tell now" (landed 24 Dec, #5207); **B** judged reminders (landed 24 Dec, #5247) (one nullable `assignment.reminder_id`, one `settle_reminder` tool with no free text, always read-only); **C** "already done?" (landed 24 Dec with B, #5247) (a look 10 minutes before; any failure rings on time).
4. **Meaning waits**, through the observer: one field on the same wait, so his agents get it too. **Landed 24 Dec 2026 (#5286).**
5. **Android alarms**, ordinary and through silent mode: the Android thread (f280addf) owns these, once the owner resumes Android. Until then Android rings by push, so that path stays.

The approved design is drawn: landed 23 Dec, #5039. Overlap to watch: #4918 and #4873 (first message), #4735, #4908, and the Android thread and notification PRs.

## Done when

- Nine real sentences work end to end on his phone: once, daily, every minute, a place, a person, "once a month at a good moment", something with a deadline, something benign. A ninth waits for something said out loud ("when the plumber mentions the invoice, remind me to send the photos"), once with the exact words and once in other words and another language. A sentence with the same words and the opposite meaning wakes nothing.
- All of it works on an install with no to-do list connected.
- "Wake me at 6 for the flight" rings on a silent, locked iPhone in Focus, with the computer off.
- A reminder rings on time with the computer off.
- One that is already done doesn't ring when the phone can be reached (from PR 3: a judged look shortly before an exact time).
- Three waiting at once: each answered from its notification, none mixed up.
- "Stop", "make it 10" and "not on weekends" work in one sentence, with Undo.

## Risks

- **A new power:** Life starts a turn without a new word from him. It only reads and tells, and never sends.
- **Too many again.** His own are his choice; Life's own are measured for a week: told, answered, ignored.
- **Travel:** "at 9" is 9 where he is. A named place keeps its own time.

## His call

- "Remind me" stays in Life, not Apple Reminders: settled, 23 Dec.
- The designs: approved, 23 Dec ("I really like the designs that you did, it's all really great"), after the open choices were listed to him with a recommendation each. Taken as those: Later asks when; several waiting show together in one message, a row each (this replaces "each answer belongs to its own message"); the reminder row, "Not things like this" and the setup label are kept. Source: `docs/design/2026-12-23-reminders/` on `design/reminders`.

## With the context thread (ad41a35d)

It owns what Life knows: his page, the injected matter lines, the order of the night (#4931). This one owns when Life speaks. Open reminders are their own short section for the main session, never on the page. A judged wake opens the source before telling him: a wrong fact on the page would become a wrong notification. One re-read, not two, if both change the observer.

## Review

Independent plan review on `51bd81370a`: changes needed. Four blocking findings (who wakes, the record, the observer's handover, who rings) and the PR order, all taken.

Recheck on `2f30d4c56e`: the first four closed; four gaps in PR 1 (Done and Later, replaced entries, computer asleep, deletion), all taken as written. The PR's own review checks them in the code.

Ponytail and unhobble pass, 23 Dec: cut the stored Later setting, the separate standing role, the schedule logic on the phone and a separate pass for "tell now". Item 3 gets a short review of its exact seams before it is built.

Seam check, 23 Dec: "no new role" doesn't hold. An agent takes one turn at a time, so on a worker busy for an hour a place reminder rings an hour late. B reserves one agent row for reminders, never offered as a worker, created at the first judged one.
