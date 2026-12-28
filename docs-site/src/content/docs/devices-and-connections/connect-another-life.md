---
title: Connect another Life
description: Connect your Life to another person's Life, set sharing rules and disconnect.
code:
  - apps/server/src/host/connector/peer-*.ts
  - apps/server/src/agent-service/peer-inbox.ts
  - apps/server/src/host/commands/peer-command.ts
  - apps/ios/Life/ConnectedLives/*.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/lives/*.kt
---

You can link your Life to someone else's so their Life can ask yours questions, such as when you are free, without either computer running programs on the other. Manage links in **Settings**, **Privacy**, **Connected Lives**.

## Connect two Lives

1. Turn on **Other apps can connect** (**App connections** on Android) in **Settings**, **Computer**, **Connection and setup**, **Connection** on both computers.
2. One person opens **Settings**, **Privacy**, **Connected Lives** and taps **Invite someone** for a 5-minute code.
3. The other opens **Settings**, **Privacy**, **Connected Lives**, taps **I have a code** and enters it.

You can also start from a person's page with **Connect your Lives**. An invite expires after 5 minutes or 5 wrong tries.

## Limit what is shared

Open a person in **Settings**, **Privacy**, **Connected Lives**:

| Setting | What happens |
| --- | --- |
| **Ask me first** | Default. Your Life drafts an answer and waits for your approval. |
| **Answer directly** | Your Life answers from memory without asking you first. |
| **Instructions** | Shown with **Answer directly**. Rules on what to share or hold back. |
| **History** | Shows questions and answers exchanged between both Lives. |

Life removes labelled passwords and codes, card numbers and IBANs it recognizes before an answer leaves. A short code without a label can get through. When their Life asks yours, your agent runs read-only: no shell, files or web. Inbound questions are limited to 10 every 10 minutes.

## Pause or disconnect

Tap **Pause** to stop answering until you tap **Resume**. Tap **Disconnect** and confirm to stop questions both ways. Past answers stay with each person; reconnecting needs a new invite.

## Privacy and security

- Reads: Your memory, to answer questions from the connected Life.
- Stored: The link, its rules and its history are stored on your computer and left out of backups. Copies of questions and answers in your Life conversation or in agents' work can still be backed up.
- Leaves your computer: Questions and answers are sent end-to-end encrypted over the private link. Your AI provider also receives text used to draft answers.
- Who approves: You approve the link. With **Ask me first**, you approve each answer. With **Answer directly**, the AI decides within your instructions.
- Turn it off: Tap **Pause** or **Disconnect** in **Settings**, **Privacy**, **Connected Lives**.
- Limits: With **Answer directly**, the AI can share details you did not expect, and filtering can miss secrets written in an unusual way.

How it works: [Connected Lives](../how-its-built/devices/two-lives.md).

Next: [Install a plugin](install-a-plugin.md).
