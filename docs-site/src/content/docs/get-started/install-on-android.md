---
title: Install on Android
description: Install the Android APK, pair your phone and review requested permissions.
code:
  - apps/android/app/src/main/kotlin/com/ericedouard/life/onboarding/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/pairing/**
  - apps/android/app/src/main/AndroidManifest.xml
  - apps/android/app/build.gradle.kts
  - apps/server/src/host/connector/oauth.ts
  - prompts/setup-interview.v*.md
---

Download `Life.apk`, allow your browser or file manager to install it, and scan the QR code on your computer to pair your phone. Requires Android 13 or newer and Life running on your Mac or Windows PC.

## Install and pair

1. Download `Life.apk` from Life's official release.
2. Open the file. If Android blocks it, allow installs from your browser or file manager.
3. On a Samsung phone, turn off **Auto Blocker** if it stops the install, then turn it on again afterward.
4. On your computer, choose **Pair an app** in Life's menu (first-time setup also shows this QR code).
5. Open **Life** on your phone and scan the code within 5 minutes.

Your phone connects to your computer over an encrypted link. Life also tries to register a web address for your computer; pairing works even if that registration fails.

## Finish onboarding

During onboarding on your phone, you can set up two optional items:

- **Saved logins**: Bring website logins from another password app through Android's list, or import a CSV from another app into Android Keystore. See [Website sign-in](../agents-and-ai/website-sign-in.md#bring-your-logins).
- **Initial context**: After setup, the empty conversation asks who matters most to you right now, what you are working on, and one thing you want off your plate. Answer it or tap **Later**. Life adds the people you name and saves a goal only after you tap yes.

## Permissions

Life asks for some permissions during setup, and for others when you first use a feature that needs them.

| Permission | Life uses it to |
| --- | --- |
| **Notifications** | Tell you about messages, drafts, and answers |
| **Microphone** | Dictate |
| **Nearby devices** | Pair a pendant |
| **Location** | Record places about every 5 minutes with a pendant (recording in the background needs its own permission) |
| **Health Connect** | Read sleep, workouts, and active calories |
| **Alarms and reminders** | Ring on time (without it, reminders can come late) |
| **Full-screen alarms** | Show a ringing alarm over the lock screen (without it, you get a notification; change it in **Settings → Phone → Text and messaging → Permissions**) |

> **Note:** If you refused Health Connect, Life opens its settings instead of asking again. If you turned off one kind of notification in Android, **Settings → Interruptions** names it and opens that switch.

## Privacy and security

- Reads: What you allow above, and your memory from the computer.
- Stored: Keys and passwords are encrypted with Android Keystore. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Traffic with your phone is end-to-end encrypted. Notifications carry IDs, not your text. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You, by scanning the code and granting each permission.
- Turn it off: Remove the phone in **Settings → Security → Connected apps**.
- Limits: Anyone holding your unlocked phone can read your chats and approve drafts. If screen control is on, they can also use your computer. Keep the QR code private while it is shown.

## Next steps

- [Platform differences](platform-differences.md): compare features across Android, iPhone, Mac, and Windows
- [Website sign-in](../agents-and-ai/website-sign-in.md#bring-your-logins): import saved logins into Android Keystore
- [Privacy and security overview](../privacy-and-security/overview.md): review how Life protects your data and paired devices
