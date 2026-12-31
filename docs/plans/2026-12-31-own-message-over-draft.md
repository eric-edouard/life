# His own message takes a draft's place, everywhere at once [DONE]

Created: 2026-12-31
Branch: t3/message-draft-send-sync
Follows: `docs/design/2026-12-30-draft-composer` (while he writes, the draft fades and says "Sending yours removes this draft"; unchanged)

## Goal

A draft waits in a chat and he sends his own message instead. From his tap, every screen tells one story: his message took
the draft's place. iPhone, Mac and Android.

His words (31 Dec 2026): "as I sent it, the draft was still being displayed under, and it disappeared only after"; "as soon as
I decide to send something, the draft disappears"; "when I went back into the draft card, I was still seeing the previous
draft and I couldn't see my message"; "the request card can collapse by itself and say something like, you've answered" them.

## What happens today

1. Chat: the draft stays faded under his bubble until the send is confirmed (`ChatSends.removes`, on purpose), and then until the
   page's next read drops it: once his message landed nothing fades it, so it can stand there whole again.
2. Card page: Life withdraws the card with `replacedBy` his typed card. The page keeps drawing the old draft, its header the
   record's reason ("he sent a newer draft into its chat instead").
3. Life's thread: a withdrawn card has no row (`threadRows`), so the card vanishes. Android shows "No longer needed".

## The experience

| Moment | Chat | Card page and Life's thread |
| --- | --- | --- |
| He writes | Draft faded, "Sending yours removes this draft" | The same (its page) |
| Tap on Send | The draft closes as his bubble rises, one motion | "Your message takes its place", no Send |
| Slow | His bubble at 60 %, "Sending…"; no draft | The same |
| Sent | Solid, "Sent"; no draft, whatever an older read says | Settles by itself: tick, "You answered Ben" |
| Did not go | His bubble "Not sent" with Try again; the draft back under it with its Send | The draft back with its Send |
| Life or the network out of reach | His words back in the field, the draft back, faded under them | The same |
| May have gone | "May have gone"; no draft: Life withdrew it, a second Send could say it twice | "Your message may have gone" |
| He opens the settled card later | | "You answered Ben", his message where the draft was, the chat one tap away |
| He answered in the network's own app | The draft goes with Life's read | The same row; no words, the chat one tap away |

Another card about the same person that sends nothing into this chat stays open: only what Life withdrew settles.

## Changes

- Server, read only (`closedWhyOf`): `withdrawn.ownMessage: { at, isSent, words } | null`, from what is stored already:
  `replacedBy` a typed card (its draft's words; none once deleted; `isSent` only on a `sent` line) or `answeredInChatAt`
  (no words). Only a draft he was shown (`shownAt`) has one, and only his own apps read it: an agent never does. Its words are gone
  once the card or the message is deleted. The state stays `outdated` on the wire; the apps settle it when it was sent.
  Nothing stored changes, nor what is sent or withdrawn.
- `ChatSends` (Swift, Kotlin): a Send notes the refs of the drafts it takes the place of. `takesPlace(of:)` is true from the tap,
  false once it ended with nothing sent or its words were given back, true again on Try again. After Life confirmed it, it holds
  until a page read begun afterwards succeeded: then Life's list is the truth. `DraftReply.openDrafts`, which the foot, the
  sparkle and the "Draft ready" pill share, leaves them out. A draft that lands after his tap is not one of them.
  One that may have gone, or went in part, holds the same way: Life withdrew the draft.
- When the withdrawal at his Send finds the cards' lock busy, the draft shows again on the next read until the watcher withdraws it
  (every 30 s): Life's list is the truth, and its Send is still checked.
- `replacedDrafts` (`MessagingStore`, `Chats`) is the same over every chat: the chat list's row drops the draft from his tap, and
  the request's row in Life's chat stands aside, read with no chat opened.
- The draft's bar outside the chat says "Your message takes its place" while that is so.
- Thread rows, card page and its header read `ownMessage`: "You answered <name>"; the page draws his words as sent bubbles where the draft
  was, or no bubble when Life has no words. The server's internal reasons are never shown for these.

Not changed: which drafts a message withdraws, sends, holds, retries, the composer.

## Proof

- Kit and Android: the draft is out at the tap, while held, after the message landed on a stale read; back after not sent, refusal and out of
  reach; out again on Try again; out after may have gone; a later draft, another network, a reaction and an edit untouched;
  a page read that still lists it after a confirmed send shows it.
- Server: `ownMessage` for a typed Send, one that may have gone, an answer in the network's app and a deleted message; null for an agent's
  newer card and an asker's own withdrawal; a decision card about the same person stays open.
- E2E MS23 on a slow Life: the draft is gone within a second of the tap while the send still runs; then the row and the page.
  The same with a send that fails. Filmed.

## Milestones

- [x] Chat · D01
- [x] Card and thread · D02
- [x] Android · D03
- [x] Filmed on a slow connection, landed (#6836) · D04
