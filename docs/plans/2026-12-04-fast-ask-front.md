# A fast front for Ask Life

Explanation and plan: whether Ask Life should get a fast conversational layer in front of the agents that do the
work, what it would own, and how the T3 trial tests it before Life's own runtimes change. Asked by the owner on
4 Dec 2026. Nothing here is built until the owner picks.

## The question

The owner wants Ask Life to answer in seconds, talk well, and say "on it" and hand anything deep to a session with
proper intelligence, never going deep itself. The T3 trial (`tools/t3-life-poc`) made the question sharp: there, one
Opus thread answers Ask Life, triages batches of matters, takes card answers and the owner's own dev chat.

## What Life already has

Life's design already splits the talking from the work. This plan does not add a layer; it makes the one that exists
do its job.

- The main session (glossary, "main session"; `desk/main-session.ts`) is the front. It wakes only on the owner's
  words, never on the clock or a batch (`.claude/rules/desk.md`, 21 Nov 2026). It is kept small: shell and read tools
  only (`MAIN_SESSION_TOOLS`), reads within `READ_BUDGET`, low effort, a fresh session once outgrown.
- Its brief (`MAIN_BRIEF`, `desk/main-session-prompt.ts`) already holds the handoff: work that fits a chat reply in
  the turn, anything longer to an agent (`tell_agent`, shown as under way, with each kind's measured time); a matter
  question to its agent (`tell_agent` kind `question`) with a one-minute wait (`QUESTION_WAIT`,
  `desk/agent-questions.ts`), past which it answers from the record and the reply lands as a `follows` thread entry.
  Only a question has that way back: other handed work (`lookup`, `research`, …) has no reply into the thread, and
  `tell_agent` is refused when no worker is active (`placeOf`, `desk/main-session-handed-work.ts`).
- The workers are the Personal agent (every matter no project's agent takes) and project agents. The Personal agent
  was never decided against; the 26 Nov audit (`docs/research/2026-11-26-global-audit.md`) proposed folding the
  caretaker into it, not removing it.
- A model is per agent (`modelOf`, `host/desk-read.ts`; `change_model` on the owner's word, through the connector: the main session
  cannot change itself, `desk/door-mcp.ts`), so the front can run a
  different model from the workers with no new code.

## The evidence

From the desk's store (`turn`, `thread_entry`, `handed_work`), the trial's `asks.jsonl` and its main thread's runs,
26 Nov to 4 Dec 2026:

| Measure | Value |
|---|---|
| Native main session asks since 25 Nov | 46, all on Opus 5.5 |
| Their whole time, median / p90 | 13 s / 44 s |
| Context at a turn's end, mean / max | about 56k / 99k tokens (input read over a whole turn: 143k) |
| Work ever handed on (`handed_work`), main questions, follow-up entries | 0, 0, 0 |
| Trial asks on 4 Dec, whole time median / max | 27 s / 45 s |

What went wrong on 4 Dec, ask by ask:

- Entries 50–51: asked for a family member's latest asks, the answer listed them from the inbox without opening the
  chat. Challenged (entry 53), then re-asked (59), it read the whole chat and answered correctly in 45 s. This is the
  failure that matters: a claim of a check it never made.
- Entries 53, 55, 56: refused at once, "No agent works on this yet", because a matter's conversation with no agent
  open had nowhere to go. Fixed by #2148 at 07:12 UTC; the owner re-asked at 07:22. This is the two-hour gap, not
  triage.
- Entry 54: "T3 didn't answer": Life was restarting (the watcher logged it unreachable at 06:26).
- Runs 31–33 of the trial's main thread: three re-asks sent together waited behind each other, the last 31 s before it
  began. No ask that day waited behind a triage batch, but nothing stops one from doing so.

So the latency is the model and its reads, not the routing; the handoff Life designed has never fired (no worker was
active to take it); and the real harm was an answer that sounded checked.

## Options

| | Latency | Cost | Shallow or wrong answers | Handoff |
|---|---|---|---|---|
| A. Keep one deep session for everything (the trial today) | Queues behind any other turn; 8–45 s alone | Highest: Opus on a large shared context | Least shallow, but still claimed an unread check | None |
| B. A new router model in front of the main session | Adds a hop to every deep ask | A second model on every ask | The router never answers, so no new risk, but no speed either | Every ask is a handoff |
| C. A new Personal matters agent | No change: it is a worker, not a front | Another standing session | No change | Already exists natively |
| D. The main session as a fast front, as designed: its own session, a fast model, a time budget, an honesty rule | Seconds for answers from one or two reads | Low per ask; deep work costs what it costs today | Higher with a fast model unless every claim is tied to a read | `tell_agent` / main question, "on it", a `follows` entry |

D is the recommendation. B and C solve problems the owner does not have; A is what failed.

## The target design (D)

The front owns the conversation: understanding the owner's words, answering from cheap reads (the inbox, a matter's
record, a calendar, one chat), acting on the owner's explicit words through its door, and handing on. It does not own
investigation, drafting beyond a single message, multi-step research, or any matter an agent holds.

1. One front, one voice. Only the main session writes in Ask Life. A worker's result reaches the owner as a
   `follows` entry the desk writes from the worker's reply, never a second voice in the thread. Natively only a
   `question` has that path today; every kind of handed work needs it (see "Into Life").
   A worker may still ask cards, as today.
2. Its own session, woken only by the owner's words. Natively this holds already; the trial breaks it and is fixed
   first.
3. A fast model on the front only (`change_model` on the main session, on the owner's yes), low effort. Its carried
   context is already capped (`MAIN_CONTEXT_MAX`, 60k, `desk/main-session-fresh.ts`); the time goes into the reads
   each turn makes, which the budget bounds.
4. A budget in reads, not a judgment of difficulty (a model cannot watch the clock mid-turn): if answering needs more
   than two reads, it says what it is doing ("On it: reading the whole chat") and hands on, with the owner's words verbatim as `said`
   and the kind, so the worker gets the full context (`read_handed_conversation`).
5. The honesty rule, in every runtime's brief: a sentence about what Life holds names what was read this turn; what
   was not read is said plainly ("from your inbox; I haven't opened the chat"). This lands first, on any model, since
   it fixes the failure seen.

Side effects and how each is held:

- Contradictions between front and worker: the worker's result supersedes, posted as a `follows` entry under the ask
  it answers, saying what changed.
- Lost context across the handoff: the owner's words go verbatim, the worker reads the talk around them; nothing is
  summarised by the front.
- Double handling: the owner's words on a matter's own screen go to its agent by code (`tellMatter`); a general ask
  about a held matter relies on the brief to hand it on with `tell_agent`, and the front never acts on a held matter
  itself.
- Cost: cheaper asks, but each handoff starts a worker turn on the stronger model. Measured below, as handoffs per ask.
- Handoffs that never return: the phone shows "under way" with the `HANDED_END` estimate, but an overdue one stays at
  "About 1 min left" (`ThreadView.swift`); marking it overdue is a small follow-up if handoffs stall.
- Runtime portability: the rules live in `MAIN_BRIEF` and the door, the same on Claude SDK, Codex and pi; only the
  model name differs per runtime.

## Proof in the T3 trial first

Each phase runs live on normal use (no replays) until it has 15 asks, about three days at today's rate, on the trial
only; Life's code does not change.

1. A dedicated Ask thread. `asks.ts` sends asks to a new thread with its own brief (the front's rules above, the
   honesty rule included), still on Opus. Triage, card answers and dev chat stay on the main thread. Handoff: `t3
   thread send` to the main thread or the matter's outcome session.
2. A fast model on that thread (Sonnet 5.5, low effort), on the owner's yes.

The trial has one gap: an outside answerer answers each ask once (`desk/main-session-outside.ts`), so a worker's
result cannot land as a `follows` entry. Without that, the phases test speed, honesty and a front of its own, and
the "on it" loop only in part: a result reaches the owner in the next answer or as a card. Letting the asks answerer
post one follow-up per ask is a connector change and the owner's call.

Measures, per phase, from `asks.jsonl`, `thread_entry` and the Ask thread's runs. Unread claims are audited by
hand: each answer against its run's tool calls in T3's store. `asks.ts` logs each handoff it sees.

| Measure | Works if |
|---|---|
| First words, median / p90 | under 5 s / under 15 s in phase 2 |
| Unread claims: a sentence asserting a check with no matching read in the turn's tool calls | zero |
| The owner's challenges ("are you sure", "did you check") and re-asks | fewer than the baseline above |
| Handoffs per ask, and the time to each one's result | reported; no handoff left without a result |
| Asks waiting behind another turn | none but the owner's own, sent back to back |

## Into Life

If phase 2 meets its marks: the honesty rule and the budget go into `MAIN_BRIEF` (a strict path, with plan review);
the main session moves to the fast model by `change_model` on the owner's yes; the desk gives every kind of handed
work a `follows` reply into the thread, and stands the Personal agent when handed work finds no active worker (as it
already does for a confirmed arrival); and the trial's settings line `asksAnsweredBy` is removed. If it misses: the honesty rule and the dedicated
session stay, on Opus, and the fast model is dropped.

## Owner decisions

- Go ahead with phase 1 in the trial.
- Phase 2's model (Sonnet 5.5 proposed).
- Whether the trial's asks answerer may post one follow-up per ask (a connector change).
