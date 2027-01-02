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
  - apps/voice-server/src/store/push-tokens.ts
---

Standard push notifications for iPhone and Android pass through Apple or Google and Life's push relay, so they never carry personal text—only a device token, notification type, priority level, and an opaque 16-character ID (including incoming chat notifications, which hash the chat reference). The phone fetches the actual text directly from the owner's computer over an end-to-end encrypted link, falling back to generic text if the computer is unreachable.

On iPhone, Live Activities for requests started via “Hey Life” or typed in the app use compressed snapshots encrypted with AES-256-GCM under a separate key per paired iPhone. The push relay and Apple see only ciphertext, delivery metadata, and a fixed start alert, with no plaintext fallback. Turning off Live Activities for Life in iPhone Settings causes the app to clear its Live Activity tokens on the computer (immediately, or on reconnect if offline) so Life stops sending updates.

## Steps

1. **Notification dispatch** (Computer): Accepts approved notifications against a fixed schema with no fields for names, titles, or message text.

   Only an allowlisted set of notification types is accepted, preventing code elsewhere from accidentally placing personal text into a standard push payload. See [Notification timing](notification-timing.md).

2. **Opaque ID generation** (Computer): Hashes each internal request ID into 16 hexadecimal characters using a local secret key that never leaves the computer.

   The ID is a truncated HMAC-SHA-256 digest. Without the host key, nobody can reverse the ID or verify a guess, while the same request always hashes to the same ID so later notifications can replace or dismiss it.

3. **Notification delivery** (Voice server): Sends the type, priority, and opaque ID to each registered phone through the push relay or directly to Apple.

   Apple requires pushes to be signed with the app developer's key. Standard installations route through the push relay; installations with their own signing key sign and send directly.

   Delivery responses are logged without text. Failed pushes for conversation answers retry for up to 1 day; failed pushes for owner requests retry on subsequent checks until they leave the computer or the request closes.

4. **Push relay** (Outside service): Validates the payload schema, attaches generic placeholder text, signs with the app key, and forwards to Apple without storing notifications.

   The push relay keeps the developer signing key off user computers. It rejects any payload that deviates from the schema or exceeds 4 KB, and enforces rate limits of 1,000 notifications per hour per device token and 6,000 per sending IP address or network prefix.

   The relay sees the device token, type, opaque ID, priority, and sender IP address. Its logs record only the type and the first 8 characters of the token; only rate-limit counters and Apple server routing remain in memory until restart. Its Apple authentication token renews every 30 minutes.

5. **Apple push delivery** (Outside service): Delivers the push to the iPhone with generic placeholder text and a flag that invokes the app's notification extension.

   Apple sees which app is notified, when, the type, and the identical generic placeholder used for every Life user.

6. **Notification extension** (Phone): Runs a background app extension on the phone to replace the generic text before the notification appears.

   The extension checks which computer the phone is currently paired with and tags the notification with that pairing so buttons on an older notification cannot act on a computer paired later. Unpaired phones display the generic text without fetching. Exact alerts also keep generic text stating only that a condition matched.

7. **Encrypted content fetch** (Computer): Fetches only the matching request from the owner's computer over the end-to-end encrypted link.

   Using its own key on the same encrypted link as the app, the extension sends the opaque ID and receives either the request or nothing if it was already answered, along with the pending request count for the app badge. Each attempt allows up to 20 seconds and retries once if the connection drops. See [Encrypted phone connection](private-connection.md).

8. **Local notification rendering** (Phone): Replaces the placeholder with the question or full draft, recipient, and version-bound action buttons.

   Life never truncates a draft because the owner can approve it directly from the notification. The notification stores the draft version it rendered; if the draft changes before the owner taps **Send**, the action is refused.

   iOS keeps the rendered text on device until the notification is cleared. For chat drafts, Life stores only IDs and a digest and re-reads the request on tap. Chat message notifications show the chat's picture (from the phone's local copy or fetched over the encrypted link without being retained), use an opaque chat ID, and donate nothing to Siri. Custom notification sounds are fetched over the encrypted link (`GET /notification-sounds/<id>`) and applied locally while the push payload names only the default sound, so the push relay, Apple, and Google never see the chosen sound. See [Draft approval and sending](approved-send.md).

9. **Notification dismissal** (Phone): Sends a silent push carrying the same opaque ID to clear notifications answered elsewhere.

   Each silent push carries up to 100 opaque IDs. Because iOS can delay silent pushes, the app also clears stale notifications whenever it refreshes the request list. Failed removals retry for up to 1 day.

## Other paths

- **Push token registration** (Phone): Uploads the iOS push token to the owner's voice server and confirms it about every 6 hours.

  The voice server retains the 10 most recent tokens so multiple phones can receive notifications, and deletes any token Apple reports as invalid (such as after uninstalling the app).

- **Generic fallback text** (Phone): Displays generic wording such as “Life needs your answer” when the computer is offline or does not respond in time.

  The notification still carries the opaque ID so tapping it opens the right request once the computer is reachable, and omits any draft version so nothing can be sent from it. The owner can customize fallback wording on the phone; custom text stays on the phone and never reaches the push relay or Apple.

- **Encrypted Live Activity push** (Voice server): Compresses and encrypts the owner's request, current step, first answer line, and working agents with a per-iPhone AES-256-GCM key before sending through the push relay and Apple.

  Because iOS updates Live Activities directly from push payloads, the host enrolls a separate key per paired iPhone (over the paired link, or via a separate QR secret for direct HTTPS pairing) and stores only the grant-bound key, token digests, and ordering receipts in private host state (`activity-bindings`, excluded from export and restore). The iPhone stores its device-only decryption key in the Keychain and keeps a copy in its private App Group folder—readable only by Life and its extensions after first unlock and excluded from backups—because iOS denies Live Activity renderers Keychain access.

  Each encrypted snapshot carries the question, latest step, first answer line or end reason, and up to three working agents (task title, step, and provider); questions from Siri or other apps are excluded. The push relay and Apple see only the push token, topic, size, event, priority, generation, sequence, timing, ciphertext, and a fixed start alert, with no plaintext fallback.

  Updates send on every change and every 5 minutes as a heartbeat; after about 11 minutes without an update, the phone shows “No news from your computer”. Before each push, the voice server queries the host over loopback (`GET /paired-phones/status/:clientId`) for the key and pairing status, sending nothing if the phone is revoked or the host is unreachable. A deleted thread entry authorizes only a wordless dismissal. Turning off Live Activities for Life in iPhone Settings clears the phone's tokens on the computer (immediately, or upon reconnecting if offline) and stops updates.

## Next steps

- [Notifications](../../matters-and-plans/notifications.md#privacy-and-security): privacy and security details for notifications
- [How it works](../how-it-works.md): overview of every subsystem in Life
