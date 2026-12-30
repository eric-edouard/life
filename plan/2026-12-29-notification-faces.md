# Message notifications show who wrote, and the message that just came [DONE]

Created: 2026-12-29
Updated: 2026-12-30
Branch: t3/mac-notification-picture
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
| Group | Lake House on WhatsApp | Ben: Can you call me? | the group's own, else the drawn group symbol |

- No subtitle, no count. The expanded view keeps the earlier messages.
- Reactions, voice notes, photos, calls and translations keep their words (`plan/2026-12-28-message-notifications-ui-spec.md`, section 2, updated here).
- Life's own words (requests, reminders, answers) stay as they are: no one else is ever shown as the sender of what Life wrote.

## Cause of the wrong message

`ChatMessageNotification.formatted` writes the last three incoming messages, oldest first. `read_chat_notification` adds up to two
messages he already read before the unread ones, as context for the expanded view. One new group message is therefore the third
line, which iOS cuts off. Android's `summaryBody` does the same for its toast. Fix: both write the newest incoming message alone.

A second cause, found by the plan review: the server takes two read messages, then six in all from there (`chat-notification-read.ts`), so with
exactly five unread the newest is the seventh and is dropped; "Mark as read" then stops one short. It now keeps the newest six.

An answered call is no news (`message-notify.ts` skips it), so it is never the message shown.

## iPhone

1. `ChatMessageNotification.formatted` returns the title and body above.
2. A new `ChatMessageNotification.communication` (LifeWire) turns the written content into Apple's communication notification:
   an `INSendMessageIntent` whose one sender is the chat (name = the title, picture = the chat's), then `content.updating(from:)`.
   The group is the sender, not `speakableGroupName`, which would put the writer in the title and the group under it (option B).
   - Identifiers are the opaque `pushId`, never a phone number or handle.
   - The interaction is **not donated**: a donation puts his contacts and chats in Siri's store, which `SECURITY.md` does not list.
     Apple's page says to donate first, so this is an assumption with one gate: a simulator first, then a signed build on his phone with one real
     message from a person and one from a group, picture in front, **before F2 lands**. If it fails, stop and ask him.
   - When iOS refuses the update, the words go out with today's attached picture, and an event says so with the error's code: a refusal never passes unseen.
   - Every chat push records `notification.written` or `notification.fallback`, with where the picture came from (phone, Life, initials, none) and
     whether iOS took the conversion; a time limit during the picture is `written`, not `fallback`. Ids and counts only.
3. The picture: the phone's copy, else asked of Life (`read_people_and_organization_pictures`, for the pairing the push was read with),
   at most 4 s without an answer, else the face the app draws: initials for one, the group symbol for a group. A slow or failed picture never holds or loses the words: the written notification
   replaces the pending fallback before the picture is asked, so iOS's time limit delivers it.
   What the extension fetches is not written to disk (`PictureCache` alone does, with its rules for hidden people).
4. Entitlement `com.apple.developer.usernotifications.communication` on the app target, `INSendMessageIntent` in its `NSUserActivityTypes`
   (and `IntentsSupported` in the extension only if the check shows it is needed).

Focus: a communication notification can pass a Focus only for people allowed there, matched by contact. With an opaque handle nothing matches, so
his Focus settings let no more through than today. Apple does let communication notifications through the scheduled summary by default; the PR says so.

## Mac app

Same words with F1. The picture in front needs the entitlement in the Mac app's own Developer ID profile, and macOS may refuse to launch an app that claims one
its profile lacks. So the key never goes into `Catalyst.entitlements`: F3 adds it in the profile merge (`buildCatalystEntitlementsXml`), only when the
decoded profile grants it, tested both ways. The Mac app and the iPhone's extension share one way to find and place the picture
(`ChatNotificationPicture`). The desktop app id has the capability and both signing environments the new profile since 30 Dec 2026.

## Android

It already draws the sender's picture in front (`MessagingStyle`, conversation shortcut). Change: conversation title and shortcut label
"Lake House on WhatsApp" / "Nora on WhatsApp", no count or app name in the sub text, and the toast reads the newest message alone.

## Signing

The app id `com.ericedouard.life` needs the capability before a build with the entitlement can be signed. Added on 29 Dec 2026: the public API refuses this one, so Xcode's
export registered it (`-allowProvisioningUpdates` with the App Store Connect key, on a throwaway app of the same id and entitlements).
- TestFlight and USB renew their profiles by themselves (`-allowProvisioningUpdates`).
- The over-the-air install keeps its ad hoc profiles cached: `--refresh-profile` runs once after the capability is added. No new cache rule.
- Order: capability, refreshed profile, the signed build on his phone, then landing.

## Checks

- Kit: a group with two read messages before one new reads the new one alone (fails on main); one person, group, reaction, voice, translation titles and bodies;
  the communication content keeps category, thread, `userInfo`, sound and level, and names the chat; no picture, or a group's stack of members, gives the app's own drawn face, from the chat's name and never the title; an empty name or app leaves no "on"; an answered call is skipped; removal by `pushId` still finds it; a handle never holds a number.
- Server: two read and five unread keep the newest (fails on main).
- Android: `ChatNotificationTest` for the same cases.
- Simulator: photos of a real banner, one person and a group, with and without a picture, light and dark.
- His phone, after landing and the next build: one real message, read from `bun run events notification`; what only he can see is said as such.

## Milestones

- [x] Newest message and one title, on all three (first PR) · F1
- [x] Picture in front on iPhone, proven on his phone (second PR) · F2
- [x] Mac app: same picture in front, and its profile · F3
- [x] Delivered and verified · F4

## Outcome

Landed in #6517, #6553 and #6747. The owner confirmed the picture on his iPhone with TestFlight build 20261230.1917 (30 Dec 2026). Not yet seen: the picture on a signed Mac app, which needs the next Mac release that contains #6747.
