# Face ID check for agents [IMPLEMENTING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/generic-face-id-tool
PRs: none yet

## Goal

His words: a generic Face ID tool for agents, so that "by the way, whenever I ask something personal, request my Face
ID first" just works. Off by default; agents know it exists and use it only when he asked.

Observable success: he says that sentence once; from then on, in the same Ask Life turn, a personal question makes the
agent call the tool, his phone shows a card, his tap on "It's me" runs Face ID (passcode fallback), and only after it
passes does the agent answer, on the same thread entry. Nobody but his phone's app, after Face ID, can produce the
verified pick: not an agent, the Mac, another of his paired apps, a notification, his words, Later or silence.

## Decisions

- **His "whenever X" stays a words-only standing instruction** (`apply_owner_instruction`; `instructions.ts`: an
  instruction with no effect is words a model follows; it reaches the main session through `readInForce`,
  `session-agent.ts`). "Personal" is the model's call (unhobble): no new instruction effect.
- **Rev 2 recheck folded in:**
  - `verifiesOwner` lives on the shared `Option` schema but `submit_request_for_owner` refuses it on both doors (like
    `typed`); a `revises` or hand edit can neither add nor strip it; it counts in the one-mark rule.
  - A worker's card still goes through `submitAgentRequest`; the extra wake after `verified` is accepted (the worker
    reads an answer it already has). No special asker.
  - The tool joins `CONNECTOR_WRITES`, the send-guard twin and `shared-write-digests.json`.
  - A later `ref` call reads the card as it stands: an undone verified answer is no longer `verified`. A stopped turn
    leaves the card to its short deadline (10 min).
  - No paired iPhone: the tool returns `unavailable` at once, so the agent can say so.
  - The wait is a read loop by card id (`readSubmittedRequestsByIds`), as `answer-result.ts` does; the tool runs in
    the agent service, the answer is written by the host.
  - Help line: ending or changing this standing instruction is itself personal; the model judges.
- **One new tool, `request_owner_face_id({why})`**, on the connector and the agent tool server, for the main session and
  registered agents alike. Plan review (rev 1) found the main session never hears its own card's answer
  (`owner-request-tools.ts:55`, `answer-result.ts:132`), so a bare card can't close the loop. The tool:
  1. asks one fixed card through the existing `submitOwnerRequest` (title "Confirm it's you", context = `why` plus
     which door the ask came from, options `It's me` with the `verifiesOwner` mark and a plain no, `push: "now"`,
     short deadline);
  2. waits in-turn, bounded (about 50 s per call so no client tool timeout cuts it), then returns one of
     `verified`, `declined`, `answered_without_face_id` (words), `withdrawn`/`expired`, or `pending` with the
     card's `ref`; a call with `ref` keeps waiting on the same card. Waits release everything; no lock is held.
  - Only `verified` is proof. Its help says so, and that it is used only when he asked, never by default.
- **`verifiesOwner` is internal to that tool's card**: not offered in `submit_request_for_owner`'s schema, so no other
  card shape or words-only path can pose as it.
- **Guard in `pickProblemOf`** (`answer-submitted-request.ts`), shaped like `isSignedIn`, default false: a pick of a
  `verifiesOwner` option is refused unless the answer comes from his phone's app (`isHisPhone`, passed down) with
  `ownerVerified: true`. Every direct `answerSubmittedRequest` caller is refused by default.
- **Trust model:** his paired phone's own claim that the device-owner check passed, the app's self-report under the
  phone token (Life's top authority already). Unlike Saved logins, the Keychain does not enforce it; `SECURITY.md`
  says so. "Life asks no Face ID before a send" stays true: the option is never `outgoing`.
- **iOS:** such an option is never a notification one-tap (`isOneTap`); its tap in the app runs
  `LAContext.evaluatePolicy(.deviceOwnerAuthentication, "Confirm it's you")`, then answers with `ownerVerified: true`.
  Cancelled or failed: nothing is sent. No new visible element: the option draws as today, plus the system sheet.
  Check `NSFaceIDUsageDescription` exists.
- **Android:** no biometric code; its tap gets the server's refusal ("Confirm on your iPhone"). He is on iPhone.
- **He can discover it** through one line in `docs/use/`. No setting.

## Checks

- Server, each input class at the guard: phone + `ownerVerified` → verified; phone without it, his other token, an agent
  token, `bun life` session → refused; words-only answer → `answered_without_face_id`; plain no → `declined`;
  withdraw/expiry → their state; the tool's wait returns `pending` at its bound and resumes on `ref`.
- iOS unit: `isOneTap` false; the answer encodes `ownerVerified`.
- End to end on one simulator: Ask Life → tool → card → Face ID match → the same entry answers; non-match sends nothing.
- Docs: glossary, `acts-and-sends.md` (the tool's write is a card), `SECURITY.md`, `product.md`, `docs/use/`.

## Milestones

- [x] Plan review · M1
- [x] Server tool + mark + guard + tests · M2
- [x] iOS door · M3
- [x] Docs + help · M4
- [ ] Review, proof, land · M5

## Amendment 1: inline Face ID in Ask Life [IMPLEMENTING]

His comment after #4269 landed (21 Dec 2026): the card is right for async, but a direct ask should verify seamlessly on the main screen, with beautiful states and transitions. His pick: **auto-prompt**.

- When the main session calls `request_owner_face_id` during his Ask Life turn sent from his phone's app, its live answer
  streams a `face_id` line carrying the card's `ref` (a new `MainSessionLine` kind; the tool tells the turn's stream, no
  model in the loop). Never inferred on the phone from pending cards.
- The phone, with that entry live on screen, runs Face ID at once (no tap) through the existing answer path
  (`answerTapped`, `ownerVerified: true`). The server guard is unchanged.
- Row states (his pick): "Confirming it's you" with the `faceid` glyph and a soft pulse; on pass the glyph morphs to a
  checkmark, "Verified", fading after about 0.8 s as the answer streams; on cancel or failure "Not confirmed" with one
  Try again glass button. Native symbol transitions and Life's motion tokens (`apple-motion-feel`); no other new element.
- No card in the thread and no push while it is handled inline. If it is still unverified after a short grace (about
  20 s, he left the app), the card's push goes out as today. Spoken, Siri and worker asks keep the card and push.
- Checks: server test that a phone Ask Life turn's call streams the `face_id` line with the right `ref` and holds the push
  inside the grace; a voice ask still pushes at once. Kit tests for the line's decoding and the row's state machine. One
  simulator run of the flow (enrolled match, non-match, cancel then Try again), light and dark, iPhone 18 and Duo.
- Built: the card is asked held (`face id inline`, `faceIdHeldUntil`) and the tool's wait delivers it once the grace
  passes; the answer path reads a Face ID check from the card itself, held too, so the `face_id` line carries its
  `cardVersion`. The phone's glyph follows `LAContext.biometryType` (his addition: Face ID or Touch ID).
