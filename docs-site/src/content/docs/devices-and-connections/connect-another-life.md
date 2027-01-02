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

You can link your Life to someone else's so their Life can ask yours questions, such as when you are free, without either computer running programs on the other. Manage links and sharing rules in **Settings → Privacy → Connected Lives**.

## Connect two Lives

1. On both computers, open **Settings → Computer → Connection and setup → Connection** and turn on **Other apps can connect** (**App connections** on Android).
2. One person opens **Settings → Privacy → Connected Lives** and taps **Invite someone** to generate a 5-minute code.
3. The other person opens **Settings → Privacy → Connected Lives**, taps **I have a code**, and enters it.

> **Tip:** You can also start from a person's page by tapping **Connect your Lives**. An invite expires after 5 minutes or 5 wrong tries.

## Limit what is shared

Open a person in **Settings → Privacy → Connected Lives** to configure how your Life responds:

| Setting | What happens |
| --- | --- |
| **Ask me first** | Default. Your Life drafts an answer and waits for your approval. |
| **Answer directly** | Your Life answers from memory without asking you first. |
| **Instructions** | Shown with **Answer directly**. Rules on what to share or hold back. |
| **History** | Shows questions and answers exchanged between both Lives. |

Every inbound question runs with these safeguards:

- **Read-only agent**: When their Life asks yours a question, your agent runs read-only, with no shell, file, or web access.
- **Rate limit**: Inbound questions are limited to 10 every 10 minutes.
- **Secret filtering**: Life removes labelled passwords and codes, card numbers, and IBANs it recognizes before an answer leaves.

> **Note:** Secret filtering relies on recognizable formats and labels. A short code without a label can still get through.

## Pause or disconnect

Open the person in **Settings → Privacy → Connected Lives**:

- **Pause**: Tap **Pause** to stop answering until you tap **Resume**.
- **Disconnect**: Tap **Disconnect** and confirm to stop questions both ways. Past answers stay with each person, and reconnecting requires a new invite.

## Privacy and security

- Reads: Your memory, to answer questions from the connected Life.
- Stored: The link, its rules, and its history are stored on your computer and left out of backups. Copies of questions and answers in your Life conversation or in agents' work can still be backed up.
- Leaves your computer: Questions and answers are sent end-to-end encrypted over the private link. Your AI provider also receives text used to draft answers.
- Who approves: You approve the link. With **Ask me first**, you approve each answer. With **Answer directly**, the AI decides within your instructions.
- Turn it off: Tap **Pause** or **Disconnect** in **Settings → Privacy → Connected Lives**.
- Limits: With **Answer directly**, the AI can share details you did not expect, and filtering can miss secrets written in an unusual way.

## Next steps

- [Connected Lives](../how-its-built/devices/two-lives.md): see how the private peer link and question exchange work
- [Install a plugin](install-a-plugin.md): extend Life with local data sources, tools, and actions
