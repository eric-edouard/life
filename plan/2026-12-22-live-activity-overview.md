# The Live Activity shows what Life is doing [DONE]

Created: 2026-12-22
Updated: 2026-12-23
Branch: t3/expand-live-activity-status
PRs: #4700, #4782, #4805, #4806, #4824, #4839, #4847

## Goal

Today the Live Activity exists only for "Hey Life". It becomes a brief overview of what Life is doing for the owner,
with the main thread as its reference for words, order and look. The Hey Life part becomes one input among others.

Success: each of the eight states below shows on the Lock Screen and in the Dynamic Island, driven by the same facts the
thread draws; "Hey Life" behaves as before; no file mixes ActivityKit with an ask's rules.

## What the owner approved (22 Dec 2026)

1. All eight states of the mockup, plus an approved send when it is slow or fails.
2. **Privacy:** what he types, Life's steps and the answer's first line, and agents' task titles, steps and provider names
   may go in plain text through the relay and Apple to his own phone.

| State | Title | Line under it | Island |
|---|---|---|---|
| Thinking | Life's L, the step, one shimmer sweep per step | his question, quoted | Answering |
| Thinking, agents too | same | same, then stacked rings, "3 agents working" | rings |
| One agent | ring with the provider's mark, its step | "Bike repair · Step 3 of 5" | 3 of 5 |
| Several agents | stacked rings, "3 agents working" | none | 3 |
| Out of reach | "Your computer isn’t answering" | "1 request waits. It goes when it’s back." | Waiting |
| Gone quiet | "No news from your computer" | "Last heard 14:02, checking your calendar" | No news |
| Error | the error's first sentence | the rest of it | Stopped |
| Needs him | "Confirm with Face ID" | "Life waits for you to finish this request" | Needs you |

One activity, never a pile. Order: needs him, problem, thinking, agents. It starts when he asks (typed or spoken) or
when an approved send is slow, and stays while agents work on what he asked. Background work he didn't ask for never
starts one. New messages, the calendar, the pendant and nightly work stay out.

## Limits that shape it

ActivityKit allows animations of 2 s at most and none on the Always-On screen, so the shimmer sweeps once per step and
rests. An app starts one only while in front (else push-to-start, which only Hey Life uses). 8 h at most, 4 KB per push,
priority 10 pushes are budgeted. A sleeping phone notices a dead computer only by `stale-date`.

## Shape

Revised after the first review (reshape at `aa60290773`): Life composes the whole picture and decides the end; the voice
server only delivers it.

**One value, `LifeActivityState`** (Kit, `Glance`), is ActivityKit's content on both sides:

- `id`, `at` (when the computer wrote it; absent until it has), `needs` (`faceID` or absent).
- `lead`: `heyLife(HeyLifeState)`, `asked(AskedState)` or `send(SendState)` (phone only, never pushed).
- `AskedState`: his words and a phase: `sending`, `waiting(count)` (both phone only), `answering(entry, step)`,
  `answered(entry, firstLine)`, `ended(entry, line, canContinue)`.
- `agents`: at most 3 (`provider`, `doing`, `title`, `done`, `total`, `isSilent`), `agentCount`, and `agentsLead`: true once
  the answer has been up 5 minutes and work it handed over still runs.

`LifeActivityPresentation(state, isStale)` is the only place that turns it into words, a mark, an island word and a
link. A `heyLife` lead takes its words from `HeyLifePresentation`, unchanged.

**Phone**

- `LifeActivityHost` (`Life/LiveActivity/`): ActivityKit alone. Start, update, end, adopt a pushed one, dismissals, one
  activity at a time. It knows no ask. It keeps each live activity's latest token until Life has stored it, and sends it
  again on reconnect, before the waiting asks go.
- **The newest ask wins, always.** Each ask has its own activity, named by its own key; starting one ends the others. The
  host reports that as `replaced`, which a feeder never revives (`HeyLifeOutside` treats it as his dismissal). No activity
  is ever shared by two asks.
- `HeyLifeOutside` keeps the Hey Life rules and their tests, with two more: it never ends an answered ask, by step or by
  timer, while its entry has handed work running (Life's end does), and its local updates change only `lead`, keeping
  the last pushed agents, `needs` and `at`. A small feeder runs its commands on the host. The local notification fallback
  stays with it.
- `AskedOutside` (Kit, pure, tested): typed asks. Starts at the send, in front. Locally it adds only what the Mac cannot
  say (sending, waiting) and ends it at once when the answer lands in front and the entry has no handed work.
- Phone-only states go stale after 2 minutes and then say what is true of a sleeping app: "Open Life to send it" for
  `sending` and `waiting`, "Open Life to check it" for `send`.
- Sends: when an answer to a card still runs after 3 s with the app in front and nothing else showing, a `send` lead
  shows "Sending your message" (island "Sending"); it ends with the result ("Sent"), and a failure keeps the server's
  reason for 15 min (island "Not sent").
- The widget draws `LifeActivityPresentation` and nothing else. The ring takes a small value type and lives in `LifeUI`
  with `ProviderMark` and its marks, so the pill and the activity draw the same ring; with no progress figure the
  activity's ring is a still arc.

**Mac, Life's server** (`main-session/live-activities.ts`, new)

- A stored list (cursor rows `live_activity:<ref>`, value the entry): `ref` is the ask's key for an ask typed in the app
  (`ask.inApp`), or its root wake. Written when the entry opens; a continuation of the same wake overwrites the entry.
- `liveActivityOf(db, ref, entry)`, pure over the store, composes the snapshot: the entry's words and phase (a steered
  entry takes its root's step and outcome), `needs` from its Face ID card being open now, `agents` from `readAgentWork`,
  and `isEnd`. Agents' `doing` and `title` are clipped to 80; above 3,200 bytes the agents go, their count stays.
- Settled means what the thread shows: an answer, an error (whatever `answered_at` says) or the thread's own `STALLED`
  rule, shared. A retry on the same entry writes the row again.
- The wake wins as `ref` when an ask has both a wake and a key; wakes match within 1 s. One post in flight per row; `at`
  doesn't count as a change.
- `isEnd`: settled and no work it handed has an open turn (one just handed over counts for 2 minutes), or deleted (then
  with no words), or 8 h old. Once taken, the row goes.
- One function posts each row whose snapshot changed, or every 5 min while it lives. It runs on a step, on an outcome and
  in one tick phase (every 5 s), which is also its retry. So Face ID, agents, holds, ends and restarts need no path of
  their own, and `thread-pushes.ts` goes back to alerts only: `pushHeyLifeState`, its superseding check and the queue's
  `alerted` flag are deleted.

**Mac, voice server** (holds the tokens and sends to the relay)

- `push/life-activity.ts`: generic delivery. Tokens, the pairing check, order, retry, end. It keeps an ask's latest state
  and hands it to a token that registers later, as today.
- `push/hey-life-activity.ts`: what is Hey Life's alone. Wakes, push-to-start, the follow-up hold and its finaliser, which
  runs only on `heyLife` leads and only once Life said `isEnd`.
- `POST /notifications/hey-life` becomes `POST /notifications/live-activity`: an ask by wake or by key, its snapshot,
  `isEnd`. No second route.
- Tables keep their names and columns: no migration. A typed ask's row holds its asked time in `wake_start` and
  `wake_end`; nothing reads those as a wake, since wakes are looked up in `hey_life_wake` and the finaliser goes by lead.
- An ask's phase, `needs` and an end go at priority 10; agents and heartbeats alone at 5. `stale-date` is 11 min, two
  heartbeats.

**Relay**: `lifeActivity` push kind with the new state's schema, strict as today. The attributes type becomes
`LifeActivityAttributes` on every side.

## Rollout and recovery

Phone, Mac app and relay follow main by themselves. While they differ, the old and new kinds do not match: the relay
refuses an unknown kind and iOS ignores an unknown attributes type, so an activity started in that window goes stale and
the thread stays right. No compatibility path, per the root `AGENTS.md`. Reverting the PR restores the old behaviour;
nothing stored changes shape except the `latest` JSON of asks under a day old, which a failed parse treats as absent.

## Classes that reach each new rule

| Rule | Allowed | Refused |
|---|---|---|
| Starts an activity | typed ask in front; Hey Life wake; slow send in front | typed in background (Siri, share, another app); background agents |
| Life posts a state | `ask.inApp`; a marked wake | Siri, another app, a told ask |
| Words leave by push | paired client's token registered for that ask | no token; revoked or unattributed client; phone-only states; a deleted ask's words |
| Held open after the answer | work this ask handed has an open turn | other agents running; queued or waiting work; 8 h passed |

## Decisions

- Base on main, not on #4670 (open). Its overlap is a few lines; type names of Hey Life stay to keep it that way.
- The Mac's push, not the phone, is the source of every state after the send: the phone sleeps.
- Agents shown are all those running, as in the pill. Only work handed by the ask keeps the activity open.
- No setting: the system's Live Activities switch is his off switch (his ruling of 21 Dec 2026).
- A state waits on his own Mac for its token, up to a day, as Hey Life's does; nothing leaves without the token.

## Reviews

- `aa60290773`: reshape, nine blockers, all folded in. `67b8fe939c`: those resolved, two rule changes asked (the phone
  must not end a held Hey Life ask; settled as the thread defines it), folded in here; no further full review needed.

## Proof

- Kit: every state's words, fresh and stale; `AskedOutside` event orders; Hey Life replaced by a typed ask is not
  revived; every existing Hey Life suite; the relay's fixture decodes in Swift; a token upload that fails, then recovers.
- Life's server: the answer lands with a hearer still connected; a steered entry and a refused steer; handed work queued,
  running, ended; Face ID beside a parallel tool; a deleted ask; a restart mid-hold; a failed post retried; Siri and
  another app post nothing; a restart before the turn is claimed; a typed ask refused before its prompt.
- Voice server: token before and after the state, revoked client, order, retry, a restart during a hold, the finaliser
  leaves typed and held asks alone; the largest state in Thai fits the relay's limit.
- Simulator: every state on the Lock Screen and in the island (compact, minimal, expanded), light and dark, iPhone 18
  and Duo, then an independent visual review.
- After landing: a real locked-phone question that hands work to an agent, read from the events, and the shimmer seen on
  a real Lock Screen.

## Milestones

- [x] Plan reviewed · L01
- [x] State, presentation and rules in Kit · L02
- [x] Phone host split from Hey Life, typed asks and sends · L03
- [x] Widget and shared rings, all states · L04
- [x] Relay and voice server: generic delivery, agents · L05
- [x] Life's server: one hook, Face ID, agents phase · L06
- [x] Docs, privacy lines, glossary · L07
- [x] Proof, visual review, independent PR review · L08
- [x] Landed and seen on his phone: thinking, answered and the expanded island. Not seen on a phone: agents leading,
  "No news", light mode, the Duo, and #4847's line limits · L09
