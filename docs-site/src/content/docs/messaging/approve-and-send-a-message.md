---
title: Approve and send a message
description: Reviewing, approving and sending message drafts, send failure cases and direct sends.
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

Life writes a draft for one chat or email thread. You approve the exact version on your screen. Life sends it once.

## Answer a draft

1. Open the draft in its chat or from its notification.
2. Check the recipient and the text. Tap the pencil to edit it, the sparkle to ask Life for a change, or the trash to discard it.
3. Tap **Send**.

While a chat draft waits, the message field still sends your own message and removes the waiting draft once yours sends. Tapping the pencil or sparkle switches the field into draft-editing mode, where nothing you type goes directly to the person.

## Schedule a send

A draft can have a future send time, up to 365 days ahead (not for edits to sent messages, drafts with files to review, or emails with people in Cc under direct send). Approving it schedules the send instead of sending right away. In the Life app, you can edit the text (which keeps it scheduled), cancel the schedule, or send it now.

Life sends a scheduled draft once within 2 hours of the set time, checking that no one wrote in the chat since approval and re-checking **Always ask before sending** when scheduled by Ask Life. If your computer is off or asleep past that 2-hour window, or sending fails, Life does not retry; it reopens the draft and notifies you once. A successful scheduled send is silent.

## Send outcomes

<!-- visual: send-cases -->

1. Nothing changed: Life sends the message to the network once and shows what the network confirmed.
2. Someone wrote after Life wrote the draft: Life does not send. It shows the new message with **Update draft** and **Send anyway**. Life skips this check when you wrote the text, or send from the chat itself on your phone.
3. The message could not leave: Life shows the reason and **Try again**. If a message has several parts, some can leave and others fail.
4. The network did not confirm: Life shows that the message may have gone. It does not send again, because that could create a duplicate. Check in the messaging app.

## Send without a second approval

If you tell Ask Life to send a message, it can send without showing you the draft first. For one person, Life must be certain who they are. For a group, it sends to the group chat it selected. An edit to a sent message, an email with people in Cc, or a request with files to review always waits for your approval.

A recurring task on a matter can also send a plain text message on its own schedule into one specific chat you allowed, when you grant it a **Send on schedule without asking** rule (up to 365 days) in Ask Life. Code enforces the matter, chat, plain-text limit and deadline check; **Always ask before sending** overrides it. Sent messages appear in your thread with **Undo** and one quiet notification.

To stop direct sends, tell Life: "Always ask before sending." An assistant you connected can still approve a draft in your name.

## Privacy and security

- Reads: The conversation the draft belongs to, and any files attached to the draft.
- Stored: The draft, your answer and the result are stored on your computer. Attached files can stay there for up to 7 days after a failed send, and in backups.
- Leaves your computer: The approved message goes to its network, through a connection on your computer, Messages, Gmail or Mail. When Life writes or changes a draft, your AI provider receives the text it uses.
- Who approves: You, in Life or through an assistant you connected, such as ChatGPT or Claude. That assistant can report your answer or ask for a direct send, and Life trusts it. When you ask for a direct send, the AI decides whether your words were a request to send.
- Turn it off: **Draft replies** in **Settings**, **Automation**, **Agents and apps** stops drafts you did not ask for.
- Limits: An agent with full access runs programs as your computer user. Life does not give it a send tool, but cannot stop it from sending through another app. Life can also miss a message that arrived a few seconds before you tapped Send.

How it works: [Draft approval and sending](../how-its-built/agents/approve-and-send.md).

Next: [Agent limits and approvals](../privacy-and-security/agent-limits-and-approvals.md), or [each step of a send](../reference/how-it-works.md).
