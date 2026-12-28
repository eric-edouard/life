---
title: Platform differences
description: Feature availability across Mac, Windows, iPhone and Android.
code:
  - apps/server/src/host/platform/**
  - apps/ios/project.yml
  - apps/android/app/build.gradle.kts
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/**
  - scripts/packaging/app.ts
  - scripts/packaging/windows.ts
---

Memory, messaging, voice and agents work on Mac and Windows, with an iPhone or an Android phone. Apple's own apps, unlocking the computer and administrator commands need a Mac.

## Mac or Windows

| Feature | Mac | Windows |
| --- | --- | --- |
| iMessage, Apple Mail, Notes, Contacts, calls, Screen Time | Yes | No |
| Photos | Yes | From a second Mac |
| WhatsApp and other linked networks, Gmail, Google Calendar | Yes | Yes |
| Words on screen | Yes | Yes |
| Transcription on the computer or in the cloud | Yes | Yes |
| Control the screen and clipboard from your phone | Yes | Yes, except administrator prompts |
| Unlock the computer from your phone | Yes | No |
| Run a command as administrator from your phone | Yes | No |
| App window on the computer | Yes, macOS 26.5 | No. Tray menu, and setup in the browser |
| Signed installer | Yes | No |
| After you quit Life | Messaging connections and voice keep running | Everything stops |

## iPhone or Android

| Feature | iPhone | Android |
| --- | --- | --- |
| Messaging, drafts, Ask Life, pendant, saved logins, screen control | Yes | Yes |
| Install | TestFlight | APK file |
| Siri | Yes. The newest Siri tools need iOS 27.3 | No |
| Watch app | Apple Watch, watchOS 27 | Wear OS |
| Health | Apple Health | Health Connect |
| Places | Every 5 minutes, and visits | Every 5 minutes |
| Live progress on the lock screen | Live Activities | Ongoing notification |
| Recovery key in the phone's cloud keychain | Yes, with iCloud Keychain on | No |

Android lists **“Hey Life” questions**, **Upload reminder** and **Light brightness**, but does not use them yet.

Next: [Privacy and security overview](../privacy-and-security/overview.md).
