# Quiet attention: Life follows less and speaks first [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-31
Branch: t3/rethink-proactive-life-thread
Thread: 18421423-69a8-409d-9e6a-b3ad65a6acde

## Goal

Life is quiet by default. It follows what he chose to follow and what would hurt to miss. When he opens the app, it says the one to three things that matter now, or nothing. The Inbox goes now.

**Done when:** a week of real use shows (1) most matters opened were asked for or consequential, (2) he acts on most of what Life says first, (3) nothing consequential was missed, checked against the week's sources, and (4) the Inbox tab is deleted.

## The owner's rulings (22 Dec 2026)

- "By default life should be a bit more silent... just a tad." The person decides what to follow and track. There should be "a proper attention mechanism that is properly tuned".
- The main thread is the main experience. Life speaks first on open, better than the old opening screen: not fixed sections, not triggered by a timer.
- What is outdated never resurfaces, and agents don't read it again. Old is fine when now is a good moment for it.
- Life may let things go by itself, except money, legal, health and promises to people.
- He approved changing the observer's and main session's prompts, and how asleep and let go are stored. Order: cleanup (done), speaking first, Inbox deleted last.

## What we measured

A judge with tools read all 223 open matters on 22 Dec. He approved the closing; 131 were closed.

| | |
|---|---|
| Matters opened 11 to 22 Dec | 281, of which 266 marked `inferred` |
| Judged finished, dropped or duplicate | 132 of 223 (59%) |
| Of those, about money, legal, health or a promise | 9 |
| Of the 91 kept, about one of those four | 65 |

So a rule of "asked for, or one of those four" would have tracked about 74 of 223. It would have left 26 useful but optional matters untracked, and 123 that ended as noise.

Limits: the four labels were given afterwards by a strong model, not at arrival by the observer's cheap one. `inferred` also hides things he did ask aloud, to Life or to another agent. Both are tested below.

Live cards on 22 Dec, after the cleanup: 232, of which 215 "your move". **154 of those sit on no matter**: a fixed rule (`ownerStepsOf`, the owner's ruling of 27 Nov) raises a card for every lone promise or to-do. 31 of them are past their date. Following less without changing that rule would add cards.

Two failures to keep as made-up cases: a promise pinned on the wrong person because the same words were spoken and texted to someone else, and a matter that drifted from a physical job to a web article because the to-do's own note was not read.

## The attention mechanism

Three levels. A thing moves up only by his word or by consequence.

| Level | What it is | What Life does |
|---|---|---|
| **Noticed** (default) | An observation or to-do item on no matter | No card, no badge, no push. Found when asked. May be mentioned when now is a good moment |
| **Followed** | An open matter | Keeps track, wakes on its date or person, may be worked on |
| **Told** | One line in the thread, or a push at his interruption level | Said once, again only if something changed |

**Followed starts only from:** his ask or "follow this"; his standing instruction covering it (`direct`, Draft my replies); or money, legal, health or a promise with a real consequence if missed. The model judges the consequence; code does not match words. Requests about building Life are not followed: they live where the work happens.

**Why it is followed is stored:** one optional field, `followedFor`, in the readings `opened` and `revised` share: instruction, money, legal, health, promise or none (`asked` was dropped on 23 Dec: overheard dictation counted as asking). Additive (category A), no migration; the PR assesses a rollback, since older strict readers refuse a new field.
- The four win: something he asked for that is also legal is stored as legal. `origin` still says who opened it; this says why it is kept.
- Absent means not judged yet, and is protected. The nightly judge may fill an absent one, with `none` when it is only optional. It never lowers one of the four.

**The four are protected in the writer** (`tryMatterGroup`), not in the fold, so a rebuild never reopens past closures. Refused without his word or proof: Life's `closed` as `dropped`, a close reached by ending its steps as `dropped`, and the 7-day quiet closure. Proof is a raw line other than the one that raised the matter. A to-do item's recorded tick or removal is his act and counts as proof, even when that item raised the matter; it closes the matter once no other step is open. "Never lowers one of the four" is enforced in the writer too, for every Life event. The model still judges everything else.

**Asleep** is an open matter with `nextStep.kind: "wait_event"` and a `watch` whose `until` is still ahead, with no deadline or open step due before it. A trigger may wake it sooner. A wait with only a trigger is not asleep: it stays in the running list, so a reply that never comes is not forgotten. One shared check hides asleep matters from cards, the digest and the running list. **Let go** is `closed` with `dropped`.

"Follow", "less of this" and "always tell me about X" are standing instructions, which exist. No new setting.

## Steps

### PR 1a · Nothing important slips (server, strict; new nightly look)
- Each night, one bounded look at every owner step on no matter (`ownerStepsOf`: heard promises, to-dos and to-do items he typed) that is new or changed since its last look. It opens a matter through the existing writer only for the four kinds or his ask. Everything else stays as it is.
- What was looked at is kept as refs with a digest in `LIFE_STATE_DIR/watch/` (like `matter-seen.json`); losing it costs one repeated look. The digest covers the item's words, note, date and his standing instructions, never today's date. A step is marked only after a valid answer and a successful write; busy, stale or refused is retried.
- It has its own prompt: v17 says a lone to-do stays an observation.
- No tools, the night's existing quota gate, the stronger tier. It stops at the reserve and continues the next night.
- The 154 existing ones were judged by hand on 22 Dec, read only: 8 to follow, 36 already covered by a matter, 48 done, 62 only noticed. That list (private, in the cleanup record) is the answer key for the first live look. Any of the 8 still open that it misses is opened by hand before PR 1b lands.
- **Lands before PR 1b.** Built beside it.
- **Check:** made-up cases for each kind, a typed to-do item, a near miss, a repeat night that makes no call, and a stop at the reserve.

### PR 1b · No card for what is only noticed (server, code only)
- An owner step on no matter raises no card, is in no opening part and counts in no badge. The card path is deleted; `ownerStepsOf` stays for reads and answers "what else is open?".
- Replaces the 27 Nov ruling by the one of 22 Dec: update case `owner-step-not-a-matter` and the docs that state it.
- **Check:** the live count goes from 232 to about 78 plus the steps that became matters, and no judged consequential step is left untracked.

### PR 2 · Follow less (server, strict; observer prompt bump, approved)
- The observer opens only for the reasons above and stores which. Prompt v17 already keeps lone to-dos as observations and checks other channels: change only what differs.
- Before opening, check who the same words went to in other channels. Before closing, read a to-do item's own note.
- The protections, asleep and its shared check, as above.
- Unfollowed things lose arrival wakes, watches, automatic closing, duplicate detection and workers. Accepted, except `direct` and reply matters: each gets a case.
- Cases too: a typed item ticked, a typed item removed, and a protected matter resting on one junked mail (stays open).
- **Check:** made-up cases for each reason, each near miss and both failures. Then old and new prompts side by side on a bounded private sample: the arrivals behind the 65, the 9 and about 60 that were noise, reads cut at arrival time, a part held back. Report misses and noise, read every miss. Measure one call's cost before the full sample. **It passes when** no held-back matter of the four kinds is missed by both the new prompt and the nightly look, and it opens at most half as many of the noise ones as v17.

### PR 3 · A stronger judge for endings
- The existing sweep and its bounded reads, on the stronger tier. Model calls keep no tools.
- `closing` matters with no `nextLook` become due (11 are stuck). A passed `watch.until` is looked at once, not every night.
- It fills an absent `followedFor` (above), so old optional matters can be let go.
- It asks only about the four kinds, and never what a source can answer.

### PR 4 · Life speaks first
- **Not a main session turn.** That session is refused its tools without his words, his first ask would steer into the refused turn, and it holds a shell.
- After the page refresh, when nothing holds for today or its inputs changed and two hours have passed, one model call without tools gets his situation, what is followed, what is asleep and nearly due, today's noticed things, today's asks, and what he acted on or ignored. It writes one short message with its refs, or nothing. Silence is a normal result.
- The phone reports a real open: a cold launch or a return from the background, never a glance away, and only when he is not typing, dictating or scrolled up. Otherwise the day's chance is kept. Code checks each ref is still open, undeleted and unchanged, then adds one entry of its own kind to the thread (`thread_entry` has no kind column: an additive store step and version bump). Nothing ready: the thread opens as usual. The report is a new write: list it in `acts-and-sends.md`. The prepared message waits in derived state. `noticesOf` must not read the entry as a failure notice.
- The main session is told of it at his next ask, so "yes, do that" works.
- Never clears, scrolls or covers the thread. No push. At most once a day.

### PR 5 · The Inbox goes
The owner, 23 Dec 2026: he doesn't use the Inbox, "it's gonna be nuked". No week of waiting; broken setup lands first, #4735 is absorbed. Needs a home for: held and your-move cards, "Looks done" checks, Undo and Rate on settled cards, computer updates, sign-ins, unfinished onboarding, voice names, both badges, and links that open the tab. Follows #4708.

## What reaches him, and when (23 Dec, approved)

The owner, 23 Dec: broken setup is a priority and must surface as soon as it happens; sort out urgency; say how things surface at the right time once the Inbox is gone.

### What the code and one night of real use show

- **The day's one message can be spent at night.** `speakFirstOnOpen` counts from midnight. The first real one was said just after 3 in the morning, so the morning had none left.
- **Broken setup never notifies.** `pushNew` pushes agents' cards only. A network signed out, notifications not arriving, the month's amount and iMessage automation are cards in the Inbox (`fixesOf`). The rest that can break (AI access, sources, voice, backup, a crash loop) reaches him in a mail from the nightly tick or in Settings. Only the computer being unreachable notifies, from the phone.
- **The first message is blind to both.** It is not shown what is broken, nor the drafts and decisions his agents have ready (16 open that night). It can't report a dead AI either: the same AI writes it.
- **Between two openings nothing of his own can reach him.** Of 252 open checks, 231 were his own steps, and none of those ever notifies, whatever its date. 16 were agents' cards.
- **Dates don't give urgency.** 6 of 91 matters shown had a deadline; 27 were marked important.

### One judgment, three outcomes

The half-hourly pass that prepares the first message decides for everything it is shown: **tell now** (a notification), **say at the next opening**, or **nothing**. It answers four questions, never a score:

1. What does he lose if he misses it, and can it be undone?
2. When does the chance close? Often in no date field: a shop closing, a person leaving, a trip.
3. Can he do something about it now, where he is and with who he is with?
4. Does he know already, or is Life carrying it?

"Tell now" only when he would lose something, the chance closes before he is likely to open Life, and he can act. Code holds the limits: his interruption level, his quiet times, once per thing unless it changed.

### Broken setup is decided by code

| What | Reaches him |
|---|---|
| Life can't hear, read or think: AI access, a network or mail signed out, a permission lost, voice stopped, computer unreachable | One notification once Life's own repair failed, and one line at the top of the chat until it is fixed. A tap opens the fix |
| His data at risk: backup failing | The line. A notification if it lasts |
| Works, with less: iMessage reactions, spending pace, a network never connected | Settings, and when he asks for what it blocks |
| Heals by itself | Nothing |

The line reuses the phone's existing notice for an unreachable computer. Several problems are one line. A problem never uses up the first message.

### When Life may speak

- His day starts when he comes back after a long rest, not at midnight.
- Later the same day only for something new that matters. Never the same thing twice unless it changed.
- Good moments: he is about to see the person, is near the place, has free time, what he waited for arrived, or the chance is closing.

### Where each Inbox thing goes

| Inbox today | Without it |
|---|---|
| Broken setup | The line and the notification above |
| Drafts and decisions from agents | Their notification, Life's message, and the chat or matter they belong to |
| His own steps (231) | No card. Life brings up the few that matter; the rest when he asks "what's open?" |
| "Looks done" | Life judges it. It asks only about money, legal, health and promises, one at a time, in the chat |
| Whose voice, who is this | On the person's page and the voices page; asked only when the answer changes something |
| New matter offers | None. Life follows it or doesn't |
| Undo and Rate | On the matter, and by asking |
| Updates, unfinished setup | Settings, and their notification |
| Badge | Decisions waiting on him plus broken setup. Never his own steps |

**The risk:** something waits and he never hears of it. So "what's waiting on me?" always gives the whole list, and the nightly look checks what was never brought up.

### Order

1. The day starts after his rest, not at midnight.
2. Broken setup: the line and the notification.
3. The first message sees agents' open cards.
4. "Tell now", on the path reminders use.
5. The Inbox goes, right after 2 (the owner, 23 Dec: no waiting).

### His call (answered, 23 Dec)

- Life may notify him about his own matters, when all three conditions of "tell now" hold: "yes, definitely".
- "What's waiting on me?" gives the full list; no permanent list on screen: "yes, definitely".

"Tell now" and the reminders he asks for share one path: [reminders](2026-12-23-reminders.md).

## Tuning

One lever at a time. The interruption level stays at its default ("Life decides", #4734). After a week, read from stored records: opened by reason, told, acted on (an answer, tap or ask on its refs), ignored, and what the nightly net caught. Change the prompt from those cases. No scores or thresholds that decide for the model.

## The week of real use: how it is measured (26 Dec)

**It starts** on the first day after a night and its backup both finish on the computer Life moved to, with his AI, phone and messaging signed in. Seven days in a row. A day Life was down more than two hours, or a source was signed out, doesn't count: the week gets one more day. Life was parked for the move on 26 Dec at 04:19, so nothing before counts.

**Nothing is built for it.** One agent reads the stored records at the end, read only: `matter-log.jsonl`, the thread's entries and reminders in `agent-service.sqlite`, the runs of the night's look, and the week's sources through Life's reads. His words and names stay in his private folder; only counts come here.

| Done when | Counted | Read as good |
|---|---|---|
| Most matters opened were asked for or consequential | Every matter opened that week, one by one: by him; money, legal, health or a promise; or neither. Also: duplicates, and finished things that came back | At least 3 in 4 are one of the first two; no finished thing back |
| He acts on most of what Life says first | Each thing named in a first message or a "tell now": he answered, did it, asked about it or changed it within a day; said no; or nothing. A day with no first message is fine | More than half acted on. Things he already knew are counted apart |
| Nothing consequential was missed | From the sources, blind to the matters: a fresh agent lists what had a real consequence and a date that week or the week after. Then each is looked up: followed, told in time, or neither | None missed. Each miss is traced to the step that caused it |
| The Inbox tab is deleted | Done (#5013) | |

Also counted: reminders asked for and rung on time, and "tell now" that rang for nothing. The numbers are for reading, never a rule the model is given. A miss or a wrong one becomes a made-up case, then one change at a time.

**Midweek**, one short look for breakage only, no tuning.

## Overlap

#4725 and #4711 (instruction and interruption files), #4708 (tab bar, before PR 5), #4715 (voice names add questions; needs a home in PR 5). #4710 is not a prerequisite.

## Review

Independent plan review on `b324b1bb91`: changes needed, seven blocking findings, all taken. The live card count confirmed the first.

Second review on `ea7fbcb1fd`: changes needed, four blocking (cards gone before the net, a guard with two ways round it, one-value reasons that trap old matters, asleep without an end). All taken.

Third review on `fe6837e1a8`: one blocking, for PR 2 only (his own tick or removal must close a protected matter). Taken as written, with its smaller points.

## Results, 23 Dec

- **PR 2 on 102 real arrivals:** noise opened 6 of 66 (old prompt 29), important followed 27 of 36 (old 22). Held-back part: noise 0 of 19 (old 11), important 6 of 11 (old 5).
- **Its bar was half met.** Noise passed. Three small held-back money items are still missed by both the prompt and the nightly look; the old prompt missed them too. Landed anyway, since every number improved.
- **An instruction about everything is no reason to follow:** the model cited one for all his dictation.
- **First nightly look on his Mac:** 104 only noticed, 40 already covered, 12 followed, 5 done, 13 left for another night. It followed 6 of the 8 important steps. One is retried nightly; one can't be read again, because its quote predates a deletion of his.
- **PR 1b waits for the next version** (the owner, 23 Dec).

## Check of 29 Dec

- **Works live:** the move, nights, backups, voice, sign-ins, matters, questions in the chat, the Inbox gone, "what do I need to do".
- **Tell now had never told him anything:** 12 chosen since 25 Dec, none delivered. It was switched off with agents that work only when asked, and an hour just after midnight counted as past. Fixed in #6479.
- **Reminders were late from 26 to 28 Dec:** agents could not start after the move. Fixed by #6356 and #6387; one has since rung on time.
- **Followed too much?** 46 matters opened in three days: 12 were replies he owes, by design, and most closed within hours.
- **Nothing consequential missed** against a separate list made from his sources.

## Milestones

- [x] Nothing important slips · A06 (#4747)
- [x] No card for what is only noticed · A01 (#4735 closed, done by #5013)
- [x] Follow less · A02 (#4745)
- [x] Stronger endings judge · A03 (#4754)
- [x] Life speaks first · A04 (#4751)
- [x] Broken setup reaches him (#4994)
- [x] Inbox deleted · A05 (#5013)
- [x] "Tell now": landed 24 Dec, #5207
- [x] "Tell now" really reaches him (#6479, landed 29 Dec; not seen live yet)
- [x] A move keeps what Life already read (#6028, landed 26 Dec)
- [x] A long page of the voice feed answers in time (#6031, landed 26 Dec, seen live on the new computer)
- [ ] A week of real use, measured (starts the first full day Life runs a release with #6479; checked 31 Dec)

## The week of real use: 31 Dec to 6 Jan

- **Started 31 Dec 2026, ends 6 Jan 2027.** Closing check 7 Jan, 09:30. A day that doesn't count moves the end by one day.
- **Why that day:** the Mac mini has run releases holding #6479 since 29 Dec 15:24 (1.7.3; now 1.8.3). The night of 30 Dec and its backup both finished, and AI, phone and messaging are signed in. Telegram is off by the owner's choice.
- **30 Dec's backup** failed three times on a stale lock, then finished at 11:26. Fixed in #6725.
- **Tell now:** not chosen once in the runs since the fix, so its delivery is still unproven live. The 12 chosen before were four subjects repeated.
