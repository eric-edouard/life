# Everyone drafting in one chat sees the same facts [IMPLEMENTING]

Created: 2026-12-24
Updated: 2026-12-24
Branch: t3/ask-live-conversation-fix
PRs:

## Goal

One morning of Ask Life took about 13 cards for 3 sent messages. Traced from the stores, each failure is a missing
fact, not a bad model: three agents worked on one chat and none was shown what the others, or the owner, had just done.

Success: a worker woken on a chat sees who else in Life is on it, the cards already made for it and what the owner said
about them. The main session sees what became of its cards. A chat read never loses its newest messages.

## What was found

1. A reply matter claimed a second worker on a chat where another assignment, opened on the owner's words, already
   waited. That worker saw only cards of its own assignment or matter (`earlierCardsOf`), so it asked the other person
   for facts the owner had given the main session minutes before.
2. `postedSinceOf` tells the main session a card was posted, never that it was sent, discarded, hand-edited or
   withdrawn because the owner wrote himself.
3. `read_chat_history` lists oldest first and an agent's read keeps the first 30,000 characters
   (`withinBudgetOf`), so a long chat loses its newest messages. `before` then pages from the wrong place. The model
   read the same long chat again and again: the conversation grew by about 200,000 tokens in 13 minutes, and Claude
   compacted it in the middle of a later ask, which held that ask for 42 seconds.
4. Drafts greeted in the middle of a live exchange, and the owner removed it by hand repeatedly. Replayed on the same
   model: 6 of 6 with today's context and 8 of 8 with no style at all, so the style is not the cause.

## Changes

1. `assignments/chat-context.ts`: one block, "This chat elsewhere in Life", for an assignment's chats (its reply
   matter's key, its watch's chats, the chats its wait names, the chats its cards went to). It holds the other open
   assignments on that chat (with `matterId`, `title` when on a visible matter, and what the owner asked), or on a
   person either waits on; the 5 newest cards others drafted into it, open or settled, with their text and true state;
   and the owner's words in every entry of the turns that made them, steered ones included. In a fresh packet and on a
   resumed wake.
   - A turn at `reads` gets one line: other work or an open card is on this chat. No words, asks or drafts. The power is the
     turn's own credential, `reads` when unknown.
   - Scope and stranger isolation (coordinated with the worker session-reuse work): sibling assignments and their cards
     must pass `scopeRefusalOf(readScopeOfMatter(matterId), runtime) === undefined`; hidden-source matters and cards
     are excluded; on `full` turns, unauthorized stranger-originated sibling matters and their cards
     (`!isMatterAuthorizedForUnattendedWork`) are excluded.
   - A card is left out whole when it, or any entry behind it, was deleted, or its source is hidden.
2. `cardOutcomeOf` tells open, sending, sent, may have gone and not sent apart; it read all of those as lapsed or answered.
3. `main-session/main-session-prompt.ts`: cards settled or hand-edited since the last ask, as one compact line per card
   (ref, title, outcome, hand-edited flag; `fetch` reads the draft when needed). Cards replaced by a newer one are left out.
4. `memory/lookups/words.ts`: for a budgeted caller the page shrinks to the newest messages that fit, the whole rendered
   text and the data tag counted, and `before` names the real edge. One message over the budget is clipped, with a note.
5. `communication-style-read.ts`: an opening or sign-off in a style belongs to a message that starts an exchange. Replayed:
   1 of 8 greet in the middle of one, 6 of 6 still greet after days of silence. The two tool descriptions agree.

## Decision: tell the worker, do not block it

Refusing the second claim in `routeMatterWakes` was considered and dropped. A wait on a chat may serve other work, so
an unrelated question there would never get its reply. The model sees both and judges: it finishes when the reply is
already covered. No new gate, power, send path or stored field.

## Not changed

Dictation mishearing a short name: biasing the recogniser toward it would corrupt a common English word, and the model
resolved it each time. Apple's own list of expected names (`AnalysisContext`) was tried on 15 synthetic clips on macOS
27.2: every result was identical with and without it. Not shipped; filed instead. Compaction in the middle of an ask stays Claude's
own (the owner's ruling of 17 Dec 2026): change 4 makes it rarer, and compacting between asks is his choice. No prompt rule for one case: context first, a rule only if the replay still fails.

## Proof

- Regression cases: another assignment on the chat, a card by another asker, a discarded card with the owner's words, a
  deleted card or entry (absent), another chat's card (absent), an assignment with no chat (no block), a `reads` turn
  (no private words), a person wait, a steered follow-up's facts, each send state.
- Main session: sent, discarded, hand-edited, withdrawn since he wrote; one settled before the last ask is absent.
- Chat read: over budget keeps the newest message, `before` continues with no gap or repeat; under budget is unchanged; one oversized message;
  through the registered tool, not the function alone.
- Replay on private data, never committed: the second worker's decision, with only what was known at its claim, same model.
  Without the block 5 of 5 drafted a duplicate reply; with it 5 of 5 stood down and said why.

## Accepted

A worker in the middle of a turn does not see a card made after its packet: the draft contest still holds its own card.

## Plan review

Independent review of `9a6d2b897b`: reshape, five blockers (private words on a `reads` turn, card states, steered facts,
person waits, the budget path). All five are folded in above.

## Milestones

- [x] Plan reviewed · D01
- [x] Built with regression cases · D02
- [x] Replayed · D03
- [ ] Reviewed and landed · D04
