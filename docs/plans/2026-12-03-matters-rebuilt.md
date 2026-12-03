# Matters, rebuilt from what the owner actually did (3 Dec 2026)

Explanation: why Life did nothing for the owner for two weeks, and the shape that replaces matters, agents and cards
as the way Life gets things done. Merged from two independent designs (Fable and Gemini Neon, each with the same
brief, the live data read-only, and the code of Nod, Cindy, OpenClaw and OpenBot). Builds after
`2026-12-03-borrowed-to-nine.md`; supersedes its A2.

## The evidence

We replayed 19 Nov to 3 Dec: 172 things he handled, 123 after dedupe, 63 matters. He marked each one (handle,
prepare, tell, out; when) and wrote notes. The case file is his, so it lives in his data repo, never here; tests
here use a made-up fixture of the same shape.

- He wanted Life to handle 47 of 59, prepare 4, tell 3, stay out of 5; "right away" for 53.
- Life's matters against his: 38 the same, 15 split into 79 (the house dispute 14, a client pilot 13),
  5 partial, 5 missing. He wants 16 of the splits as one.
- Today's score: grouping 38/63, facts that should close a matter 0/5, his rules respected 0/9, what he wanted 0/59.

## Why Life did nothing

1. All six project agents stopped on 25–26 Nov and never restarted; the hand-out (`desk.handOut`) is off.
2. The Personal agent files house, his client and shop work as "noise, not mine", and one open card per assignment
   lets one unanswered card block every arrival behind it.
3. His old instruction "don't ask him about code" silenced all client work.
4. Cards were the only channel: 118 asked in a week, 29 answered. 85% of agent turns ended `waited`. His own
   sit-down sessions sent more through Life than Life's agents did.
5. The unit is an obligation, not a thing he is getting done, and an agent holds a whole project's matters.
6. The attention migration froze 418 matters (fixed by A1, #2021).
7. A rule he stated (the shop manager handles supplier orders) was stored as `what-to-ask`, read by nothing, and
   never applied to the nine matters already open. A closing fact (the old MacBook already erased) sat in another
   chat; nothing re-read the matter when that person wrote.

## The shape

### 1. A matter is one thing he is getting done, with one ending

What the observer writes today (one obligation) becomes a **step** inside a matter. The observer files each need
into the open matter with the same ending (shown candidates by people, chats and project), else opens one. A matter
has a home project and may touch others; a project is context only (directory entry, situation, rules, repos),
never a unit of work. His word regroups ("these are one", "separate"). One matter store replaces the two that exist
today (`memory/matters.jsonl` and the attention store).

### 2. Every matter has one agent thread; its file is its memory

The desk opens the matter's thread at its first work; an errand ends in its first turn. Every wake opens with the
matter file (record, lines in time order, notes, drafts), so a thread that outgrows its context starts fresh. New
messages from the matter's people and chats reach its thread as data. The main session coordinates: his words
about a matter go to its thread. Project agents, the Personal agent, the hand-out pace, the new matter check, the
your-move card and the one-card-per-assignment lock are deleted.

### 3. The seat: where he works a matter with its agent

He often edits a draft or needs a back-and-forth. The **seat** is where he sits with a matter's own thread: Life
keeps gathering into it, he talks, drafts change, and a send is still a card he taps. Nothing is pasted either way.

- **Every user: Life.app is the seat.** The matter's page on the phone and the Mac is a conversation with that
  matter's thread, running on Life's own runtimes (pi, Claude, Codex). This is the product; it needs nothing else
  installed.
- **A user with T3 Code (the owner): T3 is another seat** for the same thread, behind the same contract. For code
  (client work) and long cases like the house, Life opens a T3 thread, briefs it with the matter
  file, feeds it new lines (`t3_thread_send`, tagged `life:` so Life tells its messages from his), and reads back
  a typed result (status, summary, next step, PR) into the matter file. He takes over by typing there.
- **Code without T3:** Life never writes code. It hands the work to the user's registered coding agent (Claude
  Code, Codex), or, with none, tells the user.

"Sit down" on any matter opens its seat; T3 is used only where it's registered. The first spike of step 5 checks
that the desk can drive T3's thread tools from outside a T3 thread.

### 4. Who has it

| State | Life | Enters by |
|---|---|---|
| **Life has it** | works up to the next send or payment, then shows the finished thing | default for a matter of his own; his "handle that" |
| **He has it** | gathers and files, silent | "I'm handling it"; he types in the seat; he did Life's step himself |
| **Waiting** | nothing until a person's line or a date | someone's "hold off"; his "not now"; Life's own wait |
| **Out** | nothing | his rule; "I don't care" |

Only his words, his observed acts and dates move it; nothing predicts. A matter he holds that passes its date with
no act of his gets its next step prepared quietly and one line: "ready if you want it".

### 5. Rules he states once

Rules stay instructions, with three repairs: heard wherever he talks to Life (card notes included) and said back
with Undo; applied at once to every open matter in scope; and able to grant (`handle`), not only silence. "The shop
manager handles supplier orders" closes the nine supplier matters at once.

### 6. One wait per matter, always with a reopen date

On whom, until when, what reopens it. "Hold off, maybe I have a solution" holds the door repair and reopens it when
the manager stays silent. His "not now" is the same wait.

### 7. Facts that close a matter

- A person on a matter writes: the matter is re-read (catches the erased MacBook). Every mail account is read.
- A premise about him (a mass notice from a bank or broker) is never offered as work: it is asked once
  ("anything there?"), and his answer stays as a fact on that organization.

## The owner's rulings (3 Dec)

- Life starts work on any matter of his own without his Start, within the spending stop. Replaces the 18 Nov rule.
- A T3 thread Life opens works at full access and merges on the debt verdict, like his own coding threads.
- Folding the stored matters into the new shape is a migration: built on a copy, the before-and-after list shown,
  run only on his OK.
- Life.app must work for users without T3 Code (it is being packaged for them): T3 is one seat, never the only one.
- Unchanged: a message in his name is a card he taps (his Trust & Safety plan may change that); payments stay his
  hand (his Credential Handoff plan).

## Build, in order

Each step is scored by replaying the 63 matters.

- [ ] **0. The replay.** The case file in his data repo, a made-up fixture here, six scores: grouping, facts
  closing, rules respected, control matches his answer, holds, prepared before he did it by hand.
- [ ] **1. A matter is a thing.** Steps filed into matters, one store, regroup by his word, the fold migration.
  Target: grouping 57/63; house 14 to 1, the client pilot 13 to 1.
- [ ] **2. Rules and facts.** Card notes reach the rule reader, `handle` grants, re-apply on a new rule, re-read on
  a person's line, every mail account, the premise question. Target: supplier matters shown 0/9, facts closing 4/5.
- [ ] **3. Control and the one wait.** The four states, their signals, the stall line. Target: 54/59 match his answers.
- [ ] **4. One thread per matter.** Delete project agents, the Personal agent, the hand-out, the one-card lock, the
  your-move card. Target: turns that change nothing under 10% (85% today).
- [ ] **5. The seat on Life.app.** The matter's page as a conversation with its thread, phone and Mac. Target: a
  week on one matter with nothing pasted by hand.
- [ ] **6. T3 as a seat.** Spike first, then open, brief, feed and read back T3 threads; take-over and hand-back.
  Target, live: one client matter worked in T3, taken over and handed back once.

## Debt plan

Track: strict (desk, memory writers, a migration, prompts)
Signed: anthropic/claude-opus-5-5 (effort: medium)
Shape: one matter store, one thread per matter, one seat contract (Life.app, T3), one wait, one control state.
Deletes: the attention store as a second matter store, project agents and the Personal agent, the hand-out and its
pace, the new matter check, the your-move card, the one-card-per-assignment lock, the assignment's own wait.
Kept: Life's own runtimes (users without T3 need them); A2 of the borrowed plan is dropped (#2011), R4 held (#2014).
