# Unanswered messages: audit and plan

6 Dec 2026. Read-only audit on copies of the archive and the desk store, then a plan. No code changed.
Code names are those of main at `153d6928f`.

## Audit numbers

One-to-one chats whose last line is the other person's (notices and deleted lines left out; raw, before any judgment):

| Network | 1:1 chats | Last line theirs | of which he ever wrote there | Since Life's archive went live (29 Oct) |
|---|---|---|---|---|
| Instagram | 248 | 178 | 153 | 15 |
| WhatsApp | 408 | 306 | 186 | 49 (24 he wrote in) |
| LINE | 91 | 83 | 34 | 67 (mostly accounts he never wrote to) |
| Messenger | 26 | 21 | 12 | 1 |

Instagram by date of the unanswered line: 2024: 9, 2025: 70, Jan to Sep 2026: 76, Oct 2026: 11, Nov 2026: 11,
Dec 2026: 2. Of the 178 last lines, 24 hold a question mark, 77 are under 20 characters, 10 are a shared story or link.

**Life's result on Instagram: 0 matters, 0 drafts, 0 agents woken for any of the 178.** Since 3 Dec the whole matter
store cites Instagram zero times. The desk's store holds 2 Instagram `arrival.confirmed` wakes ever, both for one
close person's chat, none for these.

### The 15 Instagram chats since 29 Oct, traced

| Chat | Unanswered line | What it is | Unit built | Read by a model | Where it stopped |
|---|---|---|---|---|---|
| P1 | 29 Oct | greeting after a long gap | yes | never | before arrival reading existed (it began 20 Nov) |
| P2 | 29 Oct | small talk, a question | yes | never | same |
| P3 | 6 Nov | a shared reel | yes | never | same |
| P4 | 6 Nov | a creator's automated reply | yes | never | same (rightly nothing) |
| P5 | 7 Nov | "you never come to visit me" | yes | never | same |
| P6 | 8 Nov | a creator's automated link | yes | never | same (rightly nothing) |
| P7 | 9 Nov | a business idea, "what do you think?" | yes | never | same |
| P8 | 10 Nov | asks him for a reference | yes | never | same |
| P9 | 5 and 18 Nov | "I have a question", then his name as a nudge | yes, the nudge's unit `drop: too-short` | never | same; today the nudge would still be dropped |
| P10 | 20 Nov | banter | yes | yes: nothing left | judged, rightly nothing |
| P11 | 20 Nov | banter | yes | yes: nothing left | judged, rightly nothing |
| P12 | 23 Nov | a visit announced, he answered, they sent details | yes | yes: `ask` at first, then nothing left after his reply | judged handled |
| P13 | 14 to 25 Nov | a venue's promotions | yes | yes: nothing left | rightly nothing |
| P14 | 2 Dec | "I have an awkward question to ask you" (same person as P1, new room) | yes | yes: old reader said `ask`, priority low; new pipeline screened it 3 Dec | no wake in the desk store, no matter raised; nothing records which stage said no |
| P15 | 6 Dec | banter with someone close | yes | yes | rightly nothing |

So: 9 of 15 were never read by anything (they arrived before 20 Nov and nothing looks back); 4 to 5 of the 15 are
replies he really owes (P7, P8, P9, P14, maybe P5); the one real ask that was read (P14) was judged an ask and then
went nowhere.

## Why Life does nothing: the exact lines

In order along the path. Each one alone is enough to stop a "someone wrote and he hasn't answered".

1. **Nothing reads a chat older than three days.** The watcher reads today only
   (`host/watch.ts`: `gather({ from: day, to: day })`). The night's catch-up is
   `const HELD_DAYS = 3;` (`host/nightly.ts`, `screenHeldArrivals`: "the `HELD_DAYS` days before today"). The 164
   Instagram chats from before Life, and anything that arrived while the Mac was off four days, are never screened.
2. **A short nudge is thrown away before any model.** `memory/units.ts`: `["too-short", (b) => … b.unit.stats.chars <
   SHORT_CHARS]` with `SHORT_CHARS = 12`, and `memory/arrival-gate.ts`: `if (seen.b.unit.drop) return "dropped";`.
   71 Instagram units carry `drop: too-short`. "Hey?", a name, "??" after an unanswered question is exactly a nudge.
3. **The filter prompt** (`prompts/memory-matter-filter.v1.md`): review is false when every record is "clearly
   routine, already handled in the conversation, irrelevant…" with "NO current request to {{owner}}, NO unresolved
   commitment or promise…". A friend's message that simply awaits an answer is none of the listed needs.
4. **The observer prompt** (`prompts/memory-matter-observer.v9.md`): "Create or update a matter ONLY for: 1. A concrete
   unhandled need: a request to {{owner}}, an unresolved commitment or promise by {{owner}}, a problem, a financial
   risk…" and "Skip ideas, casual remarks, routine chatter, general opportunities…" and "Age, unread status, and urgency
   words do not prove importance." A reply owed is not in the bar; being unanswered is told to count for nothing.
5. **If a matter were raised, it would be quiet.** Same prompt: "`delivery`: `"private"` for needed work that can
   wait; `"offer"` ONLY when a concrete consequence makes interrupting {{owner}} now worth it" and "`impact`: … `"low"`
   (stays private)". Then `matterGateOf` (`memory/matters/matter-delivery.ts`): private, uncertain or low impact is
   `quiet`: "in his inbox, at its bottom, never blocking, offered or handed out: his inbox is his to clean, his rule
   of 6 Dec 2026". `shouldInterrupt` is then false, so `pollArrivals` queues no `arrival.confirmed`, and the hand-out
   never gives it to an agent. No agent, no draft.
6. **Instagram people are strangers to the hand-out.** `isOneOfHis` (`memory/matters/matter-list.ts`): "never an
   `unknown:` ref… One made only of an unknown sender's words… waits for his own Start." Every Instagram unit's people
   are `unknown:` refs at build; only about 40 of the 179 senders are found in his directory, Contacts or the inferred
   people.
7. **The gate and the push** (`prompts/desk-gate.v2.md`): "`low`: small, casual, or easily done later"; and
   `.claude/rules/memory.md`: "low importance or weak evidence only under his `interrupt`". A casual reply's draft
   would never push. This one is right as a default; it is the preference he asks for.

Not a cause: "staying quiet is handling" appears in no prompt in force. The nearest line is the observer's "Silence
alone never proves a matter is done or urgent", which is about endings.

### Recovery today

- Screening: three days back, above. Quote: "the night screens what the day's gate held (`group-not-his`,
  `still-written`) or the watcher never reached, the `HELD_DAYS` days before today".
- The screening record forgets after seven days (`SEEN_RETENTION_MS = 7 * DAY`, `matter-arrival.ts`), which is why
  the window cannot simply be widened.
- Wakes: `pollArrivals` looks 12 hours back (`const LOOK_BACK = 12 * HOUR;`, `desk/wakes/arrival-route.ts`). A desk
  down longer loses the wake; the hand-out still finds the matter later, but only if it is not quiet (point 5).
- A failed chunk "retries every tick, no backoff" (`screenChunks`); offline runs return and retry. Fine.
- Were agents down? Arrival reading began 20 Nov, the desk's first event is 18 Nov. Before that nothing existed.
  Being down is not what happened to these; they were never in scope.
- Gap in what can be audited: no record says whether the filter or the observer turned a chunk down.

## Plan

One idea: **a reply he owes is a matter like any other**, raised by the observer, ended by his own message in that
chat, drafted by the agent that takes it, shown and pushed by the rules that already exist. Recovery comes from
reading state (which chats stand unanswered) instead of a window of days. No new pipeline, store or setting.

### 1. What counts as owed (extends the two prompts; no new stage)

Add one need to the bar in `memory-matter-filter` and `memory-matter-observer`: a person's message to {{owner}} in a
one-to-one chat that a person would expect an answer to, still unanswered: a question, an invitation, a proposal, news
told for a reaction, a nudge after silence. Model judgment, no date rule.

Not owed, said in the prompt: a line that closes an exchange (ok, thanks, an emoji, a reaction); a shared reel or
story with no words; a business, creator or automated account; a chat he never wrote in whose sender wants something
from a stranger.

How it is stored, all with fields that exist:

- `delivery: "private"`, `impact` by how close the person is and what is asked (the observer already gets people).
- `wait`: `{ "chat": "<key>", "from_me": true }`, `ends: true`. His own reply ends it, in code, no model.
- One per chat (`matterKey` from the chat); if it serves an open matter, it is a step there (the "one ending, one
  matter" rule, unchanged).
- When silence is his choice: his Drop on its card (`endByHisWord`) dismisses it, and `feedback: "not_useful"`
  already tells the observer not to raise the like from that sender. The observer dismisses one whose moment passed
  ("its moment passed with nothing left to regret", already in the prompt).

Delete from the observer prompt: "unread status" in "Age, unread status, and urgency words do not prove importance"
(age and urgency words stay).

### 2. Code gates (three small changes, each in the shared place)

- **Arrival gate**: a `too-short` unit in a direct chat is still shown to the reader when the other person's lines
  stand unanswered. The drop stays for extraction. One line in `waitOf`.
- **Who is known**: `isKnownToHim` also holds for someone he has written to one-to-one. That makes "don't draft for
  strangers" the default with no new rule: 153 of the 178 pass, 25 wait for his Start.
- **Hand-out of a quiet matter**: his rule of 6 Dec stands (quiet is never handed out) except where his `drafts`
  instruction grants it (scope `all`, `channel:instagram`, a person, a chat). `handOutGateOf` reads `effectOf(…,
  "drafts", "no-drafts")`, the same call `card-problems.ts` already makes. Without a grant he sees a quiet your move
  card ("Reply to person A: asks for a reference") and nothing is drafted.

### 3. Who drafts

The agent that takes the matter (the Personal agent, or the matter's own), through `request_decision` with a draft:
the only drafter Life has, already behind the send guard, the desk gate, one card per matter, one open draft per
chat, and withdrawn the moment he writes in the chat (`withdrawDraftsAnsweredInChat`). No draft step of Life's own:
it would be a second producer of decisions. The cost is bounded by what exists: `WORKING_AT_ONCE = 3` and the month's
amount. On a network whose bridge cannot send from this Mac the card is a draft to copy (`sendBlocked`), as today.

### 4. Recovery (replaces the three-day window)

- The night's pass (`screenHeldArrivals`) stops choosing by days. It asks each chat source one model-free question:
  which direct chats end on another person's line newer than his last line and newer than what Life screened there.
  It screens those lines, oldest chats last, capped per night like the sweep (`MIN_SWEEP_MATTERS`, `SWEEP_NIGHTS`).
  Per night at ten years of data: one indexed read per source, then only the unscreened lines.
- What was screened is kept per chat (the last line screened), in `watch/`, in place of per-message stamps that
  expire after seven days. State, not memory: no migration. `HELD_DAYS` and the chat half of `SEEN_RETENTION_MS` go.
- Desk downtime needs nothing new: a reply owed is drafted through the hand-out, which reads open matters, not events.
  `LOOK_BACK` stays for the interrupting kind only.
- The backlog from before Life is the same pass with a floor date he picks, run once.
- Each chunk's verdict (filter said no; observer raised nothing) is logged with its refs, no words, so the next audit
  can say where a message stopped.

### 5. Preferences, by talking to Life

They already have a home: `instructions.jsonl`, written by the main session's `record_instruction` on his words,
with scopes `all`, `person:`, `channel:<source or chat key>`, and read by the observer (`suppress`, `catch`), the
card check (`drafts`, `no-drafts`), the gate prompt (`instructions`) and the push (`interrupt`, `quiet`,
`pushLevelOf`). Nothing new to store.

| He says | Stored as | Read by |
|---|---|---|
| "Draft replies for my Instagram DMs" | `drafts`, `channel:instagram` | the hand-out (new read), card check |
| "Notify me for drafts to X" | `interrupt`, `person:X` or `channel:<chat>` | `pushLevelOf` |
| "Never for Y" | `no-drafts` (no draft) or `suppress` (no matter), `person:Y` | card check, observer |
| "Don't notify me of reply drafts unless it's family" | plain text, scope `all` | the gate prompt, which already ranks by his instructions |
| "Don't draft for strangers" | nothing: the default (section 2) | |

One addition to `main-session.v2.md`: one line naming these as things he may set, so it records them with the right
effect and scope (an Instagram person with no directory entry gets the chat's `channel:` scope).

### 6. What he sees

- No grant: a quiet your move card at the bottom of his inbox. No push.
- With `drafts`: a draft decision. The gate reads a casual reply as low importance, so it does not push; it pushes
  only where his `interrupt` says so, or when the gate reads it high (someone close waiting, a promise). That is his
  ask: a notification for a draft is a preference.
- He answers in the chat himself: the card goes, the matter ends.

### What is extended, what goes

| Part | Extends | Removed or simplified |
|---|---|---|
| Owed reply | observer and filter prompts; a matter's `wait` | "unread status" proves nothing |
| Short nudges | arrival gate | the blanket drop for direct chats |
| Strangers | `isKnownToHim` | none |
| Drafting | hand-out, `drafts` instruction | none; no Life draft step added |
| Recovery | `screenHeldArrivals` | `HELD_DAYS`, per-message stamps for chats, dependence on `LOOK_BACK` |
| Preferences | `instructions.jsonl`, `record_instruction` | none; no new setting |

## His yes needed

1. Bump `memory-matter-observer` to v10 and `memory-matter-filter` to v2 (strict path; their cases re-checked).
2. The exception to his 6 Dec rule: a quiet matter is handed out where his `drafts` instruction grants it.
3. Someone he has written to one-to-one counts as known to him.
4. The backlog: how far back (suggested: 6 months) and on which networks. Spend: about 590 chats raw across the four
   networks, some 20 to 30 filter calls and an observer call per chunk that passes; small. Drafts cost agent turns and
   come only after he grants `drafts`.
5. No migration of stored data; one line added to the main session's brief.

## Proof plan (cheapest first, on a copy)

1. Copy the data folder and the four archives; point `LIFE_OWNER_DATA_DIR` at the copy.
2. Run the new filter and observer on the 15 traced chats only. Pass: matters for P7, P8, P9 (nudge included), P14;
   none for P2, P4, P6, P10, P11, P13, P15. P5 and P12 either way, noted.
3. Then the 178 Instagram chats, no agents, no sends. Report: matters raised, by month; how many pass
   `isKnownToHim`; how many a `drafts` grant on `channel:instagram` would hand out. Expected from the sample (about
   30% real, older ones dismissed as past): 20 to 40 matters, most from the last three months; that many drafts at
   most, three at a time.
4. Stop there if the numbers are wrong; only then WhatsApp and LINE.

Regression cases: `reply-owed-1-question-unanswered`, `reply-owed-2-nudge-too-short`,
`reply-owed-3-closing-line-no-matter`, `reply-owed-4-older-than-three-days`, `reply-owed-5-quiet-not-handed-out-without-drafts`.

## Limits of this audit

- The reader of 20 Nov to 2 Dec (`memory-arrival-confirm.v3`) is gone from the code; why its `ask` on P14 queued no
  wake could not be read, only that the desk store holds none.
- "Bots and businesses" were left out by hand on the 15, not on the full counts; LINE's 67 are mostly accounts.
- Sender matching against his directory (40 of 179) is by id text, approximate.

## His answers (6 Dec 2026)

- Yes: a reply he owes is a matter; observer and filter prompts bumped; short nudges in direct chats shown to the
  reader; someone he has written to one-to-one counts as his. Strangers, businesses, bots and closing lines are skipped.
- **Default changed: draft and notify.** A reply owed is handed out for a draft and its card pushed, by default, with no
  `drafts` grant. His instructions narrow it (`no-drafts`, `quiet`, `suppress`, by person or channel). The gate's own
  checks stay (a weak draft still goes back to its agent once).
- Backfill: one 30-day catch-up on every messaging network, after the proof on a copy and the parent's go.

## Build

Two PRs, both strict path (`prompts/`, a `memory/` writer's input, the desk's gate).

### PR 1: a reply owed is a matter, drafted and pushed

- **Recognised in code, no new field.** `isReplyOwedOf(m)` (`records/matter-version.ts`): its wait `ends` and every
  filter is `{ chat, from_me: true }`, i.e. it ends on his own message in that chat. The glossary gets "reply owed".
- **The model sees the chat.** `MatterBatchItem` gains `chat` (a chat line's `SourceEvent.chat`, as a wait's filter
  takes it); today the prompt asks for a chat key no item carries.
- **Prompts.** `memory-matter-filter.v2`, `memory-matter-observer.v10` (or the next free number after Fix 3A / prompts
  PR 3): the need, what is not owed, how it is stored (`delivery: "private"`, `nextStep` `do` "Reply to …", the wait
  above, one per chat), and "unread status" deleted from "do not prove importance". `main-session.v2`: one line naming
  his reply preferences and their effects.
- **Arrival gate.** `waitOf`: a `too-short` unit in a direct chat whose fresh lines include another person's is due.
- **Not "waiting".** `waitingIdsOf`: a reply owed waits on his own move, never counts as waiting on its fact.
- **His, by chat.** `isOneOfHis` also holds for a reply owed in a one-to-one chat he has written in. The nightly
  exchange counts file gains `hisChats` (1:1 chat keys with a line of his, any sender, resolved or not), read by the
  hand-out and the checks; old file: none, until the night.
- **Handed out by default.** `readHandOutMatters`' `isMoveHidden`: a reply owed whose only gate is `quiet` is not
  hidden, unless `no-drafts` is in force on it (`effectOf(…, "drafts", "no-drafts") === false`). `subjectOfMatter`
  adds its wait's chats to `channels`, so a `channel:<chat key>` line applies to a matter as it already does to cards.
- **Pushed by default.** `gateVerdictOf`: a draft card on a reply owed is not made silent by low importance (weak
  evidence and sensitive subjects still are; his `quiet` still holds; his usual reply hour still holds it).
- Regression cases: `reply-owed-1-question-unanswered`, `reply-owed-2-nudge-too-short`,
  `reply-owed-3-closing-line-no-matter`, `reply-owed-5-handed-out-by-default` (replaces "quiet-not-handed-out").

### PR 2: recovery by state, not days

- **One read per source.** `readChatEnds(source)` (`sources/archived.ts`, one SQL `group by chat`): per chat its last
  line's time and sender side, his last line's time, how many senders. Every chat source reads through
  `readArchived`, so one shape.
- **Per-chat mark.** `watch/chat-screened.json`: `{ from, chats: { "<source>|<chat>": "<newest line screened>" } }`,
  written wherever an item's seen stamp is written (real time and night). State, not memory. `from` is set at the first
  run (today less 3 days, today's coverage); the catch-up lowers it once.
- **The night's pass** (`screenHeldArrivals`) asks each chat source for direct chats ending on another's line newer
  than his last line, the chat's mark and `from`; gathers from the oldest such line's day; screens only those chats'
  lines past their mark; at most `UNANSWERED_PER_NIGHT` chats, newest first. `HELD_DAYS` goes.
- **The catch-up:** `bun life memory screen-unanswered --from <day> [--source …]`: lowers `from`, runs the same pass with
  no cap. Starts no agent, sends nothing (the desk hands out later, three at a time).
- **Where a message stopped:** one `matter.screened` log line per chunk: its refs, the filter's yes/no, upserts and
  resolves counted, no words.
- Regression case: `reply-owed-4-older-than-three-days`.

## Debt plan

Track: strict (prompts/, the desk's gate, matter pipeline input, a state writer)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: rg ran for `isKnownToHim`, `isOneOfHis` (memory/matters/matter-list.ts:334, memory/checks.ts:703),
`handOutGateOf` (matter-list.ts:401, desk/wakes/hand-out.ts:27, host/desk-health.ts:154), `matterGateOf`
(matter-delivery.ts:29, matter-book.ts:67), `isMoveHiddenOf` (your-move.ts:98), `waitingIdsOf` (matter-list.ts:626),
`gateVerdictOf` (desk/wakes/gate.ts:108), `HELD_DAYS` (host/nightly.ts:234), `SEEN_RETENTION_MS`
(matter-arrival.ts:54), arrival gate `waitOf` (arrival-gate.ts:107), `subjectOfMatter` (matter-filter.ts:31),
`MatterBatchItem` (matter-filter.ts:20), exchange counts (memory/exchange-counts.ts).
Shape: one predicate, `isReplyOwedOf`, read by the four gates that change (waiting, his, hand-out, push); every
exception lives in the existing shared gate, never at a caller. Recovery reads state (chat ends, marks), not a window.
State: `hisChats` in the derived exchange counts (rewritten nightly, owner: `writeExchangeCounts`);
`watch/chat-screened.json` (owner: `matter-arrival.ts`'s seen writer). No memory field, no migration.
Deletes: `HELD_DAYS` and its 3-day window; "unread status" in the observer; the prompt's chat key with no source;
filter v1 and observer v9 files (bumped).
Net lines: PR 1 about +150 / −40; PR 2 about +200 / −40.
