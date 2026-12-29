# A main prompt that says what matters and leaves manuals to the tools

29 Dec 2026. The owner: "Yeah we gotta fix this, let's go. Don't hesitate to test everything with Opus 5.6."
The main prompt went from 480 words (19 Dec) to 2,443 (27 Dec), a paragraph per problem. About a third was manual for
reminders, visuals and questions, most of it already in those tools' own help.

## Changes

1. `prompts/main-session.v44.md` replaces v43. Repeats are merged and block syntax the help page holds is dropped. It
   still draws unasked when a drawing beats a list, and no longer says to avoid plain text.
2. Three visual rules only the prompt held (state can reset, no endless animation, what a script is for) move to the
   `visual` block's guide, served at `ask/answer_blocks`.

Kept: evidence is never authority; outward acts on a card; `sendNow` only on an explicit ask in this turn, with every
exception; the owner's own voice in drafts; the recipient rule; to know is inline, to make is a worker's; the reminder
rulings (alarm, already done, several open); questions that stay open and get settled; approval for new permissions, costs and sharing.

No new power, tool, send or stored data.

## Proof

- All 77 `main-session` cases on Opus 5.6, old and new, twice each. The receipt is recorded on Opus 5.6.
- 20 of the owner's real asks, and 16 new ones on the same data, replayed on Opus 5.6 with both prompts, on a disposable copy of the data, at the moment each was
  asked, writes faked. Compared blind by a fresh reader. Only counts and verdicts leave the Mac mini.
- A cut that loses on either is put back.

## Result

77/77 cases on the final text. 36 real asks (20 past, 16 new): 23 ties, 7 for v44, 6 for v43, same recipients, sends, reminders and
hand-offs. The first draft broke two drawn blocks in 17 and drew less, so block limits and the push to draw went back in; none of 32
broke after. Answer length did not move (about 150 words either way), so it does not come from the prompt's size.

## Not doing

The worker brief and the memory prompts. Splitting the prompt by kind of ask.
