---
title: "Notification privacy"
description: "Sends only opaque IDs in standard pushes so the phone fetches text over an encrypted link, and encrypts iPhone Live Activity snapshots per phone."
code:
  - apps/ios/Kit/Sources/Glance/ActivityKeys.swift
  - apps/ios/Kit/Sources/ServerAPI/PushToken.swift
  - apps/ios/Life/Connector/LifeStore.swift
  - apps/ios/LifeWire/Sources/LifeWire/Models/Chat/NotificationRoute.swift
  - apps/ios/LifeWire/Sources/LifeWire/Models/Chat/NotificationWording.swift
  - apps/ios/LifeWire/Sources/LifeWire/Models/OwnerRequestNotification.swift
  - apps/ios/NotificationService/NotificationService.swift
  - apps/ios/NotificationContent/NotificationChatMessageView.swift
  - apps/ios/Shared/ChatNotificationPicture.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/SystemChatNotices.kt
  - apps/ios/Widgets/LifeActivityWidget.swift
  - apps/push-relay/WIRE.md
  - apps/push-relay/apns-request.ts
  - apps/push-relay/push.ts
  - apps/push-relay/relay.ts
  - apps/server/src/agent-service/main-session/live-activities.ts
  - apps/server/src/agent-service/main-session/thread-pushes.ts
  - apps/server/src/agent-service/store/thread-push-queue.ts
  - apps/server/src/core/push-id.ts
  - apps/server/src/host/http/live-activity-routes.ts
  - apps/server/src/host/http/notification-sound-routes.ts
  - apps/server/src/host/http/tools/owner-request-tools.ts
  - apps/server/src/host/messaging/message-notify.ts
  - apps/server/src/host/messaging/chat-notification-read.ts
  - apps/server/src/host/open-requests/open-requests.ts
  - apps/server/src/host/owner-requests/owner-request-push.ts
  - apps/server/src/phone-push/voice-server-push.ts
  - apps/voice-server/src/push/apns.ts
  - apps/voice-server/src/push/life-activity.ts
  - apps/voice-server/src/routes/health.ts
  - apps/voice-server/src/store/housekeeping/push-tokens.ts
---

Sends only opaque IDs in standard pushes so the phone fetches text over an encrypted link, and encrypts iPhone Live Activity snapshots per phone.

Standard push notifications for iPhone and Android pass through Apple or Google and Life's push relay, so they carry no message text: only a device token, notification type, priority level and an opaque 16-character ID (including incoming message notifications, which hash the chat reference). The phone fetches the actual text directly from the owner's computer over an end-to-end encrypted link. If the computer is unreachable, the phone shows a generic fallback string.

On iPhone, Live Activities for requests the owner started via “Hey Life” or typed in the app carry compressed snapshots encrypted with AES-256-GCM under a separate key per paired iPhone. The push relay and Apple see only ciphertext, delivery metadata and a fixed start alert, with no plaintext fallback. Turning off Live Activities for Life in iPhone Settings makes the app clear the phone's Live Activity tokens on the computer, and Life stops sending updates. If the phone is offline, this happens when it reconnects.

## Steps

1. **Notification dispatch** (Computer): Accepts approved notifications using a fixed schema with no fields for names, titles or message text.

   This path starts after the decision to notify. It accepts only a fixed list of notification types. The format has no field for a title, a name or a text, so a mistake elsewhere in the code cannot put words into an ordinary notification. See [Notification timing](notification-timing.md).

2. **Opaque ID generation** (Computer): Hashes the internal request ID into 16 hex characters using a secret key that never leaves the computer.

   The number is a keyed hash (HMAC-SHA-256, shortened to 16 hexadecimal characters). Without the key, nobody can calculate which request it stands for, or test a guess. The same request always gives the same number, so a newer notification can replace the older one, and the phone can remove it later.

3. **Notification delivery** (Voice server): Sends the type, priority and opaque ID to each registered phone via the push relay or directly to Apple.

   Apple accepts notifications for an app only when they are signed with the app developer's key. A normal installation does not have that key, and therefore uses the relay. An installation that has its own key signs and sends directly.

   The answer is recorded without any words. For an answer in the conversation, a failed notification is tried again for up to a day. For a request, a failed notification is tried again on later checks until it leaves the computer or the request is no longer open.

4. **Push relay** (Outside service): Validates the schema, attaches generic text, signs with the app key and forwards to Apple without storing notifications.

   This service exists so that the signing key never has to be on a user's computer. It refuses every message that is not exactly in the allowed format or is larger than 4 KB. It allows 1,000 notifications an hour per device token and 6,000 per sending IP address or network prefix.

   It sees the phone's token, the type, the number and the loudness, and the internet address of the sending computer. Its log contains the type and the first 8 characters of the token. Only counters, and which Apple server accepted a token, are kept in memory until it restarts.

   Its proof of identity towards Apple is a signed token, renewed every 30 minutes.

5. **Apple push delivery** (Outside service): Delivers the notification to the iPhone with generic placeholder text and a flag to invoke the app extension.

   Apple sees which app is notified, when, the type and the general text, which is the same for every user of Life. The notification carries a mark that asks iOS to let the app rewrite it before showing it.

6. **Notification extension** (Phone): Runs a background app extension on the phone to replace the generic text before the notification is displayed.

   The extension runs without the app being open. It first checks which computer this phone is paired with, and marks the notification with that pairing. So buttons on an old notification cannot act on another computer that was paired later.

   If the phone is not paired, the general text is shown without any attempt to read. Exact alerts keep a general text too: they only say that something matched.

7. **Encrypted content fetch** (Computer): Fetches only the matching request from the owner's computer over the end-to-end encrypted link.

   The extension uses the same encrypted link as the app, with its own key. It sends the number and receives the request, or nothing if it was already answered. The same reading returns the number of requests waiting on the owner for the app icon.

   One attempt may take 20 seconds, because a new connection to a computer at home can be slow. If the connection breaks, the extension tries once more. See [Encrypted phone connection](private-connection.md).

8. **Local notification rendering** (Phone): Replaces the placeholder with the question or full draft and recipient, plus action buttons tied to the draft version.

   A draft is never shortened by Life, because the owner may approve it from the notification. The notification remembers the version it showed. If the draft changed since, its Send button is refused.

   iOS stores the visible text with the notification until it is removed. For a draft to a chat, Life adds only ids and a digest to it, and reads the request again when the owner taps. A chat message notification shows the chat's picture in front, from the phone's copy or fetched over the encrypted link and not kept by Life, with an opaque chat id and nothing donated to Siri. Custom notification sounds are also fetched over the encrypted link (`GET /notification-sounds/<id>`) and applied on the phone; the push payload still names only the default sound, so the push relay, Apple and Google never see the chosen sound. See [Draft approval and sending](approved-send.md).

9. **Notification dismissal** (Phone): Sends a silent push with the same opaque ID to clear the notification once answered elsewhere.

   The push again contains only numbers, up to 100 at once. iOS may delay silent pushes, so the app also removes old notifications whenever it reads the list of requests. If the removal cannot be sent, the computer tries again for up to a day.

## Other paths

- **Push token registration** (Phone): Uploads the device push token to the owner's voice server and refreshes it every 6 hours.

   iOS gives the app a push token. The app uploads it to the owner's own voice server and confirms it again about every 6 hours. The voice server stores the 10 most recent ones, so that several phones can be notified. When Apple reports a token as invalid, for example after the app was removed, it is deleted.

- **Generic fallback text** (Phone): Displays generic text such as “Life needs your answer” when the computer is offline or unreachable in time.

   Nothing is lost, only the words are missing. The notification still carries the number, so a tap opens the right request once the computer can be reached. It carries no version of a draft, so nothing can be sent from it.

   The owner can replace these general texts. That wording is stored on the phone and applied there, so the relay and Apple never receive it.

- **Encrypted Live Activity push** (Voice server): Compresses and encrypts the owner's request, current step, first answer line and working agents with a per-iPhone AES-256-GCM key before sending through the push relay and Apple.

   iOS updates a Live Activity directly from the push payload. To keep the words private from the push relay and Apple, the host enrolls a separate key per paired iPhone (over the paired link, or a separate QR secret for a direct HTTPS pairing) and stores only the grant-bound key, token digests and ordering receipts in private host state (`activity-bindings`, excluded from export and restore). That iPhone keeps the device-only decryption key in the Keychain. iOS gives the process that draws a Live Activity no Keychain access, so the app also keeps a copy of the key in its private App Group folder. Only Life and its extensions can read it, after the first unlock since the iPhone started, and it is excluded from backups.

   The encrypted snapshot contains the question, the latest step, the first line of the answer or the reason it ended, and up to three working agents with task title, step and provider. Questions from Siri or from other apps are not included. The push relay and Apple see the push token, topic, size, event, priority, generation, sequence, timing, ciphertext and a fixed start alert. There is no plaintext fallback.

   Updates are sent on changes and every 5 minutes as a sign of life. After about 11 minutes without news, the phone says “No news from your computer”. Before each push, the voice server requests the key and pairing status from the host over loopback (`GET /paired-phones/status/:clientId`); if the phone is revoked or the host cannot be reached, it sends nothing. A deleted thread entry can authorize only a wordless dismissal. Turning off Live Activities for Life in iPhone Settings makes the app clear the phone's Live Activity tokens on the computer, and Life stops sending updates. If the phone is offline, this happens when it reconnects.

Privacy and security: [Notifications](../../matters-and-plans/notifications.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
