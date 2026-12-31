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

For an ordinary notification, the host sends a push payload containing only a type, a loudness level and a hashed identifier through the push relay to Apple or Google. The phone wakes a background handler, fetches the notification text from the host over an encrypted connection, and displays it.

<!-- visual: private-notifications -->

## Access by party

| Party | Ordinary push | Live Activity |
| --- | --- | --- |
| Push relay | Push token, type, loudness, identifier, host IP address | Push token, topic, size, event, priority, generation, sequence, timing, fixed start alert and AES-256-GCM ciphertext |
| Apple | Push token, type, loudness, identifier, plus a fixed text for its type | Push token, topic, size, event, priority, generation, sequence, timing, fixed start alert and AES-256-GCM ciphertext |
| Google | Push token, type, loudness, identifier | Never sent |

The identifier is 16 hexadecimal characters of an HMAC-SHA-256 of the id of a request, an appointment or a chat. A push that removes request or chat notifications can carry up to 100 identifiers, and a fixed notice carries none. The HMAC key stays on the host. The push schema has no field for a name, title or text, and the push relay rejects any other shape.

The push relay holds the app's sending keys and stores no pushes. An installation with its own Apple key sends to Apple directly. Android pushes always use the push relay.

## Handling on the phone

| | iPhone | Android |
| --- | --- | --- |
| Push payload | Fixed text and data | Data only |
| Background fetcher | Notification service extension | App push service |
| Fetch timeout | 20 seconds per attempt, one retry after a dropped connection, within the iOS limit | 8 seconds |
| Fallback on failure | Fixed text from the push | Fixed text stored in the app, replaced by a later fetch |

Some notification types always show a fixed text, such as an exact alert or an available update. The encrypted connection can pass through a connection relay (iroh), which cannot decrypt it and is separate from the push relay.

## Encrypted Live Activities on iPhone

iOS updates a Live Activity from the push payload itself, so the host compresses each snapshot and encrypts it with AES-256-GCM using a separate key for each paired iPhone before sending. The push relay and Apple see only the ciphertext, delivery metadata (push token, topic, size, event, priority, generation, sequence, timing) and a fixed start alert. That iPhone keeps the decryption key in the Keychain, with a copy for drawing the activity in a folder only Life and its extensions can read. Neither is included in backups. There is no plaintext fallback.

This applies to asks started with "Hey Life" or typed in the app. Turning off Live Activities for Life in iPhone Settings makes the app clear the phone's Live Activity tokens on the host, and Life stops sending updates. If the phone is offline, this happens when it reconnects. Android builds its live notification on the phone, so Google never receives that text.

## Limits

- The push relay accepts up to 4,096 bytes per push, 1,000 pushes per hour per device token and 6,000 per sending IP address or network prefix.
- Apple and Google still observe when a push is sent and to which device.

## In the code

- `apps/push-relay/push.ts`: allowed push schemas
- `apps/push-relay/relay.ts`: validation, rate limits and forwarding
- `apps/server/src/core/push-id.ts`: HMAC identifier generation
- `apps/ios/NotificationService/NotificationService.swift`: iPhone notification fetch
- `apps/android/app/src/main/kotlin/com/ericedouard/life/push/PushWake.kt`: Android notification fetch

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Notifications](../../matters-and-plans/notifications.md#privacy-and-security).

More detail: [Notification privacy](../../reference/how-it-works/notification-privacy.md) and [Encrypted phone connection](../../reference/how-it-works/private-connection.md).
