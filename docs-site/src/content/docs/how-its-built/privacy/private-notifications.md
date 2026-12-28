---
title: Private notifications
description: Who can read a notification on its way to the phone?
---

An ordinary push carries no words. The phone uses the number in it to fetch the words from the owner's computer over an encrypted link.

<!-- visual: private-notifications -->

## Who can read what

| Party | Ordinary push | Live Activity |
| --- | --- | --- |
| Push relay | Push token, type, loudness, number, the computer's IP address | The words too |
| Apple | The same push, plus a fixed text for its type | The words too |
| Google | Push token, type, loudness, number | Never sent |

The number is 16 hexadecimal characters of an HMAC-SHA-256 of the id of a request or an appointment. A push that removes notifications can carry up to 100 of them, and a fixed notice carries none. Its key stays on the computer. The schema has no field for a name, title or text, and the relay refuses any other shape.

The relay exists because it holds the app's sending keys. It keeps no push. An installation with its own Apple key sends to Apple directly. Android pushes always use the relay.

## On the phone

| | iPhone | Android |
| --- | --- | --- |
| Push contains | Fixed text and data | Data only |
| Who fetches the words | A notification extension | The app's push service |
| Time allowed | 20 seconds per attempt, one retry after a dropped connection, within the limit set by iOS | 8 seconds |
| If that fails | The fixed text from the push | A fixed text stored in the app, replaced by a later read |

Some types always keep a fixed text, such as an exact alert or an available update. The encrypted link can pass through an iroh relay, which cannot read it. This is not the push relay.

## The Live Activity exception

iOS draws a Live Activity directly from the push, so its words must be inside. They pass through the relay and Apple as readable text: the question, Life's current step, the first line of the answer or why it ended, and up to three agents' task titles, steps and providers. Each text is cut at 300 characters. An agent's title and step are cut at 80, a provider's name at 40.

This applies to questions asked with "Hey Life" or typed in the app. Turning off Live Activities for Life in iOS settings hides them. It is not tested whether Life then also stops sending their text. Android builds its live notification on the phone, so Google never receives those words.

## Limits

- The relay accepts 4,096 bytes per push, 300 pushes an hour per phone and 3,000 per sender.
- Apple or Google still learns when a push was sent, and to which device.

## In the code

- `apps/push-relay/push.ts`: every push that is allowed
- `apps/push-relay/relay.ts`: checks, limits and forwarding
- `apps/server/src/core/push-id.ts`: the number
- `apps/ios/NotificationService/NotificationService.swift`: the iPhone's read
- `apps/android/app/src/main/kotlin/com/ericedouard/life/push/PushWake.kt`: Android's read

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Notifications](../../matters-and-plans/notifications.md#privacy-and-security).

More detail: [Private notifications](../../reference/how-it-works/notification-privacy.md) and [Private connection](../../reference/how-it-works/private-connection.md).
