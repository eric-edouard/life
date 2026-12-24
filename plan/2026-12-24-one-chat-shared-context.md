# Everyone drafting in one chat sees the same facts [DRAFTING]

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
4. The communication style's header says to follow it when drafting. With a style that notes a usual greeting, every
   message of a live exchange opened with that greeting, and the owner removed it by hand repeatedly.

## Changes

1. `assignments/packet-records.ts`: one block, "This chat elsewhere in Life", for an assignment's chats (its reply
   matter's key, and the chats its wait names). It holds the other open assignments on that chat (what the owner asked,
   when), and the 5 newest cards drafted into it by anyone, open or settled: draft text, `cardOutcomeOf`, and the
   owner's words to Life in the entry that made each. In a fresh packet and on a resumed wake. Data-tagged; deletions
   through `visibleCardsOf` and `isGoneOf`.
2. `main-session/main-session-prompt.ts`: cards settled or hand-edited since the last ask, with `cardOutcomeOf` and the
   draft as it stands. Cards replaced by a newer one are left out.
3. `memory/lookups/words.ts`: when an agent's budget applies, the page shrinks to the newest whole messages that fit,
   and `before` names the real edge. The header counts what is shown.
4. `communication-style-read.ts`: the header says the style is how the owner writes overall, and that the chat's latest
   messages decide the opening, length and tone. No digest or memory prompt version changes.

## Decision: tell the worker, do not block it

Refusing the second claim in `routeMatterWakes` was considered and dropped. A wait on a chat may serve other work, so
an unrelated question there would never get its reply. The model sees both and judges: it finishes when the reply is
already covered. No new gate, power, send path or stored field.

## Not changed

Dictation mishearing a short name: biasing the recogniser toward it would corrupt a common English word, and the model
resolved it each time. It is a separate measurement on recordings. Compaction in the middle of an ask stays Claude's
own (the owner's ruling of 17 Dec 2026): change 3 makes it rarer, and compacting between asks is his choice. No prompt rule for one case: context first, a rule only if the replay still fails.

## Proof

- Regression cases: another assignment on the chat, a card by another asker, a discarded card with the owner's words, a
  deleted card or entry (absent), another chat's card (absent), an assignment with no chat (no block).
- Main session: sent, discarded, hand-edited, withdrawn since he wrote; one settled before the last ask is absent.
- Chat read: over budget keeps the newest message, `before` continues with no gap or repeat; under budget is unchanged.
- Replay on private data, never committed: the drafting call with the old and the new context on the same model.

## Milestones

- [ ] Plan reviewed · D01
- [ ] Built with regression cases · D02
- [ ] Replayed · D03
- [ ] Reviewed and landed · D04
