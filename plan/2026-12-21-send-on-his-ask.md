# Send on his ask (21 Dec 2026)

The owner's ruling of 21 Dec 2026 ("Yeah, let's make use judgment the default and ship it"), after a review of the
send invariant: when he explicitly asks Life to send a message, the main session may send it without a second
approval when it judges he would expect it to just go. Life still never decides on its own to speak for him.

## The rule

- Only the main session (Ask Life, Hey Life, Siri: `capabilitiesOfRole.main`, `word: "his"`), on an active owner turn
  (`refusalOf`), quoting his words of that turn in `said` (`hisWordsIn`), may ask its own card with `sendNow: true`.
  Workers, readers, paired apps and the connector never can (field omitted at the connector, refused elsewhere).
- Code then answers that card's one `outgoing` option at once through the existing connector answer door
  (`answerWithResult` → `answerRequestForOwner` → `answerSubmittedRequest` → `sendOnAnswer`), with a new
  `via: "ask"` and his words on the `answered` line (`said`). Every existing send check stays: one resolved chat,
  stamped draft, digests, room features, "someone wrote since", one send per chat, never retried, Undo.
- His explicit per-subject setting is code, not judgment: a new instruction pair `send-on-ask` (grant, "Send when I
  ask") / `ask-before-send` (refusal, "Always ask before sending"), held on `all`, `person:`, `channel:` or `matter:`
  through the one precedence (`effectOf`, narrower and later wins). Where `ask-before-send` decides, `sendNow` is not
  honoured: the card stays open for his Send and the tool says why. No line = use judgment (the default he chose).
- Judgment is the model's (prompt + tool help): send at once when he gave the words or the content is routine for
  that relationship; otherwise ask the card as today (or ask in conversation) when it commits him, discloses
  something sensitive, the recipient or wording is uncertain (spoken words are a transcription), or the relationship
  is formal. A matter's worker and every proactive draft stay behind his Send.

## Changes (one PR)

1. `memory/ledger/instructions.ts`: `send-on-ask`, `ask-before-send` in `EFFECTS`, labels; `instructions-view.ts`
   `PAIRS`; `instruction-tools.ts` help.
2. `submitted-request-events.ts`: `Answered.via` adds `"ask"`; optional `said` (no migration: old lines lack it truly).
   `answer-submitted-request.ts` `actProblemOf`: a send also `via: "ask"`. `answerRequestForOwner` via type.
3. `answer-result.ts`: `AnswerCall` carries optional `via`/`said`, passed through (default `connector`).
4. `owner-request-tools.ts` submit tool: `sendNow` (main only; connector `omit`); after the card is asked, a host helper
   `sendOnHisAsk(id, said)` (`host/owner-requests/send-on-his-ask.ts`): reads the stored card (owner's, open, a
   draft, sendable, one outgoing option), checks `requestInstructionsOf` → `effectOf(…, "send-on-ask",
   "ask-before-send") !== false`, then `answerWithResult(id, {options:[outgoing], cardVersion}, {via:"ask", said})`.
   A card asked with `sendNow` is asked `push: "none"` (he is in the conversation).
5. `scripts/gates/imports.test.ts`: the entry's one caller is unchanged (`answer-owner-request.ts`); add a pin that
   `via: "ask"` is set only by `send-on-his-ask.ts`.
6. Prompt `main-session.v19.md` (Authority paragraph), `ask_life` tool description, `docs/prompts.md` regenerated.
7. Docs: AGENTS.md Sends invariant, `.claude/rules/acts-and-sends.md`, `.claude/rules/agent-service.md` (dated ruling),
   `SECURITY.md` Agents, `docs/tasks.md` "The only sends", `docs/glossary.md` ("send on his ask", the two effects).

## Tests (allowed and refused input classes)

- main + his quote + no line → sent once via `ask`, `answered.said` kept, `deliver` called once.
- main + `ask-before-send` on the person (or `all`) → card open, nothing sent, reason returned.
- `ask-before-send` on `all` + later `send-on-ask` on the person → sent.
- worker / reader `sendNow` → refused; connector schema has no `sendNow`.
- someone wrote in the chat after asking → `not sent:`, card reopens (existing path, one case through `via: "ask"`).
- `actProblemOf`: `via: "session"` still refused a send.

## Out of scope (filed)

- Giving the main session personal and work closeness separately (`person-now.ts` collapses them).
- A cancel window before the send.

## After plan review (Fable, PASS WITH CHANGES)

- `said` must quote his words of this very turn (`hisWordsOfThisTurn`): no fallback, no earlier ask.
- The recipient is resolved from the stored chat (`draftPersonOf`) for person-scoped instructions; unresolved or guessed
  (also the inbox's `confirm`) holds the card. A mail with `cc` holds it. A contested chat (`waits`) holds it.
- The card is delivered silently in its ask's append (`silent`), never pushed mid-send.
- No `said` on the `answered` line (no second copy of his words); `via` is an explicit argument; the door is handed out
  by `agentToolCallerOf` for the main role only (`sendOnHisAsk`), absent elsewhere.
- `SECURITY.md` states the residual risk.
