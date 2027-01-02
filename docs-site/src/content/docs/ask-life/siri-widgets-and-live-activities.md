---
title: Siri, widgets and Live Activities
description: Using Life through Siri, Shortcuts, widgets, Lock Screen controls and live progress updates.
code:
  - apps/ios/Life/Siri/**
  - apps/ios/Life/Intents/**
  - apps/ios/Kit/Sources/LifeThreadState/Siri/**
  - apps/ios/Widgets/**
  - apps/ios/Life/LiveActivity/**
  - apps/ios/Kit/Sources/Glance/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/home/HomeWidget.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/pendant/PendantTile.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/pendant/PendantWidget.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/shell/OpenLifeTile.kt
  - apps/server/src/agent-service/main-session/live-activities.ts
  - apps/server/src/agent-service/main-session/main-session-requests.ts
---

Reach Life without opening the app. On iPhone, you can use Siri, Shortcuts, Control Center, Lock Screen controls, Home Screen widgets, and Live Activities. On Android, you can use Home Screen widgets, two Quick Settings tiles, and an ongoing live notification.

## Siri and Shortcuts on iPhone

- **Ask Life**: Say "Ask Life", then speak your question when Siri prompts you. Works on all supported iOS versions.
- **Additional Siri actions**: On iOS 27.3, in some builds of the app, Siri can also save words to memory, add a reminder, and look up a person.
- **Shortcuts**: Provides **Pendant Recording Status**, **Pause Pendant Recording**, **Resume Pendant Recording**, and **Sync Life**.

> **Note:** Asking Life, saving words, adding a reminder, and looking up a person through Siri require your iPhone to be unlocked and **Settings → Phone → Text and messaging → Siri** turned on. That setting is off by default on new installs (existing installs keep their setting). Life treats text from Siri as your request, so asking it to send a message can send it without another approval.

## Widgets and controls

| Place | iPhone | Android |
| --- | --- | --- |
| Home Screen | Small, Medium, and Large widgets for top requests and upcoming items, plus **Pendant Recording** | Small, Medium, and Large widgets for top requests and upcoming items, plus **Pendant** |
| Lock Screen, Control Center, Action button | **Open Life**, **Talk to Life**, and **Pendant Recording** | Not available |
| Quick Settings | Not available | Two tiles: one opens Life, one pauses or resumes a Limitless Pendant once the phone is unlocked |

Widgets show what the app last read. Tapping a widget opens Life; no widget tap sends a message or changes data. With no pendant paired, **Pendant Recording** on the iPhone Home Screen opens pairing unless you chose **No pendant**. The Control Center and Lock Screen control cannot open pairing itself and shows **Pair in Life**.

## Live progress

- **iPhone**: A Live Activity on the Lock Screen and Dynamic Island shows your question, Life's step, the answer's first line or failure reason, and working agents. It also tracks the elapsed time of a dictation if you leave the app.
- **Android**: An ongoing notification shows the same progress. Your phone writes it locally, so its text does not pass through a push service.

## Privacy and security

- Reads: Siri reads your question, Life's answer, close contacts' names and details of a person you ask about. Widgets read cached request titles and upcoming items.
- Stored: Widget cache stays on your phone, excluded from cloud backup, and clears when you tap Forget or pair again.
- Leaves your computer: Siri sends your question, answer and requested person details to Apple. iPhone Live Activities send compressed, AES-256-GCM encrypted snapshots (keyed per paired iPhone) plus delivery metadata and a fixed start alert through Life's push relay and Apple; only that iPhone and its widget can decrypt them. Android uses ID-only pushes and fetches text over the encrypted link.
- Who approves: You, by unlocking your iPhone to ask Life through Siri, or by adding widgets.
- Turn it off: Turn off **Siri** in **Settings → Phone → Text and messaging → Siri**, disable Live Activities in iPhone Settings, or remove widgets.
- Limits: Anyone viewing your Lock Screen can read Live Activities and widgets. Push timing, size and device tokens are still visible to the push relay and Apple.

## Next steps

- [Connect a network](../messaging/connect-a-network.md): link your messaging accounts so Life can read and draft replies
- [Ask a question](ask-a-question.md): attach files, queue follow-ups, and use Live voice in the Life tab
- [Hey Life and dictation](hey-life-and-dictation.md): ask hands-free with a pendant or dictate into text fields
