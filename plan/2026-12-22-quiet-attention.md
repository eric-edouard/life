# Quiet attention: Life follows less and speaks first [DRAFTING]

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

Two failures to keep as made-up cases: a promise pinned on the wrong person because the same words were spoken and texted to someone else, and a matter that drifted from a physical job to a web article because the to-do's own note was not read.

## The attention mechanism

Three levels. A thing moves up only by his word or by consequence.

| Level | What it is | What Life does |
|---|---|---|
| **Noticed** (default) | A fact in memory, as today's observations | Nothing. Found when asked. May be mentioned when now is a good moment |
| **Followed** | An open matter | Keeps track, wakes on its date or person, may be worked on |
| **Told** | One line in the thread, or a push at his interruption level | Said once, again only if something changed |

**Followed starts only from:** his ask or "follow this"; his standing instruction covering it; or money, legal, health or a promise with a real consequence if missed. The model judges the consequence; code does not match words. Requests about building Life are never followed: they live where the work happens.

**Followed ends by:** done, let go, or his "stop following". An open matter is asleep when it has a reason to return and nothing to do before it.

**No new stored shape.** Noticed is an observation. Asleep is an open matter with a `watch` or `nextLook`. Let go is `closed` with `dropped`. No migration, no new setting: "follow", "less of this" and "always tell me about X" are his standing instructions, which already exist.

## Steps

### PR 1 · Follow less (server, strict; observer prompt bump, approved)
- The observer opens a matter only for the three reasons above, and names which one. Everything else stays an observation.
- Before opening, it checks the same words in other channels and the people in them. Before closing, it reads a to-do item's own note.
- Asked aloud still opens: an ask to Life is `ask`, not `inferred`.
- Kept whole: `direct` standing asks, reply matters under Draft my replies, his holds, reopen rules.
- **Check:** made-up cases for each reason, each near miss, and both failures above. Then the real 11 to 22 Dec arrivals on a private copy: at least 60 of the 65 kept consequential matters must still open. List every miss.

### PR 2 · A stronger judge for endings
- The nightly sweep uses a strong model with tools, on matters that changed or whose date passed, never the whole list each night. Within his memory budget.
- It closes with proof, puts to sleep with a reason, or lets go. It asks only about money, legal, health or a promise it can't settle, and never what a source can answer.
- Matters stuck in `closing` are judged too. There are 11.

### PR 3 · Life speaks first
- Starts after the wake table (#4710) lands, as one row in it.
- On his first open of the day, or an open after something followed really changed, the main session gets his situation, the followed matters, what he acted on or ignored, and the moment. It writes one ordinary message, or stays silent. Silence is a normal result.
- Prepared from the half-hourly page refresh, so opening never waits. If it isn't ready, the thread opens as usual.
- Never clears, scrolls or covers the thread. No push.
- Ignored once: the model decides whether it is worth saying again, knowing it was ignored.
- `agent-service.md` says the main session wakes only on his words: that rule gets this one exception, with his ruling. The turn may read and speak. It may not send, change or start work.

### PR 4 · The Inbox goes
- "What else is open?" answers with everything. Cards stay in the thread where they were asked.
- Held cards, computer updates, sign-ins and voice names get their home first, with the Settings and voice threads.
- Then the tab, its badge, its reads and tests are deleted together.

## Tuning

One lever at a time. The interruption level stays Important while PR 1 lands; following less is already the big cut. After a week, read: opened by reason, told, acted on, ignored, missed. Change the prompt from those cases. No scores, thresholds or counters that decide for the model.

## Risks

- **Too quiet:** a consequential thing stays only noticed. The nightly sweep looks once at the day's untracked observations for the four kinds.
- **The cheap model can't judge consequence.** If PR 1's check fails, that one decision goes to a stronger model, not to a word list.
- **Overlap:** #4725 (how cards tell him), #4708 (settings pages), #4715 (voice names).

## Milestones

- [ ] Follow less · A01
- [ ] Stronger endings judge · A02
- [ ] Life speaks first · A03
- [ ] Inbox deleted · A04
