# The owner's own words always send [REVIEWING]

Created: 2026-12-27
Updated: 2026-12-27
Branch: `t3/investigate-stale-send-retry`
PRs: none yet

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
  the first bubble (`readySend`) and every later one (`checkNextBubble`, which today ignores it). Checked only when it is
  Life's own wording, a new message or a reaction, and not sent from its chat. Unchecked: edits of a sent message (they
  check their target), typed cards, `handEditedAt` drafts, sends from the chat. Every other refusal stays: a chat
  that can't be written to, changed files, a blocked recipient, one send per chat, once only, no retry on doubt.
- **D2, `fromChat` on `answer_request_for_owner`.** The phone sets it when the draft is answered on its own chat page. The
  server honours it only from the owner's paired phone over the connector (as `ownerVerified` is), never from an agent, a
  session or another client. It lives in memory from the answer to the send: no stored shape changes, nothing to migrate.
  If Life restarts before the send, the existing rule holds (an unfinished send is never replayed).
- **D3, Send anyway is a plain second answer.** A block already moves the card's cursor past the message it names
  (`sinceOf`), so the next Send goes unless something newer came, which is then shown. No override flag. The bar shows who
  wrote and what (`failure.wrote`), then Discard, Edit, **Update draft** (`revise`, only where the card can be revised) and
  **Send anyway**.
- **D4, delete block-and-resend on both phones**: `blocked`, `movedBy`, `redrafting`, `redrafted`, the give-back into the
  field, and `wroteSince` on the chat page (nothing reads it once Send stays). "Being changed" then only means the change the
  owner asked for. `cardVersion` still refuses a draft replaced under the tap.
- **D5, `seenUpTo` becomes optional** on a typed card and the phones stop needing it to enable Send. The field stays
  accepted: phones still use it to pick the network, and the installed app sends it to a strict schema.
- **D6, a failed bubble.** "Try again" is drawn only when it can work. "Delete" is always there once a send has ended
  without going, and removes the phone's copy (the server's typed card lapses within the hour and never sends by itself).
  A send that may have gone keeps Check, never Try again. A `card_moved` refusal reads "This draft changed. Look at it again."

## Checks

- Server: after someone writes, typed, forwarded and hand-edited drafts send, one bubble and several, including a message that
  arrives between bubbles; Life's draft with `fromChat` from the phone sends; without it, or with it from another client, it
  is refused; a second Send then goes; a still newer message refuses again. Edit target, once-only and one-per-chat tests unchanged.
- Phones, both: Send stays on while someone writes; a typed send never comes back into the field; `fromChat` is set on the
  chat page only; Try again repeats with the card's version; Delete removes the bubble; Home shows the message, Update
  draft and Send anyway.
- Screens: failed bubble and Home bar, light and dark. Live: the action log after landing.

## Milestones

- [ ] Send rule and `fromChat` on the server · O01
- [ ] iPhone · O02
- [ ] Android · O03
- [ ] Rules, glossary, product and security docs · O04
- [ ] Review, landing, live check · O05
