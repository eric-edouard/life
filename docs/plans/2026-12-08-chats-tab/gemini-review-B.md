# Gemini plan review: PR B (9 Dec 2026), PLAN BLOCKED (6): apply all

Blocking
1. answer_decision on a typed card throws NO_LONGER_OPEN: in host/answer-result.ts read `known` (and decisionResult at :193, :203) with {withTyped: true}; for an open typed card bypass openDecisionOf and pass a check built from `known` into answerDecision/answerAgentQuestion.
2. host/http/auth.ts ownerTokens drops the `phone` claim: pass `phone: true` into authInfo.extra when payload.phone === true; name auth.ts in §5.1 and step 3.
3. Import cycle agent-questions ↔ communication-styles: put styleForChat and its pure read/append helpers in memory/communication-style-read.ts (no agent-questions import).
4. imessage-cli unguarded: add /\bimessage-cli\b/ to SEND_COMMANDS in desk/runtimes/send-guard.ts, with a send-guard.test.ts case and a SECURITY.md mention.
5. withSupersededOf lets typed cards lapse main-session cards: skip origin === "typed" on both sides.
6. answer_decision's typed-card phone gate: check readAll().get(ref)?.origin === "typed" against caller.isHisPhone at the top of answer_decision.run (before edit/revise/undo/rate); add decision-tools.ts to the withTyped keepers list.

Should
- CONNECTOR_WRITES (core/names.ts) gets act_in_chat (and change_chat_marks from A).
- imports.test.ts:202 pin follows sendDraft if it moves to memory/decisions/answer-agent-question.ts.
- Validate `upload` ids /^file_[0-9a-f]{64}$/ in host/draft-files.ts; strip newlines and clip chat names in typedRequestOf.

D31 new acts (edit via replacesMessage, widened unsend, the iMessage automation live test): passed this review under his overnight ruling; each is named in the morning email for his veto.
