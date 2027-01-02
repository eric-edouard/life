---
title: Troubleshooting
description: Diagnose offline status, stuck helpers, missing data and pairing errors.
code:
  - apps/server/src/host/health/**
  - apps/server/src/host/processes/supervised.ts
  - apps/server/src/host/connector/oauth.ts
  - apps/mac/Sources/LifeApp/MenuBar.swift
  - apps/mac/Sources/LifeAppCore/Supervisor.swift
  - apps/server/src/host/windows/tray.ps1
  - apps/ios/Kit/Sources/LifeSettingsMeta/Settings/SettingsAlert.swift
---

Most issues stem from a sleeping computer, a revoked OS permission, a helper that keeps crashing, or an expired pairing code. Check your computer's status in **Settings → Computer** first.

## Phone says "Not connected"

Check these causes in order:

1. **Computer is asleep or off**: wake it. To keep it reachable, open **Settings → Computer → Computer sleep** and choose **Never**. At 10% battery or less it can still sleep until it has power or more than 20%, and it can also sleep while reporting that it is too hot.
2. **Life was quit on Windows**: quitting from the system tray stops everything, including messaging connections. Reopen Life.
3. **Connections are off**: check **Other apps can connect** (**App connections** on Android) in **Settings → Computer → Connection and setup → Connection**.
4. **The phone was removed**: generate a new QR code on your computer and pair again. Data already kept on the phone stays until you tap Forget or pair again.

## A helper is stuck or red

Life restarts stopped helpers with delays growing from 5 seconds to 5 minutes. After 5 crashes in a row, Life flags the helper in the menu and keeps retrying.

- **Check Settings on your phone**: **Settings** lists problems that stop Life from working, each with its fix. When a missing permission, sign-in or setup step blocks an action (such as asking Life, sending a draft, dictating, adding an event or to-do, or viewing your screen), Life opens the matching step and returns to your work after you finish it.
- **Restart or retry from the menu**: if Life's menu says **Life isn't responding**, choose **Restart Life**. Otherwise, open Life's menu on your computer and retry the failed item, or quit and reopen Life.
- **Check free disk space**: low disk space causes speech models, backups and updates to fail.

## Missing messages, notes or screen words

| Symptom | What to check |
| --- | --- |
| Missing Apple Messages, Mail, Notes, Photos or Contacts (Mac) | Re-grant **Full Disk Access** in macOS System Settings after OS updates |
| Source is on, nothing appears in memory | Open **Settings → Privacy → Data sources** and set the source to **In memory** |
| Screen viewer works, taps do nothing (Mac) | Grant **Accessibility** to Life in macOS System Settings |
| Cannot click a window remotely (Windows) | Windows blocks remote input into administrator windows; use them at the PC |
| Background memory work paused | Check **Settings → AI usage** for subscription reserve or **Spending limit** |

## Pairing or install errors

- **Code rejected**: QR and 6-character codes expire after 5 minutes or too many wrong tries. Generate a fresh code.
- **Android blocks `Life.apk`**: allow installs from your browser or file manager. On Samsung phones, turn off Auto Blocker during install, then turn it back on.

## Next steps

- [Settings](settings.md): reference for every setting area and computer sleep option
- [Updates](updates.md): check for fixes or manage automatic update checks
- [Back up and restore](back-up-and-restore.md): verify backups or restore from a snapshot
