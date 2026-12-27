# What Ask Life is told with each ask [REVIEWING]

Created: 2026-12-27
Updated: 2026-12-27
Branch: t3/da97933b (part 1), t3/ask-screen (part 2)
PRs: none yet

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
   payments, the `POSTED` cap each, `told`) do not move. Interrupted asks stay their own block: they carry handling rules.
3. **Reminders and open questions join the digest** (`main-session-digest.ts`): a line each, whole on a fresh session and
   after a compaction, then only changed lines and the ids gone, exactly as running matters do through one shared function.
   Their fingerprints live in `main-told.json`, so `follow` and `forget` already cover restart, compaction, backup and a
   run that never began. A steer carries neither: its turn holds them.
4. **The "Handed work takes about" line goes.** `forward_owner_ask_to_agent` already returns `usually_takes`.
5. **The situation is amended by evidence, not by wording.** The writer rewords most lines at each rebuild, and 74% of the
   paragraphs went again in amendments. In half the rebuilds it gets no earlier wording, since one shown ref gone voids it.
   Each stored owner situation gains optional `evidence`: for each citable ref, a digest of what the call was shown of it.
   A later ask then sends:
   - withdrawn: ids told whose cited evidence changed or went, unless the same words still stand on the page;
   - new: paragraphs whose words are not standing and that cite evidence in a state the session was never told.
   A reworded line on evidence already told is not sent. A line on evidence no told paragraph cited is. Whole again on a
   fresh session, after a compaction, on a new local day (a wrong line lives a day at most, as in `lastPartsOf`), or when
   nothing told stands. A part with no stored evidence (an older record, the sleep line) uses its own words as evidence,
   which is today's behavior.
   Replayed on the last 41 real rebuilds: 609k characters in amendments today, 224k with this rule.
   Rejected: ids for kept bullets in the writer's prompt. It needs a prompt version, a cheap model's obedience and a
   measure of stale lines, for less.
   Known limit: a line the writer corrects on unchanged evidence waits for the next whole page.
6. **After a compaction the reads may take 3 s**, not 1 s (`WAIT_MS.none`), since the model has lost all of it. An ask with
   an earlier digest still waits 250 ms.
7. **Screen, server side**: refs get names. `On his screen: the Life thread. In view, top to bottom: …` with a card's title
   or the start of an answer beside its ref, through the filters the timeline uses; a ref that may not be shown stays out.
8. **Screen, phones** (no wire change: `visible` already takes any ref): the thread adds `entry:<id>` for the turns in view,
   worked out when the owner asks, never while scrolling. Hands-free "Hey Life" sends the screen in front, with the open
   page's ref and title, only while the app is active; otherwise none, as today. Android gains `visible`.

## Not doing

- Cards and replies told before a compaction are not told again: the runtime's summary and the read tools hold them.
- No change to where Claude compacts (the owner's own number) or to the writer's prompt.

## Callers and stored data

- `messageOf`: `main-session.ts`, `steeredOf`. `mainSessionDigest`: `main-session.ts`. `callOwnerSituation`: the gateway route
  and the digest; `read_current_situation` keeps `built` and `text`.
- `Situation.evidence` is additive (category A). `main-told.json` is disposable: an unreadable one makes the next digest
  whole.
- `SECURITY.md`: the screen's refs already go to the provider the owner chose; the turns in view are Life's own answers in
  the same session. Name it at the privacy line.

## Milestones

- [ ] Server · A01: order, timeline, digest lines, evidence, waits, screen names. Tests: words are last on every ask kind;
  a second ask repeats nothing; a compaction brings all back; a corrected fact withdraws its line; an untold line is sent;
  a new day is whole; hidden and deleted cards stay out of the screen line.
- [ ] Phones · A02: turns in view and the hands-free screen on iPhone and Android. Tests: an active app names its page, a
  background one sends none.
- [ ] Live · A03: the same measure on the running host after landing.
