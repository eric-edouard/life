# [APPROVED, IN REVIEW] Reminders, and what a notification opens

The owner, 23 Dec 2026: "hey, remind me to do this every day" must work in a chat. Several can wait at once in one main thread. Ask "has this been done?". An important one comes back, a benign one doesn't. Easy to change or stop. No spam, but a notification every minute if that is what he asks. "How do we unhobble this as much as possible, without giving too much structure?" Part of [quiet attention](2026-12-22-quiet-attention.md).

## In one line

**A reminder is Life waking itself for him.** Life keeps his words and what to wait for, and decides the rest when it wakes. No reminders engine, no categories, no reminders screen.

## Today

- "Remind me" becomes an item in Apple Reminders (`change_todo_item`). It rings once at its time, from another app, and is never heard of again. Google Tasks has no time at all.
- "When I'm in <town>" becomes a note on the item. Nothing watches for it, though Life knows when he arrives (`stay.arrived`).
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
4. **It rings**, and he answers on the notification: Done, Later, or his own words ("tomorrow after lunch"). Most reminders never need the app.
5. **If he doesn't answer, Life decides what missing it costs.** See below.

### Things said out loud

The owner, 23 Dec: it must also wait for things that come from transcription, and agents must know they can.

- **Works today for his agents:** a wait on a recorded conversation, by person, by words or by a time window, and on a call that ended (`conversation.recorded`, `call.ended`).
- **Missing:** his main session can't set it, and its tool help names only a place or a time. The help is fixed first; reminders give it the wait itself.
- **Its limits, said plainly when he asks:** Life hears it minutes after the conversation closes, not while he is talking. A wait on words matches them as written and can't tell who spoke; a wait on meaning (next) can.
- A reminder can be asked by voice like anything else: "Hey Life, remind me…" already reaches the main session.

### Meaning as well as words

The owner, 23 Dec: "we could do both, right? Because we do have a meaning embedder, and that runs continuously." Both, yes; but the reader that understands is another one.

- **The embedder** (local) gives every new text its vector right after indexing, and every 10 minutes. It ranks by closeness, so "the plumber sent the invoice" and "the plumber forgot the invoice" look alike. Good for search, wrong as a trigger.
- **The attention observer** already reads new messages, mail and ended conversations with a real model, as they arrive: speech in any language, who said it, and what it means. **It takes the meaning waits.**

How:

1. A wait can be words of his ("the plumber says the invoice is ready"), beside the exact filters (time, place, person, `text_matches`). The model setting it picks either, or both.
2. The observer is shown the open meaning waits with each batch it reads anyway, and returns which one an item meets, citing the line. Code checks the wait is open and the line was shown, then queues the wake once. It is the second of the two ways words may already choose a wake (`agent-service.md`); the words never become an instruction.
3. The main session wakes, reads around the line and judges before telling him.
4. No open meaning wait: nothing changes, nothing costs more.

What to get right:

- **A new wait must not trigger a re-read.** Changing his instructions reopens a month of items (`rulesPrintOf`). Waits stay out of that print: they look forward, from when they were set.
- **What the observer skips today:** a conversation he didn't speak in, a group that never names him (held for the night), text dropped by rule. While a meaning wait is open, what it could match is let through for that wait alone, never to open matters.
- **Delay:** a conversation ends after 5 quiet minutes, then waits its turn. Two clean cases on his Mac took 27 and 43 minutes while a large re-read was running. Target: under 10 minutes. Measure new speech from its end to its read, and don't let a pass over old items hold it up.
- **A long conversation is read only when it ends.** While a meaning wait is open, read its settled part as it goes, about every 10 minutes. Second step, only if the measured delay is a problem in real use.
- Not built: a second reader, vectors as a trigger, a similarity threshold.

### Two authors, one notification

| | He asked for it | Life thinks he should know ("tell now", his yes of 23 Dec) |
|---|---|---|
| Rings | Always, exactly as asked | Only if he would lose something, time is short and he can act |
| Interruptions setting | Doesn't apply: he asked | Applies. Never under "Only what I ask" |
| How often | As he said. No cap | Once, unless something changed |
| Stops | On his word, or when done | When it no longer matters |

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

- One reminder has one message at a time. Ringing again brings that message up to date, never a new copy.
- A benign one nobody answered leaves no trace in the thread.
- "What are my reminders?" draws them all in the answer, each with its next time, Change and Stop. Nothing permanent on screen.

## Built from what exists

| Need | Already there | New |
|---|---|---|
| Wait for a time, place, message, payment | The agents' waits and event channels | The main session may set one |
| Understand what was said or written | The attention observer, already reading | It sees the open meaning waits and names the one met |
| Wake Life | The agent service's turns | A turn on words he said earlier: it may read, speak to him, tick his to-do and set its next wait. It never sends, never starts work he didn't ask for |
| Reach his phone | Ids-only push, words fetched by the phone | One kind for a reminder, with Done, Later and reply |
| Ring on time with the computer off | Nothing | The phone schedules the exact times itself |
| Draw it | Message, question and items blocks, cards, matter pages | At most one block |
| Stop, change, list | Ask Life | Nothing on screen |

**The time is a promise, so code keeps it, not a model.** An exact time is scheduled on the phone with the words Life prepared, so it rings with the computer asleep, the AI down or no network. When Life is awake at that moment it may say it better, or cancel it because it is done. Places and judgment need the computer.

**Limits to respect, not to invent:** iOS keeps 64 waiting notifications per app and repeats at most once a minute; one repeating reminder counts as one. A cancel sent to the phone is best effort, so one already done can still ring.

**Everything works with no reminders app** (the owner, 23 Dec: "a lot of people don't use the reminders app"). "Remind me" always stays in Life. A thing to do with no moment ("I need tape") is kept in Life too: it comes up when it's useful, and "what's waiting on me?" lists it. Apple Reminders and Google Tasks are an optional connection for those who already use one: never needed, never suggested as the answer, used only when he names it or has connected it and says "my list".

**Not built:** categories, priority levels, a reminders page, streaks, T3's scheduled tasks (they know only time, and Life has one dispatcher), a copy of each reminder in Apple Reminders.

## Order

1. The main session can wait and wake; the reminder reaches the phone through the push that exists; Done, Later and words. "Tell now" uses the same path.
   Then the observer takes meaning waits.
2. The phone rings exact times by itself.
3. Drawn as designed: notification, thread, card, matter, the list on request.

The three holes of quiet attention come first. Designs run in parallel and he picks before step 3.

## Done when

- Nine real sentences work end to end on his phone: once, daily, every minute, a place, a person, "once a month at a good moment", something with a deadline, something benign. A ninth waits for something said out loud ("when the plumber mentions the invoice, remind me to send the photos"), once with the exact words and once in other words and another language. A sentence with the same words and the opposite meaning wakes nothing.
- All of it works on an install with no to-do list connected.
- A reminder rings on time with the computer off.
- One that is already done doesn't ring when the phone can be reached.
- Three waiting at once: each answered from its notification, none mixed up.
- "Stop", "make it 10" and "not on weekends" work in one sentence, with Undo.

## Risks

- **A new power:** Life starts a turn without a new word from him. It stays within what he asked, and never sends.
- **Too many again.** His own are his choice; Life's own are measured for a week: told, answered, ignored.
- **Travel:** "at 9" is 9 where he is. A named place keeps its own time.

## His call

- "Remind me" stays in Life, not Apple Reminders: settled, 23 Dec.
- The designs: open.
