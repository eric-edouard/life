---
title: Notification privacy
description: What push notifications contain, what relays and platform services receive, and how the phone fetches notification text.
code:
  - apps/ios/Kit/Sources/Glance/ActivityKeys.swift
  - apps/push-relay/push.ts
  - apps/push-relay/relay.ts
  - apps/server/src/core/push-id.ts
  - apps/server/src/phone-push/voice-server-push.ts
  - apps/server/src/host/messaging/message-notify.ts
  - apps/server/src/host/messaging/chat-notification-read.ts
  - apps/server/src/host/http/live-activity-routes.ts
  - apps/voice-server/src/push/*.ts
  - apps/ios/NotificationService/NotificationService.swift
  - apps/ios/NotificationContent/NotificationChatMessageView.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/push/PushWake.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/SystemChatNotices.kt
---

For an ordinary notification, the host sends a push payload containing only a type, a loudness level, and an opaque hashed identifier through the push relay to Apple or Google. When the push arrives, the phone wakes a background handler, fetches the notification text directly from the host over an encrypted connection, and displays it.

<!-- visual: private-notifications -->

## What each party receives

| Party | Ordinary push | Live Activity |
| --- | --- | --- |
| Push relay | Push token, type, loudness, identifier, host IP address | Push token, topic, size, event, priority, generation, sequence, timing, fixed start alert, and AES-256-GCM ciphertext |
| Apple | Push token, type, loudness, identifier, plus a fixed text for its type | Push token, topic, size, event, priority, generation, sequence, timing, fixed start alert, and AES-256-GCM ciphertext |
| Google | Push token, type, loudness, identifier | Never sent |

The opaque identifier is the first 16 hexadecimal characters of an HMAC-SHA-256 over the ID of a request, appointment, or chat, using an HMAC key that stays on the host. A push that clears request or chat notifications can carry up to 100 identifiers, and a fixed notice carries none. The push schema has no field for a name, title, or message text, and the push relay rejects any other shape.

The push relay holds the app's sending keys and stores no pushes. An installation configured with its own Apple key sends directly to Apple; Android pushes always use the push relay.

## Handling on the phone

| | iPhone | Android |
| --- | --- | --- |
| Push payload | Fixed text and data | Data only |
| Background fetcher | Notification service extension | App push service |
| Fetch timeout | 20 seconds per attempt, one retry after a dropped connection, within the iOS limit | 8 seconds |
| Fallback on failure | Fixed text from the push | Fixed text stored in the app, replaced by a later fetch |

Some notification types always display a fixed text, such as an exact alert or an available update. The phone's encrypted connection to the host can pass through an iroh relay, which cannot decrypt the traffic and is separate from the push relay.

## Encrypted Live Activities on iPhone

Because iOS updates a Live Activity directly from the push payload, the host compresses each snapshot and encrypts it with AES-256-GCM using a separate key per paired iPhone before sending. The push relay and Apple see only the ciphertext, delivery metadata (push token, topic, size, event, priority, generation, sequence, timing), and a fixed start alert.

The iPhone stores its decryption key in the Keychain, with a copy for rendering the activity in a container only Life and its extensions can read. Neither copy is included in backups, and there is no plaintext fallback.

This applies to asks started with "Hey Life" or typed in the app. Turning off Live Activities for Life in iPhone **Settings** causes the app to clear the phone's Live Activity tokens on the host so Life stops sending updates; if the phone is offline, it clears them on reconnect. Android builds its live notification locally on the phone, so Google never receives that text.

## Limits

- **Push relay quotas**: Accepts up to 4,096 bytes per push, 1,000 pushes per hour per device token, and 6,000 pushes per hour per sending IP address or network prefix.
- **Metadata visibility**: Apple and Google still observe when a push is sent and to which device.

## In the code

- `apps/push-relay/push.ts`: allowed push schemas
- `apps/push-relay/relay.ts`: validation, rate limits, and forwarding
- `apps/server/src/core/push-id.ts`: HMAC identifier generation
- `apps/ios/NotificationService/NotificationService.swift`: iPhone notification fetch
- `apps/android/app/src/main/kotlin/com/ericedouard/life/push/PushWake.kt`: Android notification fetch

## Next steps

- [Notifications](../../matters-and-plans/notifications.md#privacy-and-security): what notifications read, store, and send, and how to turn them off
- [Notification privacy reference](../../reference/how-it-works/notification-privacy.md): payload schemas and Live Activity encryption details
- [Encrypted phone connection](../../reference/how-it-works/private-connection.md): how the phone fetches notification text from the host
