---
title: Updates
description: How computer, phone and agent updates are checked, approved and disabled.
---

Life checks GitHub for new releases automatically and lets you approve computer updates from your computer or paired phone. Turn off checks in **Settings**, **Computer**, **Updates**.

## Computer updates

- Mac: keep Life in `Applications` so updates can install. Life downloads signed updates and installs them after you approve.
- Windows: update packages are verified over an encrypted connection against a checksum, though the Windows installer is not code-signed yet.

Before an update changes stored data, Life saves a copy on your computer. If the change fails, Life goes back to the copy, or asks you on your phone or computer to retry or skip it. On a Mac, Life cannot go back to the previous app version by itself.

## Phone and agent updates

- iPhone: updates arrive through TestFlight.
- Android: download and install the latest `Life.apk` from Life's release page.
- Agent programs: automatic updates for bundled agent programs are off by default. Turn on **Agent program updates** in **Settings**, **Computer** to enable them.

## Turn off update checks

Open **Settings**, **Computer**, **Updates** (called **Check for Life updates** on Android) and turn off update checks. This stops automatic checks and checks from your phone. On a Mac, **Check for Updates** in Life's menu still contacts GitHub when you choose it.

## Privacy and security

- Reads: App version, platform, and free disk space.
- Stored: Update status and temporary copies made before a data change on your computer (excluded from backups).
- Leaves your computer: Your IP address and update feed requests go to GitHub while checks are on.
- Who approves: You approve each computer update from your paired phone or Mac app. Ask Life can start a check for updates, also when a connected assistant asks in your name. It cannot approve the installation.
- Turn it off: Turn off **Updates** in **Settings**, **Computer**.
- Limits: Windows update packages are not code-signed yet. Turning off checks means you do not get security or compatibility fixes automatically.

Next: [Troubleshooting](troubleshooting.md).
