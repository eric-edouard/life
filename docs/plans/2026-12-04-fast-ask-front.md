# Ask Life: live progress in one voice

Explanation and plan: how Ask Life stays responsive without a second conversational layer. One status line under
each ask shows what Life is really doing, through every handoff, and the owner waits while watching it. Asked by the
owner on 4 Dec 2026; revised the same day on the owner's answer ("there's only one agent, and it's Life"). Nothing
here is built until the owner says yes to the connector write below.

## The owner's answer

It's fine to make the owner wait, as long as they see what is happening. The status line under the ask should
surface every step as it happens ("looking into it", "opening this and that"), including the steps of whatever
session the work is handed to. The owner never needs to know about agents. No "come back later" for a simple ask. A
fast model comes second, only once this is proven.

## What exists

- A native main session turn already streams code-written steps: each tool call becomes one line, a verb and an
  object chosen by the tool, never an agent's name, a query or a ref (`stepOf`, `STEPS`,
  `desk/main-session-lines.ts`), carried as `MainSessionLine` `step` beside `status` and `thinking`
  (`records/main-session-wire.ts`). The phone draws them in one line (`StepsLine.swift`; the truthful status of #2143).
- Once work is handed on (`tell_agent`), the turn reacts 👀 and answers, and the thread read shows the handed work under the ask with its agent's quiet line (`doing`, written only at `set_wait` or `write_notes`) and an
  estimate (`host/life-thread.ts`). The worker's tool calls never reach the ask. The phone holds an overdue estimate at
  "About 1 min left" (`ThreadView.swift`).
- A question to a worker (`tell_agent` kind `question`, a `main_question`, not handed work) waits one minute
  (`QUESTION_WAIT`, `desk/agent-questions.ts`; the wait in `desk/main-session-handed-work.ts`), then the main session answers
  from the record and says the reply will follow. That is the "come back later" the owner rejects.
- The T3 trial's asks answerer (`tools/t3-life-poc/asks.ts`) sends only `thinking` on pick-up (repeated each minute,
  which keeps the phone's stream open past its 255 s idle close) and the answer's words (`answer_ask` with `partial`,
  `desk/main-session-outside.ts`). Its tool calls show nothing, though T3's store holds them per run
  (`orchestration_v2_projection_turn_items`, types `dynamic_tool` and `command_execution`).
- A result reaching the ask later is a follow-up entry. One writer, `followEntry`, now covers both a native agent's
  late reply and the trial's `answer_ask` `follows` (#2177, the ask-context thread). This plan reuses it.

## Evidence

From the desk's store and the trial's logs, 25 Nov to 4 Dec 2026: 46 native asks on Opus 5.5 took 13 s at the median
and 44 s at p90. Nothing was ever handed on (`handed_work`, main questions and follow-up entries all empty). On 4 Dec
the trial's asks took 27 s at the median and 45 s at most.

- The worst failure was an answer that sounded checked. It listed a family member's asks from the inbox without
  opening the chat. Asked again, it read the chat and was right, in 45 s.
- The two-hour gap that morning was Life refusing a matter's words with no agent open, not the asks waiting. #2148
  fixed it.
- No ask waited behind a triage batch. Three asks sent together waited behind each other, up to 31 s.

A wait of 30 to 45 s is not the harm. The harm is waiting with nothing on screen, or being told something was checked
when it wasn't.


## The design

### One status line per ask

Every ask has one live line: the latest of its states (received, waiting behind the last ask, thinking) and steps
(reading, opening, searching, handing on, drafting). One piece of code (`stepOf`) writes it in Life's voice, from the
name of the tool actually called. No agent writes its words, so it cannot claim a read that didn't happen, and it names
no agent or session. A step is a stream line, as today: nothing about it is stored.

### No "come back later" for a simple ask

A question, a lookup or a single read is answered within the ask, the owner watching the steps: the session that
picked the ask up does that work itself rather than handing it on. Only work that cannot fit an ask (research, a
booking, a project) is handed on; the ask is answered "under way", and its result comes as a follow-up (#2177's
`follows`, `followEntry`).

### The honesty rule

An answer about what Life holds names what was read in this ask; what wasn't read is said plainly ("from your inbox;
I haven't opened the chat"). The step line already shows the reads; the rule makes the words match it.

### Dropped or later

- A separate Ask session: dropped. It comes back only if the measures show asks waiting behind other turns, beyond
  the owner's own asks sent back to back.
- A fast model for the front (Sonnet 5.5, the owner's pick): after phase 1 holds, by `change_model` through the
  connector.
- More specific steps ("Reading your chat with <person>", a matter's name): later, inside `STEPS`, only from names
  the directory already shows, never a query, an address or a number.

## Phase 1: the T3 trial

The trial feeds the same line, and the honesty rule goes into its briefs (`asks.ts`'s ask prompt, `briefs/main.md`,
`briefs/outcome.md`). It needs one more connector write, the owner's yes:

`answer_ask` with `step`: `{ entry, step: { tool } }`

- `tool` is the bare name of the tool the session called (a runtime prefix dropped), at most 64 characters of
  `[a-z_]`; anything else is refused. Life turns it into the line with `stepOf`, an unknown tool reading "Looking into
  it". No other field: no free text of the answerer's reaches the phone.
- It is accepted only from the asks answerer that `desk.asksAnsweredBy` names, and only on an ask it picked up and
  has not answered. It never comes with `text`, `partial` or `follows`.
- It stores nothing. It is said on the ask's stream as a native step is; a step after words starts the words again, as
  a native tool call does (`hearSoFar`'s `heardText` reset). At most one step per second counts; the rest are dropped.
- It sends nothing and edits nothing else, and nothing new leaves the Mac. It is recorded beside `answer_ask` in
  `AGENTS.md`, `.claude/rules/acts-and-sends.md` and `SECURITY.md` in the same PR.

In the trial, `asks.ts` already reads the running turn from T3's store every 300 ms. It will also read the turn's
tool calls and post each new one as a `step`, logging each to `asks.jsonl`. Work handed to another T3 thread shows
no live steps after the answer in phase 1. Its result comes as a follow-up.

## Phase 2: native Life, once phase 1 holds

Native Life has never handed work on (0 rows in 10 days), so the live line through a handoff is built here only once
the trial shows the owner wants it. Each part is a strict path with its plan review:

- The honesty rule and "do simple work in the ask" go into `MAIN_BRIEF`. Simple asks then stop using the one-minute
  `QUESTION_WAIT` fallback.
- A handed worker's steps. `Runtime.send` and `start` gain the update callback that only `talk` has today
  (`runtimes/contract.ts`, `desk-clock.ts`). The latest step is kept per assignment in the desk's store (a store step),
  because the thread read runs in the gateway process (`host/life-thread.ts`) and cannot see the desk's memory. It is
  shown as `handed[].doing` when newer than the quiet line.
- Steps for the worker's own tools. `STEPS` maps Life's reads only, so shell, file and door calls all read "Looking
  into it". Plain entries for those come first.
- A native turn hears `thinking` each minute, as the trial does, so a long ask outlives the stream's idle close. Any
  wait inside it stays under `MAIN_TURN_LIMIT` and ends on Stop.
- The same for the trial after an answer: an under-way line for an answered ask while its follow-up is owed.

## Who builds what

- Phase 1, Life's `step` write and the trial: this thread, after the owner's yes, with its regression cases.
- Phase 2's server parts: this thread, once phase 1 holds.
- Phone: the iOS UI thread. Phase 1 needs nothing new, because `StepsLine` already draws `step` lines and keeps them
  across `thinking`. For phase 2, it draws `handed[].doing` live while work is under way and replaces the frozen
  "About 1 min left".

## Measures

Measured live on normal use over at least 15 asks, from `thread_entry`, `asks.jsonl` and each run's tool calls in T3's
store. The 4 Dec baseline is 10 asks, with 1 challenge ("are you sure…") and 3 re-asks.

| Measure | Works if |
|---|---|
| Time from pick-up to its first line (a step or words) | under 3 s (the watcher's 1 s poll comes on top) |
| Longest stretch with no new step while Life's tools run | reported; under 15 s for an ask using only Life's reads |
| Simple asks ending "the reply will follow" or "under way" | none |
| Unread claims: an answer asserting a check with no matching read (audited by hand against the run's tool calls) | none |
| The owner's challenges and re-asks | fewer per ask than the baseline |
| Asks waiting behind another turn, beyond the owner's own sent together | none; any brings back a separate Ask session |

Once these hold, phase 2 starts, and the fast model is tried on the same measures plus the answer time.

## Owner decision

- Phase 1's connector write, `answer_ask` with `step`, exactly as specified above: yes or no.
