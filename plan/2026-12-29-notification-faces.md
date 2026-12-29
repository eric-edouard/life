# Message notifications show who wrote, and the message that just came [REVIEWING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/notification-faces
Work-Outcome: A message notification shows the sender's or group's picture in front, names the chat and its app in one title, and reads the newest message alone.

## Goal

The owner is turning off his messaging apps' own notifications so Life carries them (29 Dec 2026). Today a banner shows
Life's icon in front, the picture small at the right and only when the phone already holds it, and up to three lines,
oldest first. He asked for the picture as the main image, a title like "Nora on WhatsApp", the beginning of the message,
and reported a group notification that showed earlier messages instead of the one that had just come.

He was shown the banner as it is and two options, and picked **A**: one title for every chat, the group's picture and name.

## What it looks like

| | Title | Body | Picture |
|---|---|---|---|
| One person | Nora on WhatsApp | See you at 8 | Nora's |
| Group | Lake House on WhatsApp | Ben: Can you call me? | the group's own, else initials |

- No subtitle, no count. The expanded view keeps the earlier messages.
- Reactions, voice notes, photos, calls and translations keep their words (`plan/2026-12-28-message-notifications-ui-spec.md`, section 2, updated here).
- Life's own words (requests, reminders, answers) stay as they are: no one else is ever shown as the sender of what Life wrote.

## Cause of the wrong message

`ChatMessageNotification.formatted` writes the last three incoming messages, oldest first. `read_chat_notification` adds up to two
messages he already read before the unread ones, as context for the expanded view. One new group message is therefore the third
line, which iOS cuts off. Android's `summaryBody` does the same for its toast. Fix: both write the newest incoming message alone.
The server is unchanged: its order and context serve the expanded view.

## iPhone

1. `ChatMessageNotification.formatted` returns the title and body above.
2. A new `ChatMessageNotification.communication` (LifeWire) turns the written content into Apple's communication notification:
   an `INSendMessageIntent` whose one sender is the chat (name = the title, picture = the chat's), then `content.updating(from:)`.
   The group is the sender, not `speakableGroupName`, which would put the writer in the title and the group under it (option B).
   - Identifiers are the opaque `pushId`, never a phone number or handle.
   - The interaction is **not donated**: a donation puts his contacts and chats in Siri's store, which `SECURITY.md` does not list.
     Apple's page says to donate first. Whether the picture shows without one is checked on a simulator and on his phone before landing;
     if it does not, stop and ask him.
   - When iOS refuses the update, the words go out with today's attached picture.
3. The picture: the phone's copy, else asked of Life (`read_people_and_organization_pictures`, for the pairing the push was read with),
   at most 4 s, else initials drawn on the face's hue. A slow or failed picture never holds or loses the words: the written notification
   replaces the pending fallback before the picture is asked, so iOS's time limit delivers it.
   What the extension fetches is not written to disk (`PictureCache` alone does, with its rules for hidden people).
4. Entitlement `com.apple.developer.usernotifications.communication` on the app target, `INSendMessageIntent` in its `NSUserActivityTypes`
   (and `IntentsSupported` in the extension only if the check shows it is needed).

Focus: a communication notification can pass a Focus only for people allowed there, matched by contact. With an opaque handle nothing matches, so
his Focus settings behave as today.

## Mac app

Same words and the same conversion, through `postLocalChatNotifications`. macOS wants the entitlement in the Mac app's own Developer ID profile.
Until that profile carries it, the Mac keeps the picture beside the text (the refusal path above), and the PR says so.

## Android

It already draws the sender's picture in front (`MessagingStyle`, conversation shortcut). Change: conversation title and shortcut label
"Lake House on WhatsApp" / "Nora on WhatsApp", no count or app name in the sub text, and the toast reads the newest message alone.

## Signing

The app id `com.ericedouard.life` needs the capability before a build with the entitlement can be signed. Adding one is additive, through `asc`.
- TestFlight and USB renew their profiles by themselves (`-allowProvisioningUpdates`).
- The over-the-air install keeps a cached ad hoc profile by name and date alone, so it would sign with one lacking the entitlement and fail.
  The cache also keeps a digest of each target's entitlements and is made again when they change (`ota-signing.ts`, with a test).
- Order: capability, a signed archive that proves it, then landing.

## Checks

- Kit: a group with two read messages before one new reads the new one alone (fails on main); one person, group, reaction, voice, translation titles and bodies;
  the communication content keeps category, thread, `userInfo`, sound and level, and names the chat; no picture gives initials; a handle never holds a number.
- `ota-signing.test.ts`: changed entitlements remake the profile; unchanged ones don't.
- Android: `ChatNotificationTest` for the same cases.
- Simulator: photos of a real banner, one person and a group, with and without a picture, light and dark.
- His phone, after landing and the next build: one real message, read from `bun run events notification`; what only he can see is said as such.

## Milestones

- [ ] Newest message and one title, on all three · F1
- [ ] Picture in front on iPhone, entitlement and signing · F2
- [ ] Mac app's profile · F3
- [ ] Delivered and verified · F4
