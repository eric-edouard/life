---
title: Approve and send a message
description: Review, approve, schedule, and send message drafts, handle send failures, and control direct sends.
code:
  - apps/server/src/memory/needs-owner/answer-submitted-request.ts
  - apps/server/src/memory/owner-requests/owner-request-send.ts
  - apps/server/src/memory/owner-requests/draft-send.ts
  - apps/server/src/memory/owner-requests/send-outcome.ts
  - apps/server/src/memory/owner-requests/send-files.ts
  - apps/server/src/host/owner-requests/send-on-his-ask.ts
  - apps/server/src/host/owner-requests/scheduled-sends.ts
  - apps/server/src/agent-service/runtimes/tool-guard.ts
  - apps/ios/Life/Items/DraftCard.swift
  - apps/ios/Life/Items/DraftAnswerBar.swift
---

Life writes a message draft for a single chat or email thread and waits for you to approve the exact version on your screen. Once you approve it, Life sends it once.

## Review and send a draft

1. Open the draft in its chat or from its notification.
2. Check the recipient and the text. Tap the pencil to edit it, the sparkle to ask Life for a change, or the trash to discard it.
3. Tap **Send**.

While a chat draft is waiting, the message field still sends your own message and removes the waiting draft once yours sends. Tapping the pencil or sparkle switches the field into draft-editing mode, where nothing you type goes directly to the person.

## Schedule a send

A draft can include a future send time up to 365 days ahead. Scheduling is not available for edits to sent messages, drafts with files to review, or emails with people in Cc under direct send.

Approving a timed draft schedules it instead of sending it right away. In the Life app, you can edit the text (which keeps the schedule), cancel the schedule, or send it now.

Life sends a scheduled draft once within 2 hours of the set time. Before sending, it checks that no one wrote in the chat since approval and re-checks **Always ask before sending** when scheduled by Ask Life. If your computer is off or asleep past that 2-hour window, or if sending fails, Life does not retry; it reopens the draft and notifies you once. A successful scheduled send is silent.

## Send outcomes

<!-- visual: send-cases -->

1. **Nothing changed**: Life sends the message to the network once and shows what the network confirmed.
2. **Someone wrote after Life wrote the draft**: Life does not send. It shows the new message with **Update draft** and **Send anyway**. Life skips this check when you wrote the text yourself, or when you send from the chat itself on your phone.
3. **The message could not leave**: Life shows the reason and **Try again**. If a message has several parts, some parts can leave while others fail.
4. **The network did not confirm**: Life shows that the message may have gone and does not send again, because retrying could create a duplicate. Check in the messaging app.

## Send without a second approval

- **Direct send from Ask Life**: If you tell Ask Life to send a message, it can send without showing you the draft first. For one person, Life must be certain who they are; for a group, it sends to the group chat it selected. An edit to a sent message, an email with people in Cc, or a request with files to review always waits for your approval.
- **Scheduled send on a matter**: A recurring task on a matter can send a plain-text message on its own schedule into one specific chat you allowed, when you grant it a **Send on schedule without asking** rule (up to 365 days) in Ask Life. Code enforces the matter, chat, plain-text limit, and deadline check, and **Always ask before sending** overrides it. Sent messages appear in your thread with **Undo** and one quiet notification.

> **Note:** To stop direct sends, tell Life: "Always ask before sending." An assistant you connected can still approve a draft in your name.

## Privacy and security

- Reads: The conversation the draft belongs to, and any files attached to the draft.
- Stored: The draft, your answer, and the result are stored on your computer. Attached files can stay there for up to 7 days after a failed send, and in backups.
- Leaves your computer: The approved message goes to its network, through a connection on your computer, Messages, Gmail, or Mail. When Life writes or changes a draft, your AI provider receives the text it uses.
- Who approves: You, in Life or through an assistant you connected, such as ChatGPT or Claude. That assistant can report your answer or ask for a direct send, and Life trusts it. When you ask for a direct send, the AI decides whether your words were a request to send.
- Turn it off: Turn off **Draft replies** in **Settings → Automation → Agents and apps** to stop drafts you did not ask for.
- Limits: An agent with full access runs programs as your computer user. Life does not give it a send tool, but cannot stop it from sending through another app. Life can also miss a message that arrived a few seconds before you tapped **Send**.

## Next steps

- [Draft approval and sending](../how-its-built/agents/approve-and-send.md): how Life enforces approval, checks for new messages, and records send outcomes
- [Agent limits and approvals](../privacy-and-security/agent-limits-and-approvals.md): what registered agents and connected assistants can and cannot do
- [How Life works](../reference/how-it-works.md): trace each step of a send from draft to delivery
