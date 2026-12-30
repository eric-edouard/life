# A draft's composer sends his own message; editing is its own mode [IMPLEMENTING]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/draft-composer-ux-options
PRs: #6750

## Goal

The owner picked design A, "Edit from the draft" (`docs/design/2026-12-30-draft-composer/visual.html`, 30 Dec 2026), for
chat drafts on iPhone, Mac and Android. Mail drafts stay as they are.

- With a draft waiting, on its chat page and on its own page, the composer says "Message <name>" and sends his own message.
- While he types his own, the draft fades and its row reads "Sending yours removes this draft" at the same height. Sending
  removes it (the server already withdraws every other new-message card into that chat: `isNewMessageDraft`).
- Pencil and sparkle turn the composer into the editor: dashed outline, a bar with ✕, a tick or a sparkle as its key.

**Key rule:** nothing typed or dictated while editing can ever be sent to the person, and a normal message is never taken
as an edit.

Success: the tests below, and the three real apps showing the same states with made-up people.

## What already holds, and two leaks

On iPhone and Mac the chat page already edits in its composer, his own words parked in `ComposerStore` and the edit's in
`ThreadRequests`. Two paths break the key rule today:

1. `ChatComposer.followDraft`: a draft that changed or went while he edited it puts his edit ("make it shorter" too) in
   his own composer as a sendable message.
2. `Dictation.claimLanded`: words recorded for a draft edit that closed as they landed are typed into his own composer.

## Approach

iPhone and Mac (`apps/ios`, one codebase):

- **Draft changed under his edit:** one rule for both fields. The edit goes on over the new words, as Life's field does
  (`OpenDraftEdit.follow`); drop `isInLifesField`.
- **Draft gone (sent, removed, replaced by another card):** Kit closes the edit and keeps his words as `strandedEdit` of
  that chat. The composer says "This draft is gone" with Copy and ✕. They never enter the composer.
- **Dictation:** a recording made for a draft edit lands only in that edit; one made for his own composer never lands in an
  edit. The recording stays recoverable where it was made.
- **Send names its mode:** the composer's Send acts only when the edit open now is the one drawn when he pressed.
- **The draft's own page** shows the chat's own `ChatComposer` in `bottomBar(under:)` when its open card has a chat draft
  (`RequestForOwner.chatPage`), else `AskField` as now. It reads the draft from the card, since the chat's page may be
  stale there; opens the chat's page store first and holds Send until it is read (the translation review depends on the
  chat's language); hosts that review over the page; never hands back held sends when it goes away; opens the chat after
  his own Send, so sending, failure and Try again show where they always do. Only the top layer's composer takes focus.
  Matter pages and the thread keep Life's field.
- **Text already there:** a faded draft shows no pencil, as drawn; a tap on one of its messages opens it, his own words kept.
- **Fade:** `ComposerStore` answers whether what he has there would remove a given draft: words or files of his, no draft
  edit open, not an edit of a sent message, same network as the send, and the draft a new message (no reaction, no edit
  of a sent message). It holds while that send is on its way, so the draft never flashes back with its Send.
- **Look:** network-coloured Send for his own message; tick and sparkle stay cream; dashed outline in the network's colour.

Android (`apps/android`):

- The inline edit and "What should Life change?" bars leave the chat page; `ChatComposer` hosts both, with the same bar,
  dashed outline and key. `DraftEditStore` keeps the hand edit; the ask's ref and words move beside it.
- `CardPage` with an open chat draft (one with files or a quote; plain ones already open their chat) uses `ChatComposer`.
- Same fade, same gone notice, same dictation rule (an edit has its own dictation destination).

Server: no change. No stored data, migration or new contract.

## Amendments from the independent plan review (30 Dec 2026)

1. `ThreadRequests.reconcile` drops an edit whose card closed: it strands his words too, whichever read says it first.
2. `DraftCard.field` and `CardFullScreenView.isEditingThisDraft` read the chat's field on the card page; the matter page
   keeps Life's.
3. A recording lands only where `recordingTarget` equals the field's destination when either is a draft edit (another
   draft or message too). A refused landing is never confirmed, so its audio stays recoverable.
4. Android's `CardPage` opens the chat's `ChatPageModel`, holds Send until it is read, hosts the review, never hands back a
   held send as it goes, and strands an edit whose draft closed.
5. The card page's composer never stops the chat page's typing, held sends or give-back: both share one `ChatSends`.
6. Words of spaces alone never fade the draft; the resolved destination is handed to the fade rule, never guessed.

## The editor as one card (the owner, 30 Dec 2026, after seeing the iPhone)

His words: the label, chips and ✕ read as "random things inside of this composer, whereas we already have a card pattern
above the input", with "quite a big gap" over the words.

What the composer already draws over its words: the reply card (`FieldBar`: replying, answering, editing a sent message),
the notice card (`ComposerErrorCard`: "This draft changed", dictation problems), attachment tiles, given-back rows, the live
voice bar.

**Reused: the reply card.** It already says what the next Send does, with a ✕ to leave, which is what pencil and sparkle
need; the draft kinds were the only ones of `FieldBar` drawn without it. A notice reports a problem, so its card is not the
one. One direction, no choice to offer: a second card style would undo what he asks for.

- iPhone and Mac: every `FieldBar` kind wears that card; the bare variant is deleted. Under any bar the words lose the
  room meant for the field's bare top and line up with the card's own words (replies and sent-message edits too). Its fill is twice as strong, so it reads as
  a card in the dark. At the largest text the hint is "What to change?", which fits.
- Android: the editor uses the reply's `TargetBar`; Shorter and Warmer move from over the box into it.
- The card quotes nothing: the draft it changes is right above. Words, keys and what each may do are unchanged.

## Input classes reaching the composer's Send

| Field shows | Does | Never |
| --- | --- | --- |
| His own words, draft open or not | asks a typed card and sends | an `edit` or `revise` |
| Pencil | `edit` on the draft's card | a typed card |
| Sparkle, or a quick edit chip | `revise` on the draft's card | a typed card |
| "Something else" (Life suggests) | Ask Life | a typed card |
| Reply to, or edit of, a sent message | as today | touches the draft |
| Edit closed between press and landing (draft gone, ✕, dictation) | nothing | either |

## Checks

- Kit: edit follows a changed draft in a chat; a gone draft strands the words and leaves the slot untouched, for pencil,
  sparkle and several messages; own words parked and back; stranded words cleared on pairing; `claimLanded` across both
  modes, both ways; the fade rule for each class above.
- iPhone flows: own message from the draft's page and from the chat with a draft open asks one typed card and no edit;
  pencil and sparkle there ask `edit` and `revise` and no typed card; draft replaced mid-edit sends nothing. MS15, MS16 and
  DR1 updated for the wording.
- Android unit tests: the same rule in both directions, the gone draft, the fade rule.
- Look once at the draft's page and the chat on iPhone, Mac and Android: at rest, typing his own, pencil, sparkle.

A plausible failure these must catch: the draft's page passes with a fresh chat page but edits an old version, or
sends untranslated words, when the chat was never opened.

## Out of scope

Mail drafts, matter pages, the thread's inline drafts, the server, merging and releasing (the owner's approval).

## Milestones

- [x] iPhone and Mac · D01
- [x] Android · D02
- [x] Docs and tests · D03
- [x] Real screens and PR · D04
- [ ] The editor as one card · D05
