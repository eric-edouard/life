---
title: Install on Windows
description: Install Life on Windows and handle the unsigned installer SmartScreen warning.
code:
  - apps/server/src/host/windows/setup-server.ts
  - apps/server/src/host/windows/setup/**
  - apps/server/src/host/windows/supervise.ts
  - apps/server/src/host/windows/tray.ps1
  - scripts/packaging/windows.ts
---

Download the Windows installer, run it on an x64 PC, and finish setup in your browser. Once installed, you manage Life from its icon in the system tray and pair your phone to use it.

> **Warning:** Windows SmartScreen may show "Windows protected your PC" because Life does not have a Windows code-signing certificate yet, so Windows cannot verify who made the file. If you downloaded the installer from Life's official release, click **More info**, then **Run anyway**. If you got it anywhere else, delete it.

## Install

1. Run `LifeApp-<version>-win-Setup.exe` on an x64 PC.
2. Setup opens in your browser, served from your own PC. It checks the PC, lets you [choose AI and decide whether to draft replies](requirements-and-costs.md#ai-account) (or choose **Set up later** to pair your phone first while memory and Ask Life wait), offers screen search and remote control, and shows a QR code for your phone.
3. Install the phone app and scan the QR code: [Install on iPhone](install-on-iphone.md) or [Install on Android](install-on-android.md).
4. To reach your PC when you are away, open **Settings → Computer → Computer sleep** on your phone and choose **Never**.

## Manage Life on Windows

- **System tray**: Manage Life from its icon in the system tray. Quitting Life from the tray stops everything Life runs, messaging connections included.
- **Mac-only features**: iMessage, Apple Notes, unlocking the computer from a phone, and running commands as administrator are only available on Mac. See [Platform differences](platform-differences.md).

## Privacy and security

- Reads: The sources you connect.
- Stored: On your PC. On supported editions, a new install encrypts its folder with Windows EFS before setup opens. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Your AI provider receives the text and files it needs to work. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You run the installer and finish setup on the PC.
- Turn it off: Quit Life from the system tray, or uninstall it in Windows Settings.
- Limits: Agents run programs as your Windows user. **Remember the screen** needs no Windows permission and can record a password if an app does not mark the field as one. Exclude sensitive apps.

## Next steps

- [Install on iPhone](install-on-iphone.md): install the iPhone app with TestFlight and pair it with your PC
- [Install on Android](install-on-android.md): install the Android APK and pair it with your PC
- [Platform differences](platform-differences.md): compare features between Windows and Mac
