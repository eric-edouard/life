---
title: Notifications
description: Interruption levels, notification timing and holds, and which parties can read notification text.
code:
  - apps/server/src/memory/owner-requests/gate-verdict.ts
  - apps/server/src/memory/matters/interruption-level.ts
  - apps/server/src/core/preferences.ts
  - apps/server/src/host/owner-requests/owner-state.ts
  - apps/server/src/host/owner-requests/owner-request-push.ts
  - apps/server/src/host/health/broken-setup.ts
  - apps/server/src/host/outputs/report-mail.ts
  - apps/push-relay/push.ts
  - apps/server/src/host/messaging/message-notify.ts
  - apps/server/src/host/messaging/message-notify-decision.ts
  - apps/server/src/host/messaging/chat-notification-read.ts
  - apps/ios/Life/Settings/Areas/Messaging/InterruptionsPage.swift
  - apps/ios/Life/Settings/Areas/Messaging/MessageNotificationsPage.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/networks/MessageNotificationsPage.kt
  - apps/ios/NotificationService/NotificationService.swift
  - apps/ios/Shared/AppGroup+NotificationSounds.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/push/NotificationSounds.kt
  - apps/server/src/core/notification-sound.ts
  - apps/server/src/core/notification-sounds.ts
  - apps/server/src/host/http/notification-sound-routes.ts
---

Life decides when to notify you based on your interruption level, deadlines, quiet rules, and whether you are busy. Regular pushes send only an opaque ID through Apple or Google; your phone fetches the notification text directly from your computer over an encrypted link.

## Choose an interruption level

Open **Settings → Interruptions** to pick how often Life interrupts you:

| Level | What pushes |
| --- | --- |
| **Only what I ask** | Answers to your asks, follow-ups to what you just did, or rules set to interrupt |
| **Urgent only** | Urgent items, answers to your asks, and items nearing their deadline |
| **Life decides** | Default. Urgent items push first; others wait for a good moment |

Request notifications can include action buttons so you can answer without opening Life. For widgets and Live Activities, see [Siri, widgets and Live Activities](../ask-life/siri-widgets-and-live-activities.md).

## Configure incoming message notifications

Life can notify you directly about new messages and reactions from your connected messaging networks on iPhone, Mac, and Android:

- **Per-app controls**: Turn notifications on or off for each messaging app in **Settings → Interruptions → Message notifications**.
- **Group chat default**: Choose **All**, **Quiet** (no sound), or **Off** (silent unless enabled for a specific group).
- **Filtering and coalescing**: Life skips hidden, archived, filtered, and muted chats, and honors standing quiet and interrupt instructions without calling an AI model. Follow-up messages in the same chat within 3 seconds combine into one notification.
- **Privacy and quick actions**: Push payloads carry only an opaque chat ID through Apple or Google. Your phone fetches the sender, message text, recent messages, and chat picture over the encrypted link, and lets you reply, mark as read, or mute from the notification. On iPhone and Mac, chat notifications display the person's or group's picture without donating anything to Siri. Reading, muting, or archiving a chat clears the notification on your other devices.

## Control timing, holds and wording

- **Quiet rules**: Hold pushes until the quiet period ends, even past a deadline.
- **Busy holds**: Urgent items can wait for a busy moment or to be grouped. A busy moment holds a push for up to 12 hours unless its deadline is near.
- **Deadline margin**: Defaults to 3 hours. Change it in **Settings → Interruptions → Alerts and wording → Deadline margin**.
- **Silent items**: Sensitive subjects, expired deadlines, items you marked not useful, and news Ask Life already gave you stay silent unless you added a rule to interrupt.
- **Preview wording**: Customize preview text in **Settings → Interruptions → Alerts and wording → Notification wording**.
- **Setup and breakage alerts**: When something in Life breaks and Life cannot fix it, you receive one notification on your phone (or on your computer if your phone cannot be reached). No email account is required.
- **Nightly report email**: Optionally receive the nightly report by email, sent from your own Google account to itself. Turn it on in **Settings → Interruptions → Alerts and wording → Computer alerts**.

## Customize notification sounds

Open **Settings → Interruptions → Sounds**, or tap the **Sound** row inside a chat's info. Tap a sound to preview and select it, or tap **New sound** to describe one not in the list.

You can also ask Life's agent directly — for example, "Make work messages sound like a marimba." Life applies custom sounds across iPhone, Mac, and Android:

- **Sound sources**: The agent uses one of the five sounds Life ships, generates or finds another, or resets to your device's default sound. Every sound is under 30 seconds.
- **Precedence**: The most specific sound wins — the request's, reminder's, or answer's own sound, then the chat's, the person's, the messaging app's, and the notification kind's. Life may pick a sound for a single request, reminder, or answer; ask it to always use the same one if you prefer.
- **Fallback behavior**: A custom sound never makes a silent notification audible. If your phone cannot fetch the sound file from your computer in time, your device's default sound plays.
- **Android categories**: Each sound appears as its own Android notification category. Turning off the ordinary category also stops its custom sounds.

## What each party can see

| Delivery path | What external relays and OS services see |
| --- | --- |
| **Regular pushes (iPhone and Android)** | Life's push relay, Apple, and Google see device tokens, priority, type, and an opaque ID. Your phone fetches text over an end-to-end encrypted link. |
| **Live Activities (iPhone)** | Your question, progress step, first line of the answer, and agent titles are compressed and encrypted with a per-phone AES-256-GCM key before leaving your computer. Life's push relay and Apple see only ciphertext, delivery metadata, and a fixed start alert; only that iPhone decrypts them. |
| **Ongoing notifications (Android)** | Built locally on the phone from ID-only pushes. |

## Privacy and security

- Reads: Open cards, deadlines, standing instructions, calendar and Focus state.
- Stored: Preferences, notification sounds and delivery records stay on your computer. Your paired devices keep copies of the sounds you chose. Shown notifications stay on your phone until cleared.
- Leaves your computer: Tokens, types, priorities, IDs and encrypted iPhone Live Activity snapshots go to Life's push relay, Apple and Google. The nightly report goes through your own Google account if you turned its email on. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You choose the interruption level and OS permissions. Code enforces delivery rules; the AI suggests urgency.
- Turn it off: Pick **Only what I ask** in **Settings → Interruptions**, disable notifications in OS Settings, or turn off Live Activities for Life in iPhone Settings.
- Limits: Anyone with your unlocked phone can read shown notifications. On Android, notification-listener apps can read text and tap actions.

## Next steps

- [Agents](../agents-and-ai/agents.md): see how registered agents run work and surface decisions
- [Notification privacy](../how-its-built/privacy/private-notifications.md): read how ID-only pushes and encrypted Live Activities work
- [Siri, widgets and Live Activities](../ask-life/siri-widgets-and-live-activities.md): set up Lock Screen updates, widgets, and voice entry
