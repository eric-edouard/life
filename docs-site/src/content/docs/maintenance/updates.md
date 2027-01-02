---
title: Updates
description: How computer, phone and agent updates are checked, approved and disabled.
code:
  - apps/server/src/host/updates/**
  - apps/mac/Sources/LifeApp/HelperUpdates.swift
  - apps/mac/Sources/LifeApp/MacUpdates.swift
  - apps/mac/Sources/LifeApp/AheadDownload.swift
  - apps/server/src/host/windows/update.ts
  - apps/server/src/host/health/update-checks-policy.ts
  - apps/server/src/host/status/android-version.ts
  - apps/android/app/src/main/kotlin/com/ericedouard/life/update/**
  - apps/mac/Sources/LifeRecovery/**
---

Life checks GitHub for new releases automatically and lets you approve computer updates from your computer or paired phone. You can turn off checks anytime in **Settings → Computer → Updates**.

## Computer updates

- **Mac**: keep Life in `Applications` so updates can install. Life downloads signed updates and installs them after you approve. A Mac on the previous public release downloads only what changed since that release, falling back to the full package if needed. A paired second Mac updates itself to match your main computer's version while **Updates** is on there.
- **Windows**: Life verifies update packages over an encrypted connection against a checksum, though the Windows installer is not code-signed yet.

### Download updates ahead

Turn on **Download updates ahead** in **Settings → Computer → Updates** to speed up installation (off by default). Your computer downloads and verifies each new version as soon as it finds it, without installing until you choose **Update**. Downloads wait while your computer is on a limited network, such as a phone's hotspot.

### Data safety during updates

Before an update changes stored data, Life saves a copy on your computer. If the change fails, Life restores the copy, or asks you on your phone or computer to retry or skip it.

> **Note:** On a Mac, Life cannot roll back to the previous app version by itself.

## Phone and agent updates

- **iPhone**: updates arrive through TestFlight.
- **Android**: when a newer version is out, Life on your phone displays a button that downloads the new `Life.apk`. You can also download it from Life's release page and install it.
- **Agent programs**: automatic updates for bundled agent programs are off by default. Turn on **Agent program updates** in **Settings → Computer** to enable them.

## Turn off update checks

Open **Settings → Computer → Updates** and turn off update checks. This stops automatic checks and checks triggered from your phone. On a Mac, choosing **Check for Updates** in Life's menu still contacts GitHub.

## Privacy and security

- Reads: App version, platform, and free disk space.
- Stored: Update status, a version downloaded ahead, and temporary copies made before a data change on your computer (excluded from backups).
- Leaves your computer: Your IP address and update feed requests go to GitHub while checks are on. So does the download, after you approve it, or before if **Download updates ahead** is on.
- Who approves: You approve each computer update from your paired phone or Mac app. Ask Life can start a check for updates, also when a connected assistant asks in your name. It cannot approve the installation.
- Turn it off: Turn off **Updates** in **Settings → Computer**.
- Limits: Windows update packages are not code-signed yet. Turning off checks means you do not get security or compatibility fixes automatically.

## Next steps

- [Troubleshooting](troubleshooting.md): fix failed updates, stuck helpers and connection issues
- [Settings](settings.md): review all computer and agent update settings
- [Back up and restore](back-up-and-restore.md): keep nightly encrypted backups before major changes
