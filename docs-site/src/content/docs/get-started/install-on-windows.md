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

Download the Windows installer, run it, and finish setup in your browser. The installer is not signed yet, so Windows may warn you.

## Unsigned installer warning

Windows SmartScreen may say "Windows protected your PC". It appears because Life has no Windows code-signing certificate yet, so Windows cannot tell you who made the file.

If you downloaded the installer from Life's official release, click More info, then Run anyway. If you got it anywhere else, delete it.

## Install

1. Run `LifeApp-<version>-win-Setup.exe` on an x64 PC.
2. Setup opens in your browser, from your own PC. It checks the PC, lets you [choose AI and decide whether to draft replies](requirements-and-costs.md#ai-account) (or choose **Set up later** to pair your phone first while memory and Ask Life wait), offers screen search and remote control, and shows a QR code for your phone.
3. Install the phone app, then scan the QR code: [iPhone](install-on-iphone.md) or [Android](install-on-android.md).
4. To reach your PC when you are away, open **Settings**, **Computer**, **Computer sleep** on your phone and choose **Never**.

Manage Life from its icon in the system tray. Quitting it there stops everything Life runs, messaging connections included.

iMessage, Apple Notes, unlocking the computer from a phone and running commands as administrator are only on Mac. See [Platform differences](platform-differences.md).

## Privacy and security

- Reads: The sources you connect.
- Stored: On your PC. Life encrypts its folder with Windows EFS on supported editions once backups are verified and your recovery key is saved. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Your AI provider receives the text and files it needs to work. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You run the installer and finish setup on the PC.
- Turn it off: Quit Life from the system tray, or uninstall it in Windows Settings.
- Limits: Agents run programs as your Windows user. **Remember the screen** needs no Windows permission, and can record a password if an app does not mark the field as one. Exclude sensitive apps.

Next: [Install on iPhone](install-on-iphone.md) or [Install on Android](install-on-android.md).
