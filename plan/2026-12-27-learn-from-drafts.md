# Learn from the drafts the owner changed or replaced [DONE]

Created: 2026-12-27
Updated: 2026-12-29
Branch: t3/learn-from-drafts

## Goal

What the owner does with a draft teaches Life how to draft for that person. Success: a preference shown by several
drafts over two weeks becomes one learned skill, an unrelated message of his never does, and a drafting agent sees it.

## What happens now (measured on the owner's running instance, 14 days, counts only)

- 21 drafts were replaced on the owner's ask for a change and 22 withdrawn since the owner wrote in the chat. None of
  them is feedback: `cardItemsOf` takes a hand edit (2 in 30 days), a "Change something…" revision, a rating, an answer
  or a withdrawal by the owner's own act alone.
- The nightly step ran three nights, saw 1 to 5 items each time and learned nothing. Its prompt asks for recurring
  signals, but its window is what came since its last run, so nothing can recur in it.
- Reading the 22 pairs: many of the owner's messages do not answer the draft at all (any message there withdraws it).

## Decisions

Reshaped after the plan review of a2b76fdf33, whose findings are folded in below.

1. **Two more kinds of feedback** (`learned-skills-feedback.ts`):
   - `card-draft-sent-after-change`: only once the owner sent the final card. Its `earlierDrafts` (each `revises` followed back)
     and the `sentDraft`. A version an agent replaced on its own and the owner never sent is no word of theirs.
   - `card-own-words`: withdrawn with `answeredInChatAt`. The one message of theirs at that exact instant in that chat, read again
     through the deletion-aware reader; none for mail, a draft with no text, or an unclear instant. Its ref joins the item's
     provenance, so deleting it hides what was learned from it. Nothing new is stored.
2. **Recurrence can be seen.** The step still runs only on new feedback. Beside a new draft item it shows the draft items of the
   14 days before (`recentDrafts`), and every skill must cite something new: old evidence alone never writes one or brings one
   back. The one exception to "a night reads only what is new", written in `.claude/rules/memory.md`.
3. **Prompt v2** says what the kinds are, that own words may be about something else and then teach nothing, and that a
   changed fact is no preference. The owner approved this bump on 27 Dec 2026.
4. **A lesson keeps all its evidence**: the stored limit goes from 20 to 200 refs. One real item alone holds up to 45, so the old
   limit silently dropped nearly every lesson. Past the new one it is counted on the run.
5. **The cursor is the time alone.** The request sequence and epoch it also kept added nothing: the same time-bounded read
   serves new and recent. The old state file no longer parses, so the first night starts fresh, seven days back, once.
6. **The main session is told its learned suggestions once**, then only what changed, like its reminders and questions.

7. **A reply only the owner can answer is asked, not guessed.** The background agents' brief (v27) puts it on a card with the
   two or three likeliest answers and no draft, then drafts from the pick or the owner's own words. A reply that is true whatever
   the open detail is stays a draft, and what can be looked up is looked up. Cards and answers already work this way, so
   only the brief changes. The owner approved it on 27 Dec 2026.

No stored record changes shape beyond the higher limit (no such record exists on any instance yet). Nothing new leaves the
computer: the same provider already reads these chats. A skill stays a suggestion that grants nothing.

## Not here

- Drafts gone stale: found in the same read, another change.

## Checks

- Collector and writer tests, one per rule above.
- Live prompt cases on made-up people, on the production model: 7 of 7 (the four existing ones, a change that recurs becomes a
  skill, an unrelated message does not, corrected facts do not).
- The brief's cases, four new: asks what only the owner knows with labels that fit, stops when the owner answered meanwhile, drafts what it can read, drafts despite a small doubt.
- One run on a throwaway copy of the owner's real feedback, deleted after: two lessons, both about two recurring chats
  and matching what the pairs show, where the old step had learned none in three nights. Under a cent.
- The first real night after release.

## Milestones

- [x] Plan reviewed · L01
- [x] Feedback, window and prompt v2 · L02
- [x] Landed with real-data proof · L03 (#6170)
- [x] A reply only the owner can answer is asked, not guessed · L05
- [x] First live night checked · L04. 29 Dec 2026: 7 new items beside 30 recent drafts, one lesson about one chat, matching
  the two hand edits it cites; no error, nothing dropped. A question only the owner can answer comes with 2 or 3 short
  answers; none in place of a drafted reply seen yet.
