---
title: Install on iPhone
description: Install the iPhone app with TestFlight, pair it and review requested permissions.
code:
  - apps/ios/Life/Onboarding/**
  - apps/ios/Life/Connection/**
  - apps/ios/Life/Info.plist
  - apps/ios/LifeWire/Sources/LifeWire/Onboarding.swift
  - apps/ios/project.yml
  - apps/server/src/host/connector/oauth.ts
  - prompts/setup-interview.v*.md
---

Install Life on your iPhone through Apple's TestFlight and scan the QR code on your computer to pair it. Requires iOS 26.5 or newer and Life running on your Mac or Windows PC.

## Install and pair

1. Install **TestFlight** from the App Store.
2. Open your invite link and install **Life**.
3. On your computer, choose **Pair an app** in Life's menu (first-time setup also shows this QR code).
4. Open **Life** on your iPhone and scan the code within 5 minutes.

Your iPhone connects to your computer over an encrypted link. Life also tries to register a web address for your computer. If Apple's check of the app fails, Life waits about a day before trying again; the app works without it.

## Finish onboarding

During onboarding on your iPhone, you can set up two optional items:

- **Saved logins and payment cards**: Bring website logins and payment cards directly from Apple Passwords, 1Password, or Google Chrome with no file, or import a CSV from another password app into your iPhone Keychain. See [Website sign-in](../agents-and-ai/website-sign-in.md#bring-your-logins).
- **Initial context**: After setup, the empty conversation asks who matters most to you right now, what you are working on, and one thing you want off your plate. Answer it or tap **Later**. Life adds the people you name and saves a goal only after you tap yes.

## Permissions

Life asks for some permissions during setup, and for others when you first use a feature that needs them.

| Permission | Life uses it to |
| --- | --- |
| **Camera** | Scan the QR code and take photos you send |
| **Local Network** | Connect directly on the same Wi-Fi |
| **Notifications** | Tell you about messages, drafts, and answers |
| **Microphone** and **Speech Recognition** | Dictate and learn your voice |
| **Bluetooth** | Pair a pendant |
| **Location** | Record places every 5 minutes, and visits, while you use a pendant |
| **Apple Health** | Read sleep and workouts (Life never writes there) |
| **Photos** | Show photos taken during a conversation |
| **Face ID** | Check it is you before using a saved login or unlocking your Mac |
| **Alarms** and **Focus** | Ring reminders and hold alerts during a Focus |
| **Live Activities** | Show an answer's progress on your Lock Screen |

## Privacy and security

- Reads: What you allow above, and your memory from the computer.
- Stored: Keys and passwords are in the iPhone's Keychain. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Traffic with your phone is end-to-end encrypted. Live Activities send compressed, AES-256-GCM encrypted snapshots (keyed per paired iPhone) plus delivery metadata and a fixed start alert through Life's push relay and Apple; only that iPhone decrypts them. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You, by scanning the code and granting each permission.
- Turn it off: Remove the iPhone in **Settings → Security → Connected apps**.
- Limits: Anyone holding your unlocked iPhone can read your chats and approve drafts. If screen control is on, they can also use your computer. Keep the QR code private while it is shown.

## Next steps

- [Platform differences](platform-differences.md): compare features across iPhone, Android, Mac, and Windows
- [Website sign-in](../agents-and-ai/website-sign-in.md#bring-your-logins): import logins and payment cards into your iPhone Keychain
- [Privacy and security overview](../privacy-and-security/overview.md): review how Life protects your data and paired devices
