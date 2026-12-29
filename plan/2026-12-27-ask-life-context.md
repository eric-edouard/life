# What Ask Life is told with each ask [DONE]

Created: 2026-12-27
Updated: 2026-12-29
Branch: t3/da97933b (server), t3/ask-situation (situation), t3/ask-screen (screen)
PRs: #6163 (server), #6164 (situation), #6166 (screen), #6173 (page names), #6174 (an answered card on iPhone), #6316 and #6476 (lines kept)

## Goal

The owner's words come last in every ask, what happened since the last one is one dated timeline, nothing already told
is told again, and "this" on the phone's screen has a name. A compaction still brings everything back.

Measured on 270 real asks (23 to 26 Dec 2026, sizes only): the owner's words were 3% of the text and never last. The
owner's situation was 59%. 74 of 105 open-question blocks and 27 of 28 reminder blocks repeated the one before word for
word. 78% of screens said only `{"tab":"thread"}`. After 15 compactions the situation came back 15 times at the next ask
and the running matters 11 times.

## Decisions

1. **Order** (`messageOf`, steers too): interrupted asks, the timeline, files, matter, screen, the setup or draft line,
   `Now <local time>.`, the owner's words. Health goes with the background, before the timeline. Every block keeps its
   data tag. `hisWordsIn` reads the turn state, never the prompt, so order moves no authority.
2. **One timeline**, "Since his last ask", oldest first, one JSON object a line with `at`: cards and replies posted, what
   Life said first, cards settled, reactions, phone changes. The rules of what is in it (deletions, hidden sources, unsafe
   payments, the `POSTED` cap each, `told`) do not move. Interrupted asks stay their own block, each with its time: they carry handling rules.
3. **Reminders and open questions join the digest** (`main-session-digest.ts`): a line each, whole on a fresh session and
   after a compaction, then only changed lines and the ids gone, exactly as running matters do through one shared function.
   Their fingerprints live in `main-told.json`, so `follow` and `forget` already cover restart, compaction, backup and a
   run that never began. A steer still reads both
   lists whole: a reminder dismissed, a question answered or a compaction while the turn runs would otherwise be missed.
4. **The "Handed work takes about" line goes.** `forward_owner_ask_to_agent` already returns `usually_takes`.
5. **The writer keeps a line by its number instead of retyping it.** The amendment stays exact: unchanged paragraphs by id,
   every omitted id withdrawn. What changes is how many paragraphs stay word for word.
   - Why they do not today, over the last 41 real rebuilds: 19 got no earlier wording, 14 of them because one fact shown
     before was read again and gone, which voids the whole page (`lastPartsOf`). With wording, most lines were still
     retyped with small changes.
   - `wording` becomes numbered lines. A part is written afresh, or is `{"keep": 12}`; code puts that earlier part back
     whole, its own cites included, then runs the same checks on it as on any part (`isHeldBy`). The writer never gives a
     kept line new cites, so a wrong number brings back a line that was true today on evidence still shown, never words on
     evidence that is not theirs.
   - Which wording is offered is decided line by line (`lastPartsOf`, changed 28 Dec 2026): same local day, same prompt
     variant, same retention words, no newer correction, and everything the line cites or links reads as it did then
     (`wordsReadByRefOf`: the page with its loose facts, an episode with its facts). First landed as all or nothing,
     because a cite still being there does not prove its evidence is. Live, one reworded episode among about 297 voided
     every line: 8 of the first 9 rebuilds started from nothing. Comparing words, not refs, meets that objection: over 51
     real rebuilds, 86% of lines read on unchanged evidence.
     Changed again 29 Dec 2026: live, every rebuild now gets earlier lines (6 of 6, from 1 in 9), but a third of them cite
     his page, read as one block, so one fact added to it took them all. The page is compared line by line, and one that
     only gained lines still reads the same: the writer already judges what a new episode changes. Over 27 real
     rebuilds, the 7 that only gained facts go from about 65% of lines offered to 95%.
   - The model still decides the contents from the evidence first, so a wrong line is corrected by writing it afresh.
   - Added in review: a correction during the call refuses the write (`refuseIfCorrectedSince`).
   - Prompt version: `memory-owner-situation.v2`. The owner approved "the writer keeps unchanged bullets by id" on
     27 Dec 2026.
   - Measured before landing on kept real inputs, sizes only: share of paragraphs unchanged, against today's 26%, and
     lines kept that the evidence contradicts (none allowed).
   Rejected in review: amending by evidence digests, without the writer. It saved 63% in replay, but a line corrected on
   unchanged evidence would stay wrong in the session.
6. **A list never told waits like a first one.** After a partial first digest the missing list gets 1 s again, not 250 ms:
   the wait goes by what each read has told, not by whether any was. The 1 s itself stays until cold reads are measured.
7. **Screen, server side**: refs get names. `On his screen: the Life thread. In view, top to bottom: …` with a card's title
   or the start of an answer beside its ref, through the filters the timeline uses; a ref that may not be shown stays out.
   A matter, person or chat page gets its name there too, found missing by the intent check after landing: the phones send
   refs alone. A matter's comes from the running matters the digest read, a person's or chat's from `readOpenName`. A steer
   gets the ref alone: waiting for a name there could reorder the owner's words or hand them to the next turn. The messages in view inside a chat page are not sent; its ref opens them.
8. **Screen, phones** (no wire change: `visible` already takes any ref). Each phone sends what is in front and nothing under it:
   - The thread in front: `entry:<id>` and card refs in view, worked out when the owner asks, never while scrolling.
   - A page, sheet or the Messaging tab in front: that page's ref when it has one, and no thread rows. Never its title: Life reads a title as
     what the words are about, and a spoken ask may be about something else.
   - Hands-free "Hey Life": captured when the wake is heard and kept with that ask, so moving on during verification or an
     retry changes nothing. When only the wake survives a relaunch, no screen, never the page in front by then. App not
     active, locked, or a page with no ref: no screen, as today.
   Android gains `visible`.

## Accepted by the owner (27 Dec 2026)

Where the result differs from the approved text, left as it is:

- Work estimates come with the handoff's result (`usually_takes`), not in the standing instructions.
- Inside a chat page Life knows which chat, not which messages are in view.
- Words added while an answer runs carry the page's ref without its name, and reminders, questions and suggestions whole.
- After a compaction, running matters that take over 1 s to read wait for the next ask.
- A closed matter comes as a ref without a name.

## Not doing

- Cards and replies told before a compaction are not told again: the runtime's summary and the read tools hold them.
- No change to where Claude compacts (the owner's own number).

## Callers and stored data

- `messageOf`: `main-session.ts`, `steeredOf`. `mainSessionDigest`: `main-session.ts`. `callOwnerSituation`: the gateway route
  and the digest; `read_current_situation` keeps `built` and `text`.
- No stored record changes shape: a kept part is stored as its words. `main-told.json` is disposable: an unreadable one makes the next digest
  whole.
- `SECURITY.md`: the screen's refs already go to the provider the owner chose; the turns in view are Life's own answers in
  the same session. Name it at the privacy line.

## Milestones

- [x] Server · A01: order, timeline, digest lines, waits. Tests: words are last on every ask kind; a second ask repeats
  nothing; a compaction brings all back; a steer shows a reminder dismissed during its turn.
- [x] Situation · A02: numbered wording, `keep`. Tests: a kept line is stored word for word with its own cites; an unknown
  number, or one whose cites or figures no longer hold, is dropped; new retention words offer nothing.
- [x] Screen · A03: named refs on the server; both phones. Tests: hidden and deleted cards stay out; a page over the
  thread sends no rows; navigation during verification and a retry keep the captured screen; a relaunch and the background send none.
- [x] Live · A04: the same measure on the running host after landing. 28 and 29 Dec 2026, on 1.5.0 then 1.6.0: his words
  end every ask read, questions and reminders come only when changed, a compaction brings all back, and a card answered
  under a minute before is named from the iPhone. On 1.6.0, 6 of 6 same-day rebuilds were offered earlier lines (1 of 9
  before); #6476 covers the page's added facts and is measured by replay, not live yet.
