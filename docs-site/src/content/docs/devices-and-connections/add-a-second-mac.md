---
title: Add a second Mac
description: Connect a second Mac to send photo details, photo descriptions and on-screen text to your main computer, and to let Life read its files.
code:
  - apps/mac/Sources/LifeApp/HelperUpdates.swift
  - apps/server/src/host/http/satellite-routes.ts
  - apps/server/src/host/watcher/satellite-runner.ts
  - apps/server/src/host/watcher/satellite-files.ts
  - apps/server/src/host/connector/second-mac.ts
  - apps/server/src/host/connector/oauth.ts
---

A second Mac runs Life as a helper that sends photo details, photo descriptions and on-screen words to your main computer without keeping a second copy of your memory. It can also let Life on your main computer find and read the files on that Mac. Your main computer can be Mac or Windows; the second computer must be a Mac.

## Connect a second Mac

1. On your main computer, open Life, click your computer (or the **L** menu), and choose **Add a computer**, then **Copy key**.
2. Install and open Life on the second Mac and choose to connect to your main computer.
3. Click **Paste key**, confirm the name and address, and choose **Photos**, **Remember the screen** and **Files**. **Files** is off until you turn it on.
4. Click **Connect**.
5. Grant **Full Disk Access** for Photos and Files, and **Screen Recording** for words on screen on the second Mac.

## Use the Life app on the second Mac

The connection above only sends. To read your Life on that Mac too, pair its app:

1. On your main computer, open Life and click the second Mac, then **Copy app link**.
2. On the second Mac, open Life and click **Paste link** (macOS 26.5 or later).
3. Check the address and click **Connect**.

The link works once, for 5 minutes. It lets that Mac read your Life, answer for you and change settings. **Disconnect** does not end it: remove the app in **Settings**, **Security**, **Connected apps**.

## What it sends

| Source | Sent to main computer | Stays on second Mac |
| --- | --- | --- |
| **Photos** | Metadata and text descriptions generated locally | Raw image files |
| **Remember the screen** | Text from non-excluded windows | Raw screenshots |
| **Files** | What a command run by one of your agents prints, up to whole files | Every file no command read |
| Status | Name, awake or sleeping state, switches, missing permissions | Everything else |

Turning on **Remember the screen** on the second Mac replaces screen capture on your main computer.

## Files

With **Files** on, an agent on your main computer can run a shell command on the second Mac to find a file by name or content, read it and copy it to your main computer. The second Mac must be awake and online.

macOS keeps the command read-only. It cannot change or delete a file, use the network, open or control an app, or use the Keychain service. It stops after 30 minutes, or when the second Mac has less than 5 GB free.

Only the second Mac can turn **Files** on. If you pause there, resuming from your main computer leaves **Files** off.

## Pause or disconnect

Open Life on the second Mac to pause sending, toggle **Photos**, **Remember the screen** or **Files**, or click **Disconnect**. You can also revoke it in **Settings**, **Security**, **Connected apps** on your phone. What your main computer already received stays in memory.

## Updates

While **Updates** is on on your main computer, the second Mac updates itself to match your main computer's version from Life's signed GitHub releases, without a click. It checks every minute for a new host version and retries a failed update every 15 minutes or after wake, verifies the signature with Sparkle and refuses older versions. Even a manual **Check for Updates** from its menu checks only up to your main computer's version and never passes it. If an update fails three times or the app is not writable by your user account, it stops retrying and asks on the second Mac. Turning off **Updates** on your main computer stops automatic update checks on the second Mac.

## Privacy and security

- Reads: Non-excluded on-screen text, your Photos library and, with **Files** on, any file on the second Mac, based on your switches.
- Stored: Pairing credentials and helper settings stay on the second Mac. Received text and descriptions are stored on your main computer. Command output is kept there in a temporary folder that macOS clears.
- Leaves your computer: Sent over an encrypted connection to your main computer's web address. **Photos** and **Remember the screen** never send raw photos or screenshots. With **Files** on, an agent can read any file, and what it reads goes to the AI provider you chose. While **Updates** is on on your main computer, the second Mac also contacts GitHub for the release matching your main computer's version.
- Who approves: You, by copying the single-use key on your main computer and pasting it on the second Mac. Updates follow your main computer's version automatically once you update there.
- Turn it off: Toggle the switches off, pause the helper or click **Disconnect** on the second Mac.
- Limits: The helper can upload screen words, photo descriptions, photo details such as date, place and people's names, command output while **Files** is on, and status, and cannot read your memory or control your main computer. The Life app, paired with its own link, can.

How it works: [Device roles and permissions](../how-its-built/devices/one-life-many-devices.md).

Next: [Connect ChatGPT or Claude](connect-chatgpt-or-claude.md).
