# Quiet attention: Life follows less and speaks first [IMPLEMENTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/rethink-proactive-life-thread
Thread: 18421423-69a8-409d-9e6a-b3ad65a6acde

## Goal

Life is quiet by default. It follows what he chose to follow and what would hurt to miss. When he opens the app, it says the one to three things that matter now, or nothing. The Inbox goes once the thread has replaced it.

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

**Why it is followed is stored:** one optional field on the opening: asked, instruction, money, legal, health or promise. Additive (category A), no migration. Absent means unknown, and unknown is treated like the four protected kinds.

**The four are protected in code:** Life's own close as `dropped`, and the 7-day quiet closure, are refused on them without his word or raw proof. The model still judges everything else.

**Asleep** is an open matter with `nextStep.kind: "wait_event"` and a `watch` that has a trigger or an `until`. One shared check hides it from cards, the digest and the running list until it wakes. `nextLook` alone is not a carrier and is not asleep. **Let go** is `closed` with `dropped`.

"Follow", "less of this" and "always tell me about X" are standing instructions, which exist. No new setting.

## Steps

### PR 1 · No card for what is only noticed (server, code only)
- An owner step on no matter raises no card, is in no opening part and counts in no badge. It stays in reads and answers "what else is open?".
- Replaces the 27 Nov ruling by the one of 22 Dec: update case `owner-step-not-a-matter` and the docs that state it.
- Before it reaches him, the 154 existing ones are judged once, read only. Those of the four kinds, or that he asked for, become matters through the existing writer.
- **Check:** the live count goes from 232 to about 78, and no judged consequential step is left untracked.

### PR 2 · Follow less (server, strict; observer prompt bump, approved)
- The observer opens only for the reasons above and stores which. Prompt v17 already keeps lone to-dos as observations and checks other channels: change only what differs.
- Before opening, check who the same words went to in other channels. Before closing, read a to-do item's own note.
- **The safety net ships with it:** each night, one look at the day's untracked observations, for the four kinds only.
- The protections, asleep and its shared check, as above.
- Unfollowed things lose arrival wakes, watches, automatic closing, duplicate detection and workers. Accepted, except `direct` and reply matters: each gets a case.
- **Check:** made-up cases for each reason, each near miss and both failures. Then old and new prompts side by side on a bounded private sample: the arrivals behind the 65, the 9 and about 60 that were noise, reads cut at arrival time, a part held back. Report misses and noise, read every miss. Measure one call's cost before the full sample.

### PR 3 · A stronger judge for endings
- The existing sweep and its bounded reads, on the stronger tier. Model calls keep no tools.
- `closing` matters with no `nextLook` become due (11 are stuck). A passed `watch.until` is looked at once, not every night.
- It asks only about the four kinds, and never what a source can answer.

### PR 4 · Life speaks first
- **Not a main session turn.** That session is refused its tools without his words, his first ask would steer into the refused turn, and it holds a shell.
- After the half-hourly page refresh, one model call without tools gets his situation, what is followed, what is asleep and nearly due, today's noticed things, and what he acted on or ignored. It writes one short message with its refs, or nothing. Silence is a normal result.
- The phone reports a real open. Code checks each ref is still open, undeleted and unchanged, then adds one entry of its own kind to the thread. Nothing ready: the thread opens as usual.
- The main session is told of it at his next ask, so "yes, do that" works.
- Never clears, scrolls or covers the thread. No push. At most once a day, and again only after a real change.

### PR 5 · The Inbox goes
Detailed after PR 4 has run for a week. Needs a home first for: held and your-move cards, "Looks done" checks, Undo and Rate on settled cards, computer updates, sign-ins, unfinished onboarding, voice names, both badges, and links that open the tab. Follows #4708.

## Tuning

One lever at a time. The interruption level stays Important. After a week, read from stored records: opened by reason, told, acted on (an answer, tap or ask on its refs), ignored, and what the nightly net caught. Change the prompt from those cases. No scores or thresholds that decide for the model.

## Overlap

#4725 and #4711 (instruction and interruption files), #4708 (tab bar, before PR 5), #4715 (voice names add questions; needs a home in PR 5). #4710 is not a prerequisite.

## Review

Independent plan review on `b324b1bb91`: changes needed, seven blocking findings, all taken. The live card count confirmed the first.

## Milestones

- [ ] No card for what is only noticed · A01
- [ ] Follow less · A02
- [ ] Stronger endings judge · A03
- [ ] Life speaks first · A04
- [ ] Inbox deleted · A05
