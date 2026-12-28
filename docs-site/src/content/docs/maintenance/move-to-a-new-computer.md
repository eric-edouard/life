---
title: Move to a new computer
description: Move Life to another computer using an encrypted backup, with or without the old computer.
code:
  - apps/server/src/host/backups/move*.ts
  - apps/server/src/host/commands/move-command.ts
  - apps/server/src/host/status/move-summary.ts
  - apps/mac/Sources/LifeApp/SetupSteps/MoveStep.swift
  - apps/ios/Life/Connection/HostMoveBanner.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/connection/HostMove*.kt
---

Move Life between Macs, between Windows PCs, or from one to the other using your encrypted cloud backup and recovery key. With the old computer available, Life parks it first and carries over your web address and connected assistants; without it, restore from backup and sign in again.

## Move with the old computer

1. Confirm encrypted backup is set up in **Settings**, **Computer**, **Backup** and you have your recovery key.
2. On the old computer, start the move in Life (or run `bun life move prepare`).
3. Life stops messaging bridges and background work, runs a fresh memory and voice backup, writes an encrypted handoff snapshot, and parks the old computer so two copies do not run at once.
4. Wait for your cloud folder to finish syncing to the new computer.
5. Install Life on the new computer, restore from your backup folder, and enter your recovery key. Your paired phone shows that Life is moving until it connects to the new computer.
6. Life then lists what is left to reconnect: only what you used, such as your phone, messaging networks, Google, 1Password, your AI account and Mac permissions. Most lines have a button that opens the right page. 1Password and connected Lives are reconnected in **Settings** on your phone, and plugin keys are added again in Terminal with `bun life plugin secret set`. A line gets a tick once it works here. For plugins you left on, that means the keys they had are saved here and the plugin starts: Life cannot test the keys themselves. If something did not come over, or Life cannot tell, the line says so.
7. Click **Finish later** to stop. The list stays under **Finish setup** until everything Life knows you used is connected and you click **Done**.

The handoff snapshot lets the new computer reclaim your web address, non-phone connected assistants and OpenRouter key. If you cancel, you can resume Life on the old computer.

## Move without the old computer

1. Install Life on the new computer and let your cloud backup folder finish syncing.
2. Restore from the backup folder with your recovery key and confirm taking over from the old computer.
3. If the old computer was lost, sign Life out of Google, messaging networks, your AI provider and 1Password from another device.
4. Pair your phone and reconnect your AI account, messaging networks and services.

## Privacy and security

- Reads: Memory, archive, voice data, settings, and (during a planned move) your web address transfer voucher, non-phone assistant tokens, OpenRouter key, and which services you used.
- Stored: Encrypted backup and move-handoff snapshots in your cloud folder.
- Leaves your computer: Encrypted backup blocks go to your cloud storage provider; only your recovery key opens them.
- Who approves: You start the move on the old computer and enter your recovery key on the new one.
- Turn it off: Resume the old computer to cancel a planned move, or delete the backup folder after moving.
- Limits: The encrypted handoff snapshot holds your web address voucher, non-phone assistant tokens, OpenRouter key and the names of services you used, and can stay in your backup folder after the move.

How it works: [Encrypted backup and computer move](../how-its-built/privacy/backup-and-move.md).

Next: [Updates](updates.md).
