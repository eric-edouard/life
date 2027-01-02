---
title: Install on Mac
description: Install Life on a Mac and grant the macOS permissions your features need.
code:
  - apps/mac/Sources/LifeApp/SetupSteps/**
  - apps/mac/Sources/LifeAppCore/SetupRules.swift
  - apps/server/src/wire/settings/mac-step-catalog.ts
  - apps/server/src/host/setup/mac-steps.ts
  - apps/server/src/host/processes/voice.ts
---

Install Life on your Mac from the `.dmg` installer and walk through the setup window. Setup walks you through each macOS permission Life can use. Every permission is optional: if you skip one, only the features that depend on it stay off.

## Install

1. Open the `.dmg` and drag **Life** to `Applications`. Leave it in `Applications` so updates can install.
2. Open **Life**. Setup checks your Mac, lists the macOS permissions Life uses, lets you [choose AI and decide whether to draft replies](requirements-and-costs.md#ai-account) (or choose **Set up later** to pair your phone first while memory and Ask Life wait), offers screen search and remote control, and shows a QR code for your phone. Once a phone is paired, setup offers to unlock your Mac from there.
3. Install the phone app and scan the QR code: [Install on iPhone](install-on-iphone.md) or [Install on Android](install-on-android.md).
4. To reach your Mac when you are away, open **Settings → Computer → Computer sleep** on your phone and choose **Never**. Low battery or heat can still put the Mac to sleep.

> **Note:** Messaging connections and the voice server keep running after you quit Life.

## Permissions

Every permission below is optional. Skipping a permission leaves only the features that depend on it turned off.

| Permission | Life uses it to |
| --- | --- |
| **Full Disk Access** | Read Messages, Mail, Notes, Photos, Contacts, calls, and Screen Time |
| **Screen Recording** | Show your screen on your phone and remember words on screen |
| **Accessibility** | Click and type for you, unlock your Mac from your phone, and reply or react in Messages |
| **Calendars** and **Reminders** | Read your calendar and reminders, and add the events and to-do items you ask for |
| **Automation** of Messages | Send messages in Messages |
| **Login Items** | Start Life when you log in |

> **Note:** macOS 27 calls **Accessibility** "Device Control and Data Access". macOS can ask you to grant a permission again after an update.

## Privacy and security

- Reads: The sources you turn on, through the permissions you grant.
- Stored: On your Mac. On macOS 26 or later, a new install encrypts its folder before setup. An existing install can encrypt it once backups are verified and you approve it. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Your AI provider receives the text and files it needs to work. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You, in macOS, for each permission.
- Turn it off: Remove a permission in macOS System Settings, or turn off a source in **Settings → Privacy → Data sources**.
- Limits: Agents run programs as your Mac user and can use access you gave Life.

## Next steps

- [Install on iPhone](install-on-iphone.md): install the iPhone app with TestFlight and pair it with your Mac
- [Install on Android](install-on-android.md): install the Android APK and pair it with your Mac
- [Platform differences](platform-differences.md): compare features across Mac, Windows, iPhone, and Android
