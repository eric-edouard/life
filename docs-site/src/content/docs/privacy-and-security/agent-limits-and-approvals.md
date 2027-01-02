---
title: Agent limits and approvals
description: What agents can run automatically, what Life blocks, and which actions require approval.
code:
  - docs/SECURITY.md
  - apps/server/src/agent-service-reads/assignment-power.ts
  - apps/server/src/agent-service/runtimes/isolated-access.ts
  - apps/server/src/agent-service/registered-agent-tools/isolated-tools.ts
  - apps/server/src/agent-service/runtimes/tool-guard.ts
  - apps/server/src/agent-service/runtimes/send-guard-hook.ts
  - apps/server/src/agent-service/registered-agent-tools/turn-refusal.ts
  - apps/server/src/agent-service/owner-requests/spending-stop.ts
  - apps/server/src/host/owner-requests/send-on-his-ask.ts
  - apps/server/src/memory/matters/approvals-preference.ts
  - prompts/approvals-preference.v1.md
---

By default, an agent can read your memory, search the web, draft messages, and run programs on your computer without asking. Sending a message through Life, unlocking your Mac, or signing in to a website requires your approval.

## Access levels and Isolated mode

**Access for new agent work** in **Settings → AI usage → Agent AI** defaults to **Full Access**. Only a tap in a paired app can switch it to **Isolated** or back.

| Work | Access |
| --- | --- |
| **Full Access** (work you started, or work involving people you know) | Programs, files, and apps, running as your computer user |
| **Isolated** (supported OpenRouter models through Pi) | Fresh OS-sandboxed worker (Seatbelt on Mac, AppContainer on Windows), private workspace, and approved Life lookups only; no ordinary agent tool routes, delegation, command plugins, or arbitrary files |
| Work started by an unknown sender, another Life, or a reminder check | Read only: your memory. No shell, files, web, or delegated tool requests |

Work you start keeps full access unless **Isolated** is enabled. In **Isolated** mode, Life keeps the provider key outside Pi behind a turn-bound loopback endpoint, and incompatible work waits for a compatible model selection or an explicit switch back to **Full Access**. Previously started work can continue running on this or another computer and must be stopped separately; a local **Stop** cannot confirm remote exit.

For work Life starts automatically, the access level depends on the matter, who wrote, and your standing instructions. A message from an unknown sender can restrict that work to read-only access.

## What Life blocks

Before every tool call, Life verifies what that agent is allowed to do. A background agent cannot:

- Send a message or email through Life without your approval (except a recurring task sending a plain text message on its schedule into one specific chat under a time-limited **Send on schedule without asking** rule you granted, which **Always ask before sending** overrides).
- Change the rules governing when Life sends on your request, or edit your **Approvals** preference.
- Pair or remove a device, or enable a plugin.

Ask Life can send a message and remove a paired app when you ask it to, but it cannot pair a device.

## What an agent can change on your words

An agent assigned work through Ask Life can change your to-dos, settings, memory, people, preferences, and chat marks, and can start or stop other agents. For each change, the agent must quote your exact words from that work, and Life holds the change if you sent newer words the agent has not read yet.

Life refuses:

- A paraphrase, or words you gave to a different piece of work
- Text written by Life, such as the goal on a card where you tapped **Start**
- A deletion based on a tapped answer or a pendant button press
- Any of these changes during read-only work

Life verifies that the quoted words are yours; the agent decides whether those words ask for the change. A broad request such as "tidy my to-dos" allows it to make many changes.

> **Warning:** This word check is not a sandbox. An agent with full access can still run a script that reads your files or use another app to send messages.

## When an agent asks first

What you explicitly request is approved: an agent carries out each step required to fulfill your request, such as merging a change or refunding an order, and asks you first before taking steps your request does not cover. To adjust how often agents ask, edit **Approvals** in **Settings → Preferences**. See [Standing instructions](../agents-and-ai/standing-instructions.md).

Because the AI model judges scope from your words, it can misread a request. The approval rules below are always enforced in code for Life's own actions.

## What needs your approval

| Action | Who can approve |
| --- | --- |
| Send a draft | You, in Life or through a connected assistant |
| Send a message you typed in Life, or edit a sent one | You, in the Life app only |
| Sign an agent in to a website | You, in the Life app only |
| Unlock the Mac, or run a command as administrator | You, on your phone only, with biometrics (Android can use the screen lock for one approval) |
| Control the screen and clipboard | You, on your phone only |
| Install a plugin, turn it on, or let it act | You, in the Life app only, or on the computer's command line |
| Delete from memory | You, an agent quoting your request from Ask Life, or a connected assistant after you confirm its card in the Life app on your phone or Mac within 10 minutes; a line you told Life directly requires your phone |
| Go past a task's spending limit | You, on a card; a connected assistant can answer it |

Telling Ask Life to send a message counts as approval. See [Approve and send a message](../messaging/approve-and-send-a-message.md).

## Limits

- **Connected assistants**: Life treats a connected assistant, such as ChatGPT or Claude, as you. It can start agents with full access, approve drafts, and change most settings (it cannot turn a plugin on or widen a plugin's allowed chats). For memory deletions, it can preview and request a deletion, which you confirm on a card in the Life app on your phone or Mac within 10 minutes. Life cannot verify that you asked for its other actions, so malicious text in that chat could cause the assistant to run any of them.
- **Biometric verification**: When Life requests Face ID, it trusts the app's report that the check passed.
- **Website sign-in**: When you sign an agent in to a website, Life keeps it on that site for up to 30 minutes, though the site can still load content from other domains. If you enabled **Stay signed in on your computer**, any agent with full access can read that site again later without asking until you sign out.
- **Saved Mac password**: If you saved your Mac password for unlocking, malware running as your user could capture it at the next unlock.

## Next steps

- [Remote access and public links](remote-access-and-public-links.md): see what connected apps, assistants, and published links can access
- [Standing instructions](../agents-and-ai/standing-instructions.md): adjust how often agents ask before acting
- [Approve and send a message](../messaging/approve-and-send-a-message.md): review how Life confirms and sends outgoing drafts
