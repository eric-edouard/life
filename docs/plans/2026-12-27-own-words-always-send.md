# The owner's own words always send [DONE]

Created: 2026-12-27
Updated: 2026-12-28
Branch: landed
PRs: #6154, #6157

## Goal

Someone writes into a chat while the owner is typing back. Today Life refuses the owner's message ("wrote since you
started typing"), then the phone's second Send is refused too ("this card changed since you saw it") and Try again does
nothing. The owner's ruling of 27 Dec 2026, in four points:

1. **The owner's own words always send**: typed, forwarded, or a draft edited by hand.
2. **Life's draft, sent from inside the chat, also sends**: the chat is on screen, the tap decides. Life may still offer an
   updated draft, but Send stays available.
3. **Life's draft, sent from Home, a notification or the Watch, keeps the check**, and shows the new message with
   **Send anyway** and **Update draft**.
4. **A message that failed always has a working way out**: Try again or Delete, with no "card" wording.

Accepted risk: a Life draft sent in its chat can go just after a message not read yet.

## What went wrong

- The check (`refuseIfWroteSince`) counts from the last message the phone had. In a fast exchange it refuses the owner's own
  words over a message already on screen.
- After that block the iPhone reuses the blocked card without its `cardVersion` (`ChatSends.send`), so Life answers
  `card_moved`. Android passes it. A `card_moved` refusal can't be retried, yet its bubble still draws "Try again", disabled.

## Decisions

- **D1, one rule for the check.** `isChatCheckedOf` alone says whether a send checks "someone wrote since", and gates both
  the first bubble (`readySend`) and every later one (`checkNextBubble`, which today ignores it). Unchecked: edits of a
  sent message (they check their target), typed cards (answered only from the owner's phone), and from the owner's paired phone alone
  a draft with bubbles in the owner's own words (`bubblesByOwner` not empty, so an edit that changed nothing doesn't count)
  or one sent from its chat. Checked: everything else, so any send by another client, a session or `sendNow`. Every other
  refusal stays: a chat that can't be written to, changed files, a blocked recipient, one send per chat, once only.
- **D2, `fromChat` beside the answer's tap key (`_meta` `life/fromChat`), never an argument:** a Life that doesn't know it
  ignores it and checks, where an unknown argument is refused. The phone sets it at the tap on the chat page's own draft; Home also goes
  through `ChatSends`, so it is never derived there. The server turns it, with `isHisPhone` over the connector, into one
  in-memory `sentFrom` (`chat`, `phone` or none) handed down to `sendInTurn`, which reads the stored draft at its turn. No
  stored shape changes, nothing to migrate, and it is no part of an answer's replay identity: a repeat gets the first
  outcome. A restart never replays an unfinished send.
- **D3, a blocked card shows what blocked it, and that is part of its version.** `sinceOf` already moves past the message
  that blocked. The card gains `blockedBy {at, by, text}`: the newest message that stopped a send of it, read from `notSent`,
  every voided answer and, for a remainder, the run it was left by; none once the words are the owner's. `cardVersionOf`
  hashes that block with its message's read ids, never on the wire (two messages of one second can read the same), the last
  one written rather than the latest by the message's time, and the owner's own words' too, which another client's Send
  still has checked: so both places that compute a version agree and a version can't move without the
  warning being on the card. A stale Home, notification or Watch tap is refused `card_moved`; only a tap on the card that
  shows the message sends. The chat page's stamp (`cardsStampOf`) moves with it, so an open page never holds a dead version.
- **D4, Home's bar.** Both phones draw `blockedBy`: who wrote and what, with Discard, Edit, **Update draft** (`revise`, only
  where the card can be revised) and **Send anyway**. It survives a restart. The Watch and a notification don't offer Send
  on such a card: it opens on the phone. The chat page draws no warning: the chat is there, and its Send isn't checked. The
  phones' `wroteSince` on a card, which the server never sends, goes.
- **D5, delete block-and-resend on both phones**: `blocked`, `movedBy`, `redrafting`, `redrafted`, the give-back into the
  field, and `wroteSince` on the chat page. "Being changed" then only means the change the owner asked for. The server keeps
  its own `wroteSince` read, which routes arrivals.
- **D6, `seenUpTo` becomes optional** on a typed card and the phones stop needing it to enable Send. The field stays
  accepted: phones still use it to pick the network, and the installed app sends it to a strict schema.
- **D7, a failed bubble.** "Try again" is drawn only when it can work. "Delete" is always there once a send has ended
  without going, and removes the phone's copy. Typed cards leave the shared projection of visible drafts
  (`cardsByRef`), remainders included, so a deleted one never comes back as a draft (iPhone already filters them out,
  Android doesn't). The server's card stays out of every list and never sends by itself. A send that may have gone keeps
  Check, never Try again. A `card_moved` refusal reads "This draft changed. Look at it again."
- **D8, iPhone's retry of a stopped run becomes the remainder**, as on Android: the bubble's words, card, version and clock
  are the unsent ones before the retry goes, so a later failure or lapse never sends a bubble twice.

Known and kept: a hand edit made through another client signed in as the owner counts as the owner's words once the
owner then taps Send on the phone, on exactly those words.

## Checks

- Server: after someone writes, typed, forwarded and hand-edited drafts send from the phone, one bubble and several,
  including a message that arrives between bubbles; Life's draft with `fromChat` from the phone sends; without it, or with it
  from another client, it is refused; a non-phone edit then a non-phone Send is refused; an edit that changed nothing is
  refused. After a block Home's listed version equals the stored card's, the old one is refused, the new one
  sends, a still newer message refuses again; the same read afresh, after an edit that changed nothing and on a remainder. A redraft carries no hand edit over. Edit target, once-only and one-per-chat tests unchanged.
- Phones, both: Send stays on while someone writes; a typed send never comes back into the field; `fromChat` is set on the
  chat page only; Try again repeats with the card's version; a run stopped partway, failed again, lapsed and retried never
  resends a bubble; Delete survives a refresh and a reopen; Home shows the message, Update draft and Send anyway.
- Screens: failed bubble and Home bar, light and dark. Live: the action log after landing.

## Milestones

- [x] Send rule and `fromChat` on the server · O01
- [x] iPhone · O02
- [x] Android · O03
- [x] Rules, glossary, product and security docs · O04
- [x] Review, landing, released in v1.4.0 · O05 (not yet seen live: a send while someone writes; the tests cover it)
