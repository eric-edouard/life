# The Live Activity shows what Life is doing [DRAFTING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/expand-live-activity-status
PRs: none yet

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

**One value, `LifeActivityState`** (Kit, `Glance`), is ActivityKit's content on both sides:

- `lead`: `heyLife(HeyLifeState)`, `asked(AskedState)`, `agents(id)` once the answer has been up 5 minutes and handed
  work still runs, or `send(SendState)` (phone only, never pushed).
- `AskedState`: the ask's id, his words, and a phase: `sending`, `waiting(count)`, `answering(entry, step)`,
  `answered(entry, firstLine)`, `ended(entry, line, canContinue)`.
- `needs`: `faceID`, or absent.
- `agents`: at most 3 (`provider`, `doing`, `title`, `done`, `total`, `isSilent`) and `agentCount`.
- `at`: when the computer wrote it ("Last heard").

`LifeActivityPresentation(state, isStale)` is the only place that turns it into words, a mark, an island word and a
link. A `heyLife` lead takes its words from `HeyLifePresentation`, unchanged.

**Phone**

- `LifeActivityHost` (`Life/LiveActivity/`): ActivityKit alone. Start, update, end, adopt a pushed one, tokens,
  dismissals, one activity at a time. It knows no ask.
- `HeyLifeOutside` keeps every Hey Life rule and its tests; a small feeder runs its commands on the host. The local
  notification fallback stays with it.
- `AskedOutside` (Kit, pure, tested): typed asks. Starts at the send, in front. The activity's id is the ask's own key.
  Locally it only adds what the Mac cannot say (out of reach, waiting) and ends it at once when the answer lands in
  front with no handed work running. A follow-up typed while Life answers joins the running activity.
- Sends: when an answer to a card still runs after 3 s with the app in front and nothing else showing, a `send` lead
  shows; it ends with the result, a failure stays 15 min.
- The widget draws `LifeActivityPresentation` and nothing else. `WorkRing`, `ProviderMark` and their marks move to
  `LifeUI` so the pill and the activity draw the same ring.

**Mac, Life's server**

- One hook where the main session's turn reports its lines (`askLife`'s `say`) records the step and pushes the state for
  every ask; it replaces the spoken-only one. A `face_id` line sets `needs`, the next line clears it.
- `pushHeyLifeState` becomes `pushActivityState`: a spoken ask is named by its wake, as today; a typed one by its key.
- One tick phase posts the running agents (`readAgentWork`, the pill's own read) when they change, and every 5 min while
  an activity is live, with the entries whose handed work still runs (`handedWorkOfEntry`).

**Mac, voice server** (holds the tokens and sends to the relay)

- `push/life-activity.ts`: generic delivery. Tokens, the pairing check, order, retry, `end`.
- `push/hey-life-activity.ts`: what is Hey Life's alone. Wakes, push-to-start, follow-up holds, finalisation.
- `POST /notifications/hey-life` becomes `POST /notifications/activity` (an ask by wake or by key), and
  `POST /notifications/activity-agents` takes the agents. A typed ask's state is kept only once an activity has
  registered its token; Life then pushes the current state, so no words wait for nobody.
- Tables keep their names and columns: no migration. A typed ask's row holds its asked time in `wake_start` and
  `wake_end`, said in the schema's comment.
- Agents alone go at priority 5; an ask's change, `needs` and an end go at 10.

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
| Starts an activity | typed ask in front; Hey Life wake; slow send in front | typed in background (Siri, share); background agents; a follow-up while one runs |
| Words leave by push | paired client's token registered for that ask | no token; revoked or unattributed client; `send` and `waiting` leads |
| Held open after the answer | work handed by this ask still runs | other agents running; handed work done; 8 h passed |

## Decisions

- Base on main, not on #4670 (open). Its overlap is a few lines; type names of Hey Life stay to keep it that way.
- The Mac's push, not the phone, is the source of every state after the send: the phone sleeps.
- Agents shown are all those running, as in the pill. Only work handed by the ask keeps the activity open.
- No setting: the system's Live Activities switch is his off switch (his ruling of 21 Dec 2026).

## Proof

- Kit: every state's words; `AskedOutside` event orders; all existing Hey Life suites unchanged but for the wrapper; the
  relay's fixture decodes in Swift.
- Voice server: typed ask with and without a token, revoked client, order, retry, agents merge and hold, 8 h end.
- Life's server: typed and spoken steps push once per change; Face ID sets and clears; the tick phase posts on change.
- Simulator: every state on the Lock Screen and in the island (compact, minimal, expanded), light and dark, iPhone 18
  and Duo, then an independent visual review.
- After landing: one typed question on his phone, read from `bun run events apns`.

## Milestones

- [ ] Plan reviewed · L01
- [ ] State, presentation and rules in Kit · L02
- [ ] Phone host split from Hey Life, typed asks and sends · L03
- [ ] Widget and shared rings, all states · L04
- [ ] Relay and voice server: generic delivery, agents · L05
- [ ] Life's server: one hook, Face ID, agents phase · L06
- [ ] Docs, privacy lines, glossary · L07
- [ ] Proof, visual review, independent PR review · L08
- [ ] Landed and seen on his phone · L09
