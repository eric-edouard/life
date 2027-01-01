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

An agent can read your memory, search the web, write drafts and run programs on your computer without asking. It needs your approval to send a message through Life, unlock your Mac or sign in to a website.

## Access levels and Isolated mode

**Access for new agent work** in **Settings**, **AI usage**, **Agent AI** defaults to **Full Access**. Only a tap in a paired app can switch it to **Isolated** or back.

| Work | Access |
| --- | --- |
| **Full Access** (you started it, or it involves people you know) | Programs, files and apps, as your computer user |
| **Isolated** (supported OpenRouter models through Pi) | Fresh OS-sandboxed worker (Seatbelt on Mac, AppContainer on Windows), private workspace and approved Life lookups only; no ordinary agent tool routes, delegation, command plugins or arbitrary files |
| An unknown sender started it, another Life asked, or a reminder needs a check | Read only: your memory. No shell, files, web or delegated tool requests |

Work you start keeps full access unless **Isolated** is on. In **Isolated**, Life keeps the provider key outside Pi behind a turn-bound loopback endpoint, and incompatible work waits for a compatible selection or an explicit return to **Full Access**. Previously started work can continue on this or another computer and must be stopped separately; a local **Stop** cannot confirm remote exit. For work Life starts itself, the level depends on the matter, on who wrote and on your standing instructions. A message from a stranger can limit that work to reading.

## What Life blocks

Before each tool call, Life checks what that agent may do. A background agent cannot:

- send a message or email through Life without your approval (except a recurring task sending a plain text message on its schedule into one specific chat under a time-limited **Send on schedule without asking** rule you granted, which **Always ask before sending** overrides)
- change the rules for when Life sends on your request, or your **Approvals** preference
- pair or remove a device, or enable a plugin

Ask Life can also send a message and remove a paired app when you ask it to. It cannot pair a device.

## What an agent can change on your words

An agent you gave work through Ask Life can change your to-dos, settings, memory, people, preferences and chat marks, and start or stop other agents. For each change it must quote your exact words from that work, and Life holds the change if you sent newer words the agent has not read yet. Life refuses:

- a paraphrase, or words you gave other work
- text Life wrote, such as the goal on a card where you tapped **Start**
- a deletion based on an answer you only tapped or a pendant button press
- any of these changes on read-only work

Life checks that the words are yours. The agent decides whether they ask for that change. A broad request, such as "tidy my to-dos", lets it make many changes.

This check is not a sandbox. An agent with full access can still run a script that reads your files, or use another app to send.

## When an agent asks first

What you ask for is approved: an agent carries out each step your request needs, such as merging a change or refunding an order. It asks you first about steps your request doesn't cover. To be asked more or less often, edit **Approvals** in **Settings**, **Preferences**. See [Standing instructions](../agents-and-ai/standing-instructions.md).

The AI model judges this from your words, so it can misread a request. The approvals below are always enforced for Life's own actions.

## What needs your approval

| Action | Who can approve |
| --- | --- |
| Send a draft | You, in Life or through a connected assistant |
| Send a message you typed in Life, or edit a sent one | You, in the Life app only |
| Sign an agent in to a website | You, in the Life app only |
| Unlock the Mac, or run a command as administrator | You, on your phone only, with biometrics. Android can use the screen lock for one approval |
| Control the screen and clipboard | You, on your phone only |
| Install a plugin, turn it on, or let it act | You, in the Life app only, or on the computer's command line |
| Delete from memory | You, an agent quoting your request from Ask Life, or a connected assistant after you confirm its card in the Life app on your phone or Mac within 10 minutes. A line you told Life directly needs your phone |
| Go past a task's spending limit | You, on a card. A connected assistant can answer it |

If you tell Ask Life to send a message, that counts as approval. See [Approve and send a message](../messaging/approve-and-send-a-message.md).

## Limits

- Life treats a connected assistant, such as ChatGPT or Claude, as you. It can start agents with full access, approve drafts and change most settings (it cannot turn a plugin on or widen a plugin's allowed chats). For memory deletions, it can preview and ask, and you confirm the card in the Life app on your phone or Mac within 10 minutes. Life cannot check that you asked for its other actions. A malicious text in that chat could make the assistant do any of them.
- When Life asks for Face ID, it trusts the app's report that the check passed.
- When you sign an agent in to a website, Life keeps it on that site for up to 30 minutes. The site can still load content from other places. If you turned on **Stay signed in on your computer**, any agent with full access can read that site again later without asking until you sign out.
- If you saved your Mac password for unlocking, malware running as you could capture it at the next unlock.

Next: [Remote access and public links](remote-access-and-public-links.md).
