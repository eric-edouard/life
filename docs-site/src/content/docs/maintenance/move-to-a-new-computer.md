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

You can move Life between Macs, between Windows PCs, or across platforms using your encrypted cloud backup and recovery key.

With the old computer available, Life parks it first and carries over your web address, non-phone connected assistants and OpenRouter key. Without the old computer, you restore from your latest backup and reconnect your accounts manually.

## Move with the old computer

1. Confirm encrypted backup is set up in **Settings → Computer → Backup** and that you have your recovery key.
2. On the old computer, start the move in Life (or run `bun life move prepare`). Life stops messaging bridges and background work, runs a fresh memory and voice backup, writes an encrypted handoff snapshot, and parks the old computer so two copies do not run at once.
3. Wait for your cloud folder to finish syncing to the new computer.
4. Install Life on the new computer, restore from your backup folder, and enter your recovery key. Your paired phone shows that Life is moving until it connects to the new computer.
5. Reconnect each service in the checklist Life shows (only the services you used appear, such as your phone, messaging networks, Google, 1Password, your AI account and Mac permissions). Most lines include a button that opens the right page and show a tick once working.
6. Click **Finish later** if you want to pause. The checklist stays under **Finish setup** until everything Life knows you used is connected and you click **Done**.

A few checklist items need extra steps or work slightly differently:

- **Phone-only reconnects**: Reconnect 1Password and connected Lives in **Settings** on your phone.
- **Plugin keys**: Re-add plugin keys in Terminal with `bun life plugin secret set`. For plugins you left on, a tick means their keys are saved and the plugin starts (Life cannot test the keys themselves).
- **Missing or uncertain items**: If something did not transfer, or Life cannot verify it, that checklist line says so.

> **Note:** The handoff snapshot lets the new computer reclaim your web address, non-phone connected assistants and OpenRouter key. If you cancel the move, you can resume Life on the old computer.

## Move without the old computer

1. Install Life on the new computer and wait for your cloud backup folder to finish syncing.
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

## Next steps

- [Updates](updates.md): check, approve or disable computer, phone and agent updates
- [Back up and restore](back-up-and-restore.md): configure nightly backups and manage your recovery key
- [Encrypted backup and computer move](../how-its-built/privacy/backup-and-move.md): technical details on handoff snapshots and encryption
