---
title: Overview
description: Security boundaries, risks Life does not block, and steps to take if a phone or computer is lost.
code:
  - docs/SECURITY.md
  - apps/server/src/agent-service-reads/assignment-power.ts
  - apps/server/src/core/restic.ts
  - apps/server/src/host/connector/oauth-store.ts
---

Life keeps your memory on your computer and encrypts traffic between your computer and your phone. A new install encrypts Life's folder from the first start, on macOS 26 or later and with Windows EFS on supported Windows editions. An existing install can encrypt it once backups are verified, after your approval on a Mac. Otherwise Life does not encrypt those files. Agents run on your computer with your own access unless you switch **Access for new agent work** to **Isolated**.

## What Life protects against

- A relay reading your traffic. Phone, web and iPhone Live Activity traffic is encrypted until it reaches your computer or phone.
- Your cloud storage reading your backups. If you turn on backup, Life encrypts it on your computer first.
- An unknown sender starting work on your computer. An agent on that work can only read your memory. It cannot use the shell, your files or the web.
- Duplicate sends. Life sends an approved draft once and does not repeat an unconfirmed send.

## What Life does not protect against

- Someone using your unlocked computer, or malware running as you. Your memory, archives and keys are readable files.
- Someone using your unlocked phone. They can read your chats and approve drafts. If screen control is on, they can also use your computer.
- A malicious text that reaches an agent with full access, through work you started or an assistant you connected.
- An agent with full access or a plugin that misbehaves. Both run as your computer user and can read your files and use other apps. Switching **Access for new agent work** to **Isolated** runs supported OpenRouter agent turns in an OS sandbox with approved Life lookups only.
- Your AI provider. It receives the text and files Life sends it.
- An assistant you connect, such as ChatGPT or Claude. Life treats it as you: it can read your memory and chats, approve drafts, change most settings and start agents with full access to your computer. Deleting from memory and approving or turning on a plugin need you in the Life app.

## If you lose your phone

1. On another paired device, open **Settings**, **Security**, **Connected apps** and remove the phone. Its access to Life ends, and any screen control stops. Life deletes its notification tokens and stops sending it notifications. If the voice server is not running, Life deletes them before it sends its next notification.
2. Lock or erase it with Find My or Find My Device. Notifications already shown on it stay until then.
3. Change your Mac password if you saved it on the phone.

## If you lose your computer

Without folder encryption (or on Mac before you delete the readable original), anyone who can read your computer's files can see your memory. Even with folder encryption on, programs running as your computer user can read them, and on a Mac with FileVault off and automatic sign-in on, someone holding the whole disk may recover the key.

1. Sign Life out from other devices: Google, each messaging network, your AI provider and 1Password.
2. Restore your backup on a new computer with your recovery key. See [Back up and restore](../maintenance/back-up-and-restore.md).

Next: [What leaves your computer](what-leaves-your-computer.md).
