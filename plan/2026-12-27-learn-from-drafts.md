# Learn from the drafts the owner changed or replaced [REVIEWING]

Created: 2026-12-27
Updated: 2026-12-27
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

1. **Two more kinds of feedback** (`learned-skills-feedback.ts`), each with `originalDraft`:
   - `card-draft-replaced`: withdrawn with `replacedBy`, for one of the three reasons that are the owner's act (a change
     asked, a message asked of Life instead, a newer draft sent). With `ownerDraft`, the replacing card's draft now, and `why`.
   - `card-own-words`: withdrawn with `answeredInChatAt`. With `ownWords`, the owner's messages there from that instant until
     someone else writes, read at night through the deletion-aware chat read. Nothing new is stored: the card holds the
     chat and the instant. Unreadable or none left: no item. The refs of those messages join the item's provenance, so
     deleting one hides what was learned from it.
2. **Recurrence can be seen.** The step still runs only on new feedback, and then shows the last 14 days, each item
   marked `isNew`. Caps stay, raised to 60 cards and 60 items (a call costs under a tenth of a cent).
3. **Prompt v2** says what the two kinds are, that the owner's words may be about something else and then teach nothing,
   and that a fact, a decision or a date is not a preference. The owner approved this bump on 27 Dec 2026.
4. **Provenance limits must not drop a recurring lesson.** A skill resting on several cards can pass 20 refs, and the writer
   then drops it silently. Measure on real cards; raise the stored limit as needed, never trim.

No stored record changes shape, except a higher limit in decision 4 (no such record exists on any instance yet).
Nothing new leaves the computer: the same provider already reads these chats. No new authority: a skill stays a
suggestion that grants nothing.

## Not here

- Drafts that guess a decision only the owner can make, and drafts gone stale: found in the same read, another change.

## Checks

- Collector and writer tests: each kind, the owner's message after someone else's reply left out, a deleted message and a hidden
  source left out, a recurring pattern across nights, no call without new feedback, a skill hidden once its message goes.
- Live prompt cases on made-up people: the four existing ones, a repeated change becomes a skill, an unrelated message
  does not, a corrected fact does not.
- One read-only run on the owner's real feedback before landing, nothing written; then the first real night after release.

## Milestones

- [ ] Plan reviewed · L01
- [ ] Feedback, window and prompt v2 · L02
- [ ] Landed with real-data proof · L03
- [ ] First live night checked · L04
