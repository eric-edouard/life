# Send goes when what the owner approved is unchanged [DONE]

Created: 2027-01-02
Updated: 2027-01-02
Branch: `t3/ignore-card-context-drift`

## Goal

Send on a draft never fails because something around the draft moved, and never offers a retry that cannot succeed.
Reported: Send answered "This draft changed. Look at it again." with "Try again", twice, on a draft nobody had changed.

## What is true today

Reproduced on a copy of the live data, and it was not a stale phone: the chat page had been read six seconds before.

- `cardVersion` is worked out from two different things. The answer check (`requestsForOwnerOf`) hashes the card **as
  shown**, whose `draft.to` went through `shownRecipientOf`. The chat page, the check in the turn that writes, the hand
  edit and the asked change hash the **stored** card (`agentQuestionVersionOf`).
- When the stored `to` is an account id or carries a bridge tag, the two never agree. From the chat page the first check
  refuses; from the card page the second does. So no screen can answer that card, and reading it again never helps.
- The same happens once a draft's `sendAt` has passed or its scheduled send failed: the shown card drops the time, the
  stored one keeps it.
- `cardVersion` also covers what Send does not touch: what the other options would close (`closures`), Life's return time
  (`askAgainAt`, which passes by the clock alone), `subject`, `doneSeen`, the other options. Each refuses a Send of an
  unchanged draft.
- The chat page is read again after a refused Send already. On a new version the failure is dropped without a word. On
  the same version the bar shows "Try again" whatever the failure's own `retry: no` says.

## Decisions

1. **One source for the version**: `requestsForOwnerOf` asks `agentQuestionVersionOf` for a stored card's version, as
   every other reader does, never the check or the card as shown. That one hashes `sendAt` only while Send still obeys it
   (`sendAtAheadOf`), and the list's cache turns over when it passes.
2. **A draft card's version has two halves**, still 16 hex, so no wire, stored or client shape changes:
   the first 8 cover what acting on the draft approves (`ref`, the draft's send-relevant payload, `sendAt`, `blockedBy`,
   the review files, the outgoing and discard options with every mark they carry), the last 8 everything hashed today. A card with no draft keeps
   one 16-hex digest. 32 bits is enough: it detects a change between two versions of one card id, which only the owner's
   own edit or Life can make, never an asker.
3. **One rule** (`isStaleVersion`): an answer that is exactly one outgoing or discard option which closes nothing, a hand
   edit (`editDraftWithVersion` and `editDraftByHand`) and an asked change compare the first half. Everything else (No reply needed, Done, Drop, Not yet, sign-in,
   admin) compares the whole, as today. `draftVersion` at `send-started` is unchanged.
4. **Apps, iPhone, Mac and Android alike**: a refused `card_moved` is its own failure kind. The bar keeps "Send", never
   "Try again" (today the bar ignores the failure's `retry: no`), and the page is read again as today. The draft's view
   keeps the draft it last drew; when the version changes while a `card_moved` stands, it compares the two before the
   failure is forgotten and keeps the line until the next tap, edit or version. When the new version lands, the line that is already there says what
   changed: "The message changed.", "The files changed.", "The recipient changed." or "The time changed.", else "This
   draft changed.", then "Check it, then send." The next tap names the new version.
5. No new screen, setting, tool or stored field.

Skipped: sending again by itself after a real change, a word-by-word highlight of the change.

## Input classes of the version check

| Answer | Card moved how | Result |
| --- | --- | --- |
| Send, Discard, hand edit, asked change | recipient only shown differently, closures, return time, subject, other options | goes |
| same | words, files, chat, reply target, `sendAt` (changed or passed), `blockedBy`, review files, a mark of the option picked | `card_moved` |
| same | read before this update: the version has another shape | `card_moved` once, then the new version goes |
| an outgoing option that also ends or adds, or one sent with words | anything hashed today | `card_moved` |
| No reply needed, Done, Drop, Not yet | anything hashed today | `card_moved` |
| any acting answer with no version | | `card_moved` |
| sign-in, CAPTCHA, admin routes | anything hashed today | refused as today |

## Checks

- A card whose stored `to` is an account id: the chat page's version equals the list's, and Send from it goes. Fails today.
- A draft whose `sendAt` passed, or whose scheduled send failed: one version from every reader, and Send goes.
- A step added to the matter and a return time passed after the read: Send goes, No reply needed is refused.
- Words, file, recipient, `sendAt` or a new blocking message after the read: Send is refused, nothing written.
- Both apps: `card_moved` keeps Send; the new version brings the line that names the change.
- The live copy: every open draft card has one version from both reads.

## Review

Plan review of 2 Jan 2027 on `693d3bc8bf`: cause confirmed, four blockers (`sendAt` drift, the hand edit's first check,
where the apps keep the notice, missing classes), all folded in above.

## Milestones

- [x] Server · M1 (2027-01-02)
- [x] iPhone, Mac and Android · M2 (2027-01-02)
- [x] Review, merge, installed · M3 (2027-01-02)
