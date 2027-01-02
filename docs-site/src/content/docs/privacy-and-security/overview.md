---
title: Overview
description: Security boundaries, risks Life does not block, and steps to take if a phone or computer is lost.
code:
  - docs/SECURITY.md
  - apps/server/src/agent-service-reads/assignment-power.ts
  - apps/server/src/core/restic.ts
  - apps/server/src/host/connector/oauth-store.ts
---

Life stores your memory locally on your computer and encrypts traffic between your computer and your phone. On macOS 26 or later and on Windows editions that support Encrypting File System (EFS), a new install encrypts Life's folder from the first launch. Existing installs can enable folder encryption once backups are verified (after your approval on a Mac). Otherwise, Life stores those files unencrypted on disk.

Agents run on your computer with your own user permissions unless you switch **Access for new agent work** to **Isolated**.

## What Life protects against

- **Relay eavesdropping**: Phone, web, and iPhone Live Activity traffic stays encrypted until it reaches your computer or paired phone.
- **Cloud storage reading backups**: When you enable backups, Life encrypts the data on your computer before writing it to your cloud folder.
- **Unknown senders running commands**: Work triggered by an unknown sender is restricted to reading your memory. The agent cannot use the shell, your files, or the web.
- **Duplicate sends**: Life sends an approved draft once and does not retry an unconfirmed send.

## What Life does not protect against

- **Unlocked computer or local malware**: Anyone using your unlocked computer, or malware running as your user, can read your memory, archives, and keys.
- **Unlocked phone**: Anyone using your unlocked phone can read your chats and approve drafts. If screen control is enabled, they can also operate your computer.
- **Prompt injection in full-access work**: Malicious text that reaches an agent with full access, through work you started or a connected assistant, can influence what that agent runs.
- **Misbehaving full-access agents or plugins**: Both run as your computer user and can read your files or use other apps. Switching **Access for new agent work** to **Isolated** runs supported OpenRouter agent turns in an OS sandbox with approved Life lookups only.
- **Your AI provider**: Your chosen provider receives the text and files Life sends to it.
- **Connected assistants**: Life treats an assistant you connect, such as ChatGPT or Claude, as you. It can read your memory and chats, approve drafts, change most settings, and start agents with full access to your computer. Deleting from memory and approving or turning on a plugin still require your confirmation in the Life app.

## If you lose your phone

1. On another paired device, open **Settings → Security → Connected apps** and remove the lost phone. Its access to Life ends immediately and any active screen control stops. Life deletes its notification tokens and stops sending it notifications; if the voice server is not running, Life deletes those tokens before sending its next notification.
2. Lock or erase the phone with Find My or Find My Device. Notifications already displayed on the screen remain visible until then.
3. Change your Mac password if you saved it on the phone.

## If you lose your computer

> **Warning:** Without folder encryption (or on a Mac before you delete the readable original), anyone who can read your computer's files can read your memory. Even with folder encryption enabled, programs running as your user can read the files, and on a Mac with FileVault off and automatic sign-in on, someone holding the whole disk may recover the key.

1. Sign Life out from your external accounts on another device: Google, each linked messaging network, your AI provider, and 1Password.
2. Restore your backup on a new computer using your recovery key. See [Back up and restore](../maintenance/back-up-and-restore.md).

## Next steps

- [What leaves your computer](what-leaves-your-computer.md): see every external service Life contacts and how to turn each one off
- [Storage and encryption](storage-and-encryption.md): inspect where Life stores files on your computer, phone, and backups
- [Agent limits and approvals](agent-limits-and-approvals.md): review what agents can run automatically and which actions require your approval
