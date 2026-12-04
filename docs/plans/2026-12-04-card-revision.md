# Card revision: his words on a draft change that card, in place (4 Dec 2026)

## The incident

A T3 card (asker `t3-life-poc`, paired agent) held a French draft to a supplier. He answered "Tell the agent…": the
draft should be Thai. His words went to the main session as an ask, which wrote a second card (asker `owner`,
`contests` the first) and answered in Ask Life's thread. The French card stayed on screen; the new one landed
elsewhere in his list. He wants his words to reach the agent that drafted, and the card to change where it is.

## Why it happened (the code)

- The phone sends a card's "Tell the agent…" and its quick edits as `ask_main_session` with `matter` (the card's
  matter) (`LifeThread.tell`, `AskFullScreenView`).
- `tellMatter` (`desk/main-session-handed-work.ts`) routes by the matter's **open desk assignment**, never by the
  card's asker. A paired agent's card has no assignment, so his words fall through to an ask of the main session
  (#2148). The card's asker is never told.
- With a desk assignment, the redraft path withdraws the card at once (`withdrawStaleDrafts`) and the agent asks a
  **new** card later: the card vanishes, a new one appears at the top. Same problem, quieter.
- A redraft replaces at once only for the **same asker** (`editReplacesOf`). The main session asked as `owner`, so its
  card became a draft contest (waits, then `replaces`, old one up until his Send or its deadline).

## The design: a card revision

One concept, glossary line "revision": his words on an open card asking its asker to change it. Not a hand edit (his
own text), not an ask (Ask Life), not a contest.

1. **A gesture of its own** (his refinement, 4 Dec 2026). A draft card gets its own button ("Change it", wording by the
   design). Only that button asks for a revision: his words, typed or dictated right there, on the same screen, go to
   `answer_check` with `revise: <his words>` (his token only). The ask field and "Tell the agent…" keep today's
   behaviour (a matter conversation or an ask) and never revise a card: nothing guesses from his words. The writer
   `askRevision` (`memory/card-revision.ts`) appends one `revision-asked` line. Refused on a card not open, a batch,
   or one being sent.
2. **The card shows it at once, where it is.** State `revising`: the card keeps its place, its Send is off, it shows his
   words and "Redoing…". Nothing lands in Ask Life's thread.
3. **Its asker is told, by code, by who asked it.** A desk agent's card: the assignment's agent is woken with his
   words as `redraft` (today's `handOn`, without withdrawing). A paired agent's card: a `decision.revision_asked`
   event on its poll (facts: card id; it reads his words with `read_inbox` as data). The main session is not involved.
4. **The asker revises the same card.** `request_decision` with `revises: <card id>`: refused unless the same asker
   (desk: the same assignment) and the card is `revising` or open. One append writes the new card and the old one's
   `withdrawn` (`revisedBy`), so there is never a moment with two. The new card carries `changed: ["edit:words"]`
   and keeps the old card's place in his list (`inboxOrderOf` orders a revision chain by its first card's `at`).
   The phone swaps the card in place and shows his words above "Changed".
5. **Silence.** No revision within `REVISION_WAIT` (10 minutes): the card is open again, as it was, with "The agent
   didn't change it" (his Send back). Never a stale card left up until a deadline.

`tellMatter`'s redraft (words on the matter) is unchanged: a different gesture. A revision's new card says
`changed: ["edit:words"]`.

## Option B (not picked)

Keep the main session in the loop: his words still go there, and it may revise any card in place (`revises` open to
the main session). Smaller, but the agent that drafted never hears, two agents edit one card, and with no T3 trial a
native agent's card still goes through the main session.

## Phone (iOS UI thread)

Drawn first in `docs/design/2026-12-04-card-revision/` (the button, his words on the card, Redoing…, Changed, Not
changed), from the life-design skill, picked through the design lane; then built in the iOS UI thread from this
plan's wire: `answer_check` `revise`, the card's `revision` (`{words, at}`, `state: "revising"`), and the new card's
`revises`.

## Build

- `memory/card-revision.ts` (new: `askRevision`, the `revises` check), `decision-lines.ts` (the `revision-asked`
  line), `decisions.ts` (state `revising`), `host/events.ts` (`decision.revision_asked`: the paired agent's poll and
  the desk's wake, one list), `host/http/mcp.ts` (`answer_check` `revise`, `request_decision` `revises`), the T3 POC's
  card routing (`tools/t3-life-poc`, one event name).
- Docs: glossary ("revision"; "matter conversation", "hand edit", "decision" lines), `docs/tasks.md`,
  `acts-and-sends.md` (a new `answer_check` writer), `desk.md` (the redraft line).
- Regression case from the incident, made-up names: a paired agent's draft card, his words on it, its asker told,
  its revision replaces it in place, no ask entry, no second card.

## Debt plan

- Deletes the withdraw-then-redraft gap and the `tellMatter` redraft branch; one path for a card's change whoever asked.
- Adds one line kind and one event; no migration (an optional field old lines lack).
- Follow-up kept out: a batch card's revision (several drafts) is refused for now, with its reason.
