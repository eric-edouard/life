# Card revision: his "Change something…" changes that card, in place (4 Dec 2026)

## The incident

A T3 card (asker `t3-life-poc`, a paired agent) held a French draft to a supplier. He answered "Tell the agent…": the
draft should be Thai. His words went to the main session as an ask, which wrote a second card (asker `owner`,
`contests` the first) and answered in Ask Life's thread. The French card stayed on screen; the new one landed
elsewhere in his list. He wants his words to reach the agent that drafted it, and the card to change where it is.

## Why it happened

- The phone sends a card's "Tell the agent…" as `ask_main_session` with `matter`. `tellMatter` routes by the
  matter's open desk assignment, never by the card's asker: a paired agent's card has none, so his words fell through
  to an ask of the main session (#2148).
- A redraft replaces at once only for the same asker (`editReplacesOf`); the main session asked as `owner`, so its
  card became a draft contest (waits, then `replaces`; the old one stays until his Send).

## The design (his picks of 4 Dec 2026)

1. **A gesture of its own.** A draft card gets a "Change something…" button. Only it asks for a revision: his words,
   typed or dictated on the card, go to `answer_check` with `revise` (his token only). The ask field and "Tell the
   agent…" keep today's behaviour and never revise a card: nothing guesses from his words.
2. **The card stays, being redone.** One `revision-asked` line (`askRevision`, `memory/card-revision.ts`). The card
   stays `open`, in its place; the wire says `revision: {at, words, state: "redoing"}` and his Send is refused until
   the new draft comes. Nothing lands in Ask Life's thread.
3. **Its asker is told.** `decision.revision_asked` (his words as data): a paired agent's poll, and the desk's wake for
   its own agents (the same list, `DECISION_EVENTS`; first in line, and on a matter he holds too).
4. **The asker revises the same card.** `request_decision` with `revises` and `changed: ["edit:words"]`: refused
   unless it is the asker's own open card he asked to change (the desk's door checks the assignment). One append writes
   the old card's `withdrawn` (`replacedBy`) and the new card, which keeps the old one's `at` (its place in his list;
   "someone wrote since" still counts from it), is delivered with no push when the old one was, and shows his words
   (`revised`). A card waiting on the old one waits on the new one (`heldNowOf`). The asker hears no withdrawal of its
   own revision.
5. **Silence.** No revision within `REVISION_WAIT` (10 minutes): `revision.state` is `not_changed`, his Send is back.

Refused: a card with no draft or a batch, a card no agent asked (his own app's, Life's: he edits it by hand).

## Plan review (Gemini, folded in)

Kept the card `open` (a derived `revision`, not a new state) so no `state === "open"` reader changes; his Send is
refused while redoing; the revision's checks run synchronously just before its append; a waiting card follows the
revision; `replacedBy` reused; the revision delivered silently. Not taken: a stateless poll for paired agents (every
decision event is cursor-based; a missed one shows "Not changed" after 10 minutes, his Send back).

## Phone (iOS UI thread)

Designed and built in the app by the iOS UI thread (the designs page is retired), from this wire:
- `answer_check` `{ref, revise: "<his words>"}` → `{kind: "revising", ref}`.
- On each decision card (`read_inbox`, `read_thread`): `revision` (`null` or `{at, words, state: "redoing" |
  "not_changed"}`), and `revised` (`null` or `{at, words}`: his words this card answered; show "Changed").
- The old card closes as `withdrawn` with `replacedBy` (the full-screen Ask already follows it).

## Debt plan

Track: strict (`memory/decisions.ts`, the send path's refusal, a new connector write)
Signed: anthropic/claude-opus-5-5 (effort: medium)
Inventory: `rg "contests|editReplacesOf|replacedBy|DECISION_EVENT_OF"`: `memory/decisions.ts`, `draft-contest.ts`,
`decision-fold.ts`, `decision-lines.ts`, `checks.ts`, `host/events.ts`, `desk/steer-running-turns.ts`, `desk/agent-wait.ts`,
`host/http/mcp-answer-check.ts`, `tools/t3-life-poc/poc.ts`.
Shape: one writer (`askRevision`), one line kind, one event in the existing decision events list, the replacement in
`draft-contest.ts` beside the redraft's (`contestOfAskIn`, moved out of `decisions.ts`).
State: `revision-asked` lines in `decisions.jsonl` (lock-free single-line append, like every decisions line); no
migration (an optional field old lines lack).
Deletes: the contest logic leaves `decisions.ts` for `draft-contest.ts`; a redraft no longer sends its own asker a
spurious `decision.withdrawn`. The ask-routing fallback for card words (#2148) stays: it is the other gesture.
Net lines: +686 / −261 (tests, fixtures and docs included; about −200 is #2207's retired design page).
