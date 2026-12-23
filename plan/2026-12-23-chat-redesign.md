# Messaging that feels as good as the best chat apps [COMPLETE]

Created: 2026-12-23
Updated: 2026-12-23
Branch: t3/4b980805

## Goal

Opening, reading, filtering, drafting and sending in Messaging feels calm and alive on every iPhone, the Duo first. The
owner approved the diagnosis and every item below on 23 Dec 2026, with "huge emphasis on beautiful UX, delightful
transitions, no UI elements glitching, only nice transitions, not overloading, no layout shift".

His two rulings: group pictures may be kept on the phone (amend the privacy rule), and the new draft look applies on
every surface (chat, Inbox card, matter page).

## The motion contract (every lane)

The one memorable moment is the draft being written. Everything else is quiet.

1. **Nothing pops, blinks or empties.** What is on screen stays until its replacement is ready. A read starting never
   clears a view. No skeleton or spinner replaces content already shown.
2. **Nothing shifts by surprise.** A row, picture, header or control takes its final size on its first frame. Late
   data draws into reserved room. What he reads never moves unless he moved it.
3. **Persistent views change properties; views are not swapped.** Same identity from start to end (one draft bubble from
   thinking to sent, one glass capsule, one key slot). Identity comes from data, never an index or a phase.
4. **One animation per property**, from `Motion` (`LifeUI/Motion.swift`), on the change that causes it. Tap: `standard`
   (no bounce). Something arriving: `rise`. A sent or drafted bubble launching: `turn`. Removal: quick fade. No new
   curve unless none fits, then one named token.
5. **Interruptible.** Never block input during motion; a second tap retargets it.
6. **Glass only on floating controls**, never on content (dates, bubbles, drafts). Glass forms and dissolves, never fades
   through `opacity` on itself or an ancestor. Neighbours share one `GlassEffectContainer`.
7. **Reduce Motion** cross-fades (`appears`, `motion(_:value:)`). Reduce Transparency stays legible.
8. **Idle draws nothing.** No repeating animation outside something visibly working. No body reads a per-frame value.

## What changes

### L · Chat list (lane L)

- **L1 Filters never flash.** `ChatListStore.reshape` calls `empty()` before the read. Instead: on a filter change, show at
  once the rows already held for that shape (an in-memory page one per shape, else the held rows filtered locally by
  network, `networks` for a merged row), keep the held `networkReach`, then apply the read in place. Rows are matched by
  `target`, so they slide or fade. A late read of an earlier shape applies nothing (as now). Empty text shows only when the
  read says it is empty, never while waiting. A failed read keeps the rows and says so.
- **L2 The filter bar does not move.** Out of the `List`, into the top `safeAreaBar` with the search field; same height in
  every state, present from the first frame when the cached list has more than one network.
- **L3 By person or by app.** A small icon menu at the trailing end of the filter row, fixed while pills scroll: "By
  person", "By app", tick on the current one. Same setting (`phone.messagingRows`) through the existing write, same
  in-place transition as L1. Its row leaves Settings.
- **L4 Faces are there.** One `PictureCache` for people and groups (both already use the same read), on disk: delete
  `chatPictures` and every branch that picks between the two. Read and decode disk pictures in parallel and publish each
  batch once, not one dictionary write per picture. Warm the cached first page's faces at launch, before the tab opens.
  `Face`: a picture on hand at first draw shows with no animation; one that arrives later, or changes, cross-fades from
  what was there (initial or old picture) at the same size.
- **L5 Privacy.** `SECURITY.md` and the code's privacy comments: group pictures are kept on the phone like people's, his
  ruling of 23 Dec 2026. Messages and photos still stay in memory. Files are protected and out of backups, and a changed
  pairing removes them.

### P · Chat page: opening and scroll (lane P)

- **P1 Opens in place.** First frame = the page held in memory, else the row's head with a quiet empty page of the same
  layout, at the bottom. A fresh read merges into the held newest page (by message id), never replaces the pages under the
  scroll. No spinner if the read lands within 300 ms.
- **P2 Reproduce, then fix, the black screen** on reopen (the suspects: `close()` trimming pages during the pop, pages
  replaced under a scroll position with no visible id, `openPage` setting a new window while the old rows are drawn). Add
  a Kit test per confirmed cause. If it cannot be reproduced, say so; do not claim it fixed.
- **P3 A draft is never missed.** At the bottom, a draft that appears or grows stays in view. Scrolled up, a "Draft ready"
  pill (the shared pill of `NewMessagesPill`) takes him there. A prefetched page older than a draft shows it when the fresh
  read lands, by P1.
- **P4 One scroll owner.** The rules of `docs/design/thread-scroll-acceptance.md` apply to chats: position held when
  scrolled up, no jump on keyboard, composer or draft growth. Fix `isAtBottom` to count the bottom inset.

### H · Header, bubbles, dates (lane H)

- **H1 Header.** Leading glass capsule: avatar concentric with the capsule's edge, then the name; tap opens chat info. A
  second small line only while someone types, in room already reserved. It never hides, and messages blur softly under the
  bar (`.soft` edge). The "Open in …" row and its solid background go.
- **H2 Open in the app.** Trailing: each network's icon with one ↗. Several networks share one glass group, each opening
  its own chat; needs each member's `open` link on the page read if the wire lacks it (additive server field with its wire
  fixture). An app not on the phone draws no button; the existing failure words become a toast.
- **H3 Bubbles.** One radius of 20 pt for every network, 6 pt between grouped inner corners on the sender's side, more air
  inside (14 × 9), 2 pt inside a run, 10 pt between runs. Colours stay each network's. A one-line bubble reads as a pill.
  Media corners stay concentric. Photos fill their tile (portrait keeps its ratio, no grey side bars) at a size known
  before loading.
- **H4 Dates and unread.** Plain centred muted text; no pill, no glass. The pinned one shows only while scrolling.
  Unread: "New messages" with a thin line either side (a separator, the owner's pick of 23 Dec).
- **H5 Which network.** In a merged chat, a tiny network icon by the first message after the network changes; none
  elsewhere.
- **H6 Ticks.** Trace why one sent message shows a single tick where WhatsApp shows two. Fix it if the cause is ours;
  otherwise write down the cause.

### C · Composer (lane C)

- **C1 One row.** Remove the "Draft a reply", "Revise draft with Life" and "via" rows and the extra top padding. Messages
  scroll under the glass. The gap from the last message to the field is the same as in the main thread.
- **C2 Sparkle.** In Send's slot while the field is empty: starts a draft; with a draft open, tells Life what to change in
  the existing `FieldBar`, with the quick edits as chips there. Typing cross-fades it to Send in the same slot, so the
  microphone never moves. Words typed before revising are kept as the owner's own message. Off (dimmed) out of reach.
  Update acceptance items #10 and #13.
- **C3 Network in the field.** Only in a merged chat: the current app's icon inside the field, a menu to switch. Default: the
  network of their latest message. Short placeholder that never truncates: "Message".

### D · Drafts everywhere (lane D)

- **D1 One bubble from thinking to sent.** Tapping the sparkle launches a dashed, tinted bubble from the composer
  (`Motion.turn`), at the foot of the chat. Inside, Life's current step (`life.thread.live`) shimmers in the network's
  accent. Step changes cross-fade in place. The bubble keeps one identity while it becomes the draft.
- **D2 Writing.** When the draft lands, the bubble grows once to its final size, and the words sweep in left to right with the
  shared ink (`RevealInk`). Several messages: the first bubble settles, the others separate from it 80 ms apart, each
  with the same sweep. The sweep runs once per draft version, never on reopen or scroll back. A redraft keeps the old
  words until the new ones are ready.
- **D3 Controls.** One compact row under the bubble, trailing: "Cancel draft", "Edit", "Send" (filled in the network's colour
  with readable text), same height and style, 44 pt targets. Gone from every surface: "Goes to …", "Nothing is sent. …",
  the full-width stack. A guessed recipient keeps its warning and its name on Send.
- **D4 Menu.** No "…" in the chat. The Inbox card keeps Later, "No reply needed" and the quick edits, quieter, under the same
  row. The matter page: the same row plus Later. The server's label "I'll handle it" becomes "Cancel draft" (same role
  `take-over`, same effect: nothing sent, the reply is still owed).
- **D5 Cancel feels instant.** The draft leaves at the tap (shrinks and fades, the chat closes the gap). `DraftCard.pick` ignores
  the `.outOfReach` end on the chat page, so the bar stays busy for good. An answer that sends nothing goes through the
  existing queue (`QueuedAnswers`) and is sent once Life is back. A refusal brings the draft back with one line. Sends
  are never queued: out of reach, Send is off with one line, "Your computer is offline", and the rest works.
- **D6 Sending.** The dashed outline and tint become the solid sent bubble in place; its message takes over with no jump.
- **D7** The notification extension draws the same bubble, still.

### R · Rail and idle cost (lane R, the coordinator)

- **R1** Pendant and Settings on every tab: in the Duo's rail always, pushed chats included; on other poses, at each tab's
  root. Drawn by the system (its own glass, `ToolbarSpacer(.fixed)`), so the gap is the system's. Replaces the hand-drawn
  circles, which the 21 Dec ruling did not ask for. The pendant's dot no longer redraws an idle screen (`08933dc04b`).

## Order and ownership

0. **Foundation (coordinator)**: move the drafting state out of `ChatComposer` into `Life/Messaging/DraftReply.swift`
   (`chat`, `entry`, `isDrafting`, `step`, `failure`, `start()`), read by C and D. No visible change.
1. **L, P, H, C, D, R in parallel**, a worktree each, from the foundation commit.

| Lane | Owns |
|---|---|
| L | `ChatListStore`, `MessagingStore` (pictures, prefetch), `PictureCache`, `Face`, `ChatListScreen`, `PlatformFilterBar`, `MessagingTab`, the setting row, `SECURITY.md` |
| P | `ChatPageStore`, `ChatPage` (all but its head and day views), `NewMessagesPill` |
| H | `ChatPageHead`, `MessagingComponents`, `ChatOpenLink`, `MessageBubble`, `TextBubble`, `MessageRow`, `DateSeparator`, `UnreadDivider`, `ChatMedia`, the page's wire |
| C | `ChatComposer`, `AskField`, `AskComposer`, `DictationKeys` |
| D | `ChatPageSends`, `ChatSends`, `DraftCard`, `DraftAnswerBar`, `DraftView`, `DraftAnswers`, `DraftBarState`, `EditChips`, the option labels |
| R | `RootView`, `StateDot` |

A lane needing a line in another's file asks the coordinator. Each lane updates the tests, E2E ids, catalog samples, docs and
glossary of what it changes.

2. **One integration branch.** The coordinator merges the lanes, runs hosted CI once per batch, then one independent code
   review (diff and brief only), then the builder and visual reviewer loop on real screens (light, dark, Duo folded, open
   and sideways, iPhone 18), then lands.

## Proof

Kit tests: filter keeps rows and drops late reads; per-shape pages; picture batches and pairing removal; merge on reopen
by id; draft arriving after a prefetch; cancel out of reach queued once and never a send; one sweep per draft version.
Screens, recorded and read frame by frame: open and reopen ten times; filter back and forth fast; draft one and three
messages; cancel online and offline; edit and send; keyboard with and without a draft; merged and single chats; large text;
Reduce Motion. **Fails if any frame is blank, any row jumps, or any control moves without his action.**
Performance on the Duo once the Mac is quiet: no idle frames, no hitch over 33 ms while scrolling a long chat.

Tonight builds and suites run on hosted CI only. What needs the phone is listed as unproven until it is seen there.

## Amendments from the plan review (these win over the text above)

Independent review of `d632465bb1`, 23 Dec 2026: "reshape", seven gaps, all accepted.

1. **Dropping a draft must not block the next one.** `take-over` hands the whole matter to the owner and
   `repeatProblemOf` then refuses a new draft. His explicit ask for a draft counts as handing it back, on and off a
   matter. Regression case: drop, ask again, get a draft. The owner's ruling is in "The draft's controls" below.
2. **D5.** Only the non-outgoing drop is queued, with its `cardVersion`. Never Send, an edit or a `revise` (`SendTap.delivery`
   queues any option when it has no request: close that). `ChatSends` keeps "dropped at version X" and hides the draft until
   a page read drops it or Life refuses. The page is read again after the flush. The button works while out of reach
   (`isHeld`). `later()` has the same lost-tap bug.
3. **P1.** Opening does a full read with no `resume`. Held messages inside the fresh page's range that it lacks are removed (an
   erased message never stays). No overlap: replace, as now. `mineAtOpen` is still set.
4. **L5.** A pairing change and `reread` clear picture files and memory. Writes are fenced by an epoch, as
   `ReadCache.WriteGate`. File protection is set explicitly. Test a read that lands after the wipe.
5. **L1.** One unfiltered base page per row mode, filtered locally; no page per filter. A filter change resets version and
   cursors, pages only after the new read lands, and that read replaces every page. The base is cleared wherever
   `list.cache` is.
6. **Draft slot, in the foundation.** A stable slot id made at the sparkle tap that adopts the card's ref. One bubble view with
   the same metrics while thinking, drafted and sending. Swept versions live in a store. One page-store call sets the
   anchor before the foot grows, and never when he reads above. The landed message is another row: match its geometry.
7. **Ownership.** Foundation: head and day views out of `ChatPage`, one picture cache and all its callers, `draftAskID` into
   `DraftReply`. R: `InboxTab`, `OutsideThread`, and one shared toolbar that L places in `MessagingTab`. D:
   `LifeStore+Actions`, `SendTap`, `HeardWords`, `CardFullScreenView`, `MatterFullScreenView`, `NotificationCardView`, the
   server's draft options and `owner-request-problems`. H: `NotSentBubble`, `FileBubble`, `VoiceNoteBubble`, `DeletedLine`,
   `ChatTile`. Catalog, `AccessibilityIDs`, copy files, `Metrics`, `Motion` and shared docs: lanes send lines, the
   coordinator applies them.

### The draft's controls (the owner's yes, 23 Dec 2026; replaces D3, D4 and "Cancel draft" everywhere)

One trailing row under the bubble: **Discard**, **Edit**, **Send** (the only filled one, the network's colour).

- **Discard** removes only this draft, at once, with **Undo** for a few seconds, online or offline. The reply is still
  owed. The matter stays Life's: no take-over. Life drafts there again only when they write or he taps the sparkle.
- **Edit**, or a tap on the bubble: the words open in the message field; its arrow sends them; ✕ brings the draft
  back unchanged.
- **Sparkle**: Life changes it, Shorter and Warmer inside.
- No Later in the chat. Inbox and matter pages: the same three plus a quiet Later. "No reply needed" on the Inbox only.

| The draft is | He sees |
|---|---|
| Being written | the shimmering bubble, **Stop** |
| Ready | trash (Discard), pencil (he edits, message by message), sparkle (Life changes it), Send |
| Being changed by Life | its old words dimmed until the new ones arrive, **Stop** |
| Sending | no buttons; the bubble turns solid |
| Not sent | the reason, then trash, pencil, sparkle, **Try again** |
| Maybe sent | **Check in WhatsApp**, never a second Send |
| Ready, Mac offline | Send off, "Your computer is offline" |

Stop while writing ends the ask and removes the bubble; Stop while changing keeps the old words. A draft landing after
Stop is not shown as new.

Also: rail buttons are added by `OverlayPage` on pushed pages, never on the Pendant or Settings pages, with zoom ids unique
per page. H2 uses one `ToolbarItemGroup` with the system's glass. The sweep reuses `HeardWordsText`. One early Duo screen
settles the rail's order and overflow. Proof adds: drop then draft again; reconnect after an offline drop; a message erased
while closed; a picture read after a new pairing; filtering after page two; a draft growing while he reads above; a draft
scrolled away and back.

## Not in this change

Replies, attachments and voice messages beyond what exists; messages kept on disk (the privacy rule stands, so after a
restart the first open of a chat outside the preloaded ones still waits for the computer); live token streaming of a draft.

## Milestones

- [x] Plan reviewed · M01
- [x] Foundation · M02
- [x] Chat list · M03
- [x] Chat page opening · M04
- [x] Header and bubbles · M05
- [x] Composer · M06
- [x] Drafts · M07
- [x] Rail · M08
- [x] Integrated and reviewed · M09
- [x] Seen on the simulator and landed (#4768) · M10
- [ ] On his Duo, and Discard on his own Mac: his to try once both have updated · M11
