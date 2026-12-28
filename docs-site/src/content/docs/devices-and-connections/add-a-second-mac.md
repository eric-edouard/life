---
title: Add a second Mac
description: Connect a second Mac to send photo details, photo descriptions and on-screen text to your main computer.
code:
  - apps/mac/Sources/LifeApp/HelperUpdates.swift
  - apps/server/src/host/http/satellite-routes.ts
  - apps/server/src/host/watcher/satellite-runner.ts
  - apps/server/src/host/connector/oauth.ts
---

A second Mac runs Life as a helper that sends photo details, photo descriptions and on-screen words to your main computer without keeping a second copy of your memory. Your main computer can be Mac or Windows; the second computer must be a Mac.

## Connect a second Mac

1. On your main computer, open Life, click your computer (or the **L** menu), and choose **Add a computer**, then **Copy key**.
2. Install and open Life on the second Mac and choose to connect to your main computer.
3. Click **Paste key**, confirm the name and address, and choose **Photos** and **Remember the screen**.
4. Click **Connect**.
5. Grant **Full Disk Access** for Photos and **Screen Recording** for words on screen on the second Mac.

## What it sends

| Source | Sent to main computer | Stays on second Mac |
| --- | --- | --- |
| **Photos** | Metadata and text descriptions generated locally | Raw image files |
| **Remember the screen** | Text from non-excluded windows | Raw screenshots |
| Status | Name, awake or sleeping state, switches, missing permissions | Everything else |

Turning on **Remember the screen** on the second Mac replaces screen capture on your main computer.

## Pause or disconnect

Open Life on the second Mac to pause sending, toggle **Photos** or **Remember the screen**, or click **Disconnect**. You can also revoke it in **Settings**, **Security**, **Connected apps** on your phone. What your main computer already received stays in memory.

## Updates

While **Updates** is on on your main computer, the second Mac updates itself to match your main computer's version from Life's signed GitHub releases, without a click. It checks every 15 minutes and after wake, verifies the signature with Sparkle and refuses older versions. If an update fails three times or the app is not writable by your user account, it stops retrying and asks on the second Mac. Turning off **Updates** on your main computer stops automatic update checks on the second Mac.

## Privacy and security

- Reads: Non-excluded on-screen text and your Photos library on the second Mac, based on your switches.
- Stored: Pairing credentials and helper settings stay on the second Mac. Received text and descriptions are stored on your main computer.
- Leaves your computer: Sent over an encrypted connection to your main computer's web address. Raw photos and screenshots do not leave the second Mac. While **Updates** is on on your main computer, the second Mac also contacts GitHub for the release matching your main computer's version.
- Who approves: You, by copying the single-use key on your main computer and pasting it on the second Mac. Updates follow your main computer's version automatically once you update there.
- Turn it off: Toggle the switches off, pause the helper or click **Disconnect** on the second Mac.
- Limits: The helper can upload screen words, photo descriptions, photo details such as date, place and people's names, and status, and cannot read your memory or control your main computer.

How it works: [Device roles and permissions](../how-its-built/devices/one-life-many-devices.md).

Next: [Connect ChatGPT or Claude](connect-chatgpt-or-claude.md).
