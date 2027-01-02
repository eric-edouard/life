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

A second Mac runs Life as a helper that sends photo details, photo descriptions, and on-screen text to your main computer without keeping a second copy of your memory. It can also let Life on your main computer find and read files on that Mac.

Your main computer can run macOS or Windows; the second computer must be a Mac.

## Connect a second Mac

1. On your main computer, open Life, click your computer (or the **L** menu), choose **Add a computer**, and click **Copy key**.
2. Install and open Life on the second Mac, then choose to connect to your main computer.
3. Click **Paste key**, confirm the name and address, and choose which sources to enable: **Photos**, **Remember the screen**, and **Files**. **Files** stays off until you turn it on.
4. Click **Connect**.
5. On the second Mac, grant **Full Disk Access** for Photos and Files, and **Screen Recording** for on-screen text.

## Use the Life app on the second Mac

The helper connection above only sends data. To read your Life, answer requests, and change settings from the second Mac too, pair its Life app (requires macOS 26.5 or later):

1. On your main computer, open Life, click the second Mac, and click **Copy app link**.
2. On the second Mac, open Life and click **Paste link**.
3. Check the address and click **Connect**.

> **Note:** The app link works once and expires after 5 minutes. Clicking **Disconnect** on the helper does not unpair the Life app. Remove the app separately in **Settings → Security → Connected apps**.

## What the second Mac sends

| Source | Sent to main computer | Stays on second Mac |
| --- | --- | --- |
| **Photos** | Metadata and text descriptions generated locally | Raw image files |
| **Remember the screen** | Text from non-excluded windows | Raw screenshots |
| **Files** | Output from commands run by your agents, up to whole files | Every file no command read |
| Status | Name, awake or sleeping state, switches, missing permissions | Everything else |

> **Note:** Turning on **Remember the screen** on the second Mac replaces screen capture on your main computer.

## Read files on the second Mac

With **Files** turned on, an agent on your main computer can run a shell command on the second Mac to find a file by name or content, read it, and copy it to your main computer. The second Mac must be awake and online.

- **Read-only sandbox**: macOS keeps the command read-only. It cannot change or delete a file, use the network, open or control an app, or use the Keychain service.
- **Time and disk limits**: A command stops after 30 minutes, or when the second Mac has less than 5 GB free.
- **Local opt-in only**: Only the second Mac can turn **Files** on. If you pause the helper on the second Mac, resuming from your main computer leaves **Files** off.

## Pause or disconnect

Open Life on the second Mac to pause sending, toggle **Photos**, **Remember the screen**, or **Files**, or click **Disconnect**. You can also revoke the second Mac on your phone in **Settings → Security → Connected apps**.

Anything your main computer already received stays in memory.

## Automatic updates

While **Updates** is on on your main computer, the second Mac updates itself automatically from Life's signed GitHub releases to match your main computer's version.

- **Check schedule**: Checks every minute for a new host version, and retries a failed update every 15 minutes or after wake.
- **Verification and version cap**: Verifies the release signature with Sparkle and refuses older versions. Even a manual **Check for Updates** from its menu checks only up to your main computer's version and never passes it.
- **Failure handling**: If an update fails three times, or the app is not writable by your user account, the second Mac stops retrying and asks locally.
- **Turning off updates**: Turning off **Updates** on your main computer stops automatic update checks on the second Mac.

## Privacy and security

- Reads: Non-excluded on-screen text, your Photos library, and, with **Files** on, any file on the second Mac, based on your switches.
- Stored: Pairing credentials and helper settings stay on the second Mac. Received text and descriptions are stored on your main computer. Command output is kept there in a temporary folder that macOS clears.
- Leaves your computer: Sent over an encrypted connection to your main computer's web address. **Photos** and **Remember the screen** never send raw photos or screenshots. With **Files** on, an agent can read any file, and what it reads goes to the AI provider you chose. While **Updates** is on on your main computer, the second Mac also contacts GitHub for the release matching your main computer's version.
- Who approves: You, by copying the single-use key on your main computer and pasting it on the second Mac. Updates follow your main computer's version automatically once you update there.
- Turn it off: Toggle the switches off, pause the helper, or click **Disconnect** on the second Mac.
- Limits: The helper can upload screen words, photo descriptions, photo details such as date, place, and people's names, command output while **Files** is on, and status, and cannot read your memory or control your main computer. The Life app, paired with its own link, can.

## Next steps

- [Device roles and permissions](../how-its-built/devices/one-life-many-devices.md): see how Life separates helper permissions from paired app access
- [Connect ChatGPT or Claude](connect-chatgpt-or-claude.md): connect an external AI assistant to your Life
