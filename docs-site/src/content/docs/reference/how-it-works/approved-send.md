---
title: "Draft approval and sending"
description: "Sends one draft into one chat after the owner or a connected assistant approves the exact version shown, once, and never repeats it."
code:
  - apps/ios/Life/Items/DraftAnswerBar.swift
  - apps/ios/Life/Items/DraftCard.swift
  - apps/ios/LifeUI/Chat/ChatFormattedText.swift
  - apps/ios/LifeWire/Sources/LifeWire/Cards/DraftBarState.swift
  - apps/server/src/agent-service/main-session/main-session-turn-state.ts
  - apps/server/src/agent-service/runtimes/tool-guard.ts
  - apps/server/src/agent-service/wakes/agent-service-polls.ts
  - apps/server/src/core/settings.ts
  - apps/server/src/host/http/tools/owner-request-tools.ts
  - apps/server/src/host/messaging/chat-page-drafts.ts
  - apps/server/src/host/owner-requests/answer-result.ts
  - apps/server/src/host/owner-requests/answer-undo.ts
  - apps/server/src/host/owner-requests/scheduled-sends.ts
  - apps/server/src/host/owner-requests/send-on-his-ask.ts
  - apps/server/src/memory/needs-owner/answer-submitted-request.ts
  - apps/server/src/memory/needs-owner/answered-himself.ts
  - apps/server/src/memory/needs-owner/hand-edit.ts
  - apps/server/src/memory/needs-owner/owner-request-revision.ts
  - apps/server/src/memory/needs-owner/submit-owner-request.ts
  - apps/server/src/memory/owner-requests/draft-ask.ts
  - apps/server/src/memory/owner-requests/draft-send-parts.ts
  - apps/server/src/memory/owner-requests/draft-send.ts
  - apps/server/src/memory/owner-requests/draft-unsend.ts
  - apps/server/src/memory/owner-requests/owner-request-send.ts
  - apps/server/src/memory/owner-requests/owner-request-version.ts
  - apps/server/src/memory/owner-requests/send-files.ts
  - apps/server/src/memory/owner-requests/send-outcome.ts
  - apps/server/src/memory/owner-requests/submitted-request-events.ts
  - apps/server/src/memory/owner-requests/submitted-request-state.ts
  - apps/server/src/memory/owner-requests/submitted-requests.ts
  - apps/server/src/sources/imessage/imessage-app.ts
  - apps/server/src/sources/mail/gmail-send.ts
  - apps/server/src/sources/matrix/matrix-content.ts
  - apps/server/src/sources/matrix/matrix-redact.ts
  - apps/server/src/sources/matrix/matrix-send.ts
  - apps/server/src/sources/shared/format-message.ts
  - apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/ChatFormatting.kt
---

Sends one draft into one chat after the owner or a connected assistant approves the exact version shown, once, and never repeats it.

Life gives an agent no tool to send a message. It writes a draft, and Life stores it as an owner request tied to one chat or email thread. The phone app shows this same stored draft in several places, so changing or answering it in one place changes it everywhere.

The answer carries the version of the draft that was on screen. If the text, the recipient or a file has changed since, the answer is refused. Life can also accept a connected assistant's answer to an ordinary draft. Life then checks the chat again, records that the send has started, and hands the message to one channel: a bridge, Messages or Gmail.

If the result is uncertain, Life does not send again. A second copy of a message cannot be taken back everywhere, and a missing one can be checked and sent by hand.

There is one shorter way. In the Ask Life conversation (or through a connected assistant passing the request to Ask Life), an explicit request to send can count as approval without a second tap if the recipient is certain.

## Steps

1. **Draft creation** (Computer): Receives a draft from an agent or Ask Life, and finds the one chat it is for. Refuses if none or several match.

   The draft names a person or a chat. Code looks for the matching chat among the last 365 days and fixes the destination before anything is shown. If it finds no chat, or several possible ones, it stores nothing and explains why to the agent.

   A draft can be one text, 2 to 6 separate messages, or files. For a file, Life records the size and a SHA-256 digest, a code computed from the content that changes if the file changes. Life also reads the chat's verified formatting capabilities from its bridge or Gmail and stores them on the draft. Agent proposals are normalized for what the chat accepts (native syntax on WhatsApp, Messenger and Instagram; supported Markdown on Telegram and Gmail; plain text on iMessage, LINE and LinkedIn), while text the owner typed, forwarded or edited by hand stays literal.

   The “Draft my replies” setting starts reply drafts without a request. Setup turns it on with the default level, “Asks first”. The level “Only when asked” turns it off.

   How the draft takes the owner's manner of writing is explained in “Writing style profiles”. See [Agent permissions](agent-limits.md).

2. **Stored owner request** (Stored on your computer): Stores the text, the files, the destination and the options as one record. Each later change adds a line to it.

   The record is a list of events: created, edited, answered, send started, sent or failed. The current state is computed from the whole list, so a restart does not lose what happened.

   A chat has one open agent draft at a time. If a second agent proposes a draft for the same chat, it waits 10 minutes for the first agent to keep, combine or give up its draft, then replaces it.

   If the channel cannot send when the draft is created, for example because the bridge does not run on this computer, the draft has no Send option and can only be copied.

3. **Synchronized draft display** (Phone): Shows the one stored draft in the chat, on the matter's page, on Home and in a notification.

   Every place reads the same record. The chat shows the draft below the latest messages, and the notification offers Send, Edit and Later. An answer in one place closes the draft in the others. iPhone and Android render draft bubbles using the chat's stored formatting capabilities and show link destinations before approval.

   If the owner answers directly in the chat, or sends an email in the same thread, code withdraws the draft. It looks for this every 30 seconds. The matter then becomes the owner's to handle. See [Notification privacy](notification-privacy.md).

4. **Manual edit** (You): Replaces the draft with the words the owner typed. No agent can write over them.

   The edit is saved in the same owner request, so every screen shows the new words. It is made without a notification. The edit also carries the version that was on screen, and is refused if the draft has changed, was answered or is already being sent.

   After an edit by hand, the matter is the owner's to handle: Life starts no new work on it, and an agent cannot replace the edited text.

5. **Versioned approval** (You): Sends the approval from the app or a connected assistant with the draft version shown. A changed draft is refused.

   The version is 16 characters computed from everything that would be sent, and from the options. A translation or the recent messages displayed next to the draft are not part of it.

   If the stored draft has another version, Life answers that it changed and must be read again. Nothing is sent. If the connection drops and the phone repeats the same answer, Life returns the stored result instead of sending a second time.

6. **Pre-send checks** (Computer): Checks that the draft, its files and the chat or email thread are still as approved. Any difference stops the send.

   Life checks the draft version, files and conversation before recording “send started”. If the computer stops during these checks, nothing has left and the draft stays unsent and ready to send.

   In a chat or an email reply thread, Life checks that nobody has written since the draft was made, including the owner from another device. If the chat or mail archive cannot be read, nothing is sent. This check applies only to Life's own words sent from outside that chat: not to words the owner wrote, a draft sent from the chat's own page, or a brand-new email with no thread.

   Each file is copied to a private folder and its digest is computed again. A file that changed or disappeared stops the send.

   After a refusal here, nothing has left the computer and the draft opens again.

7. **Single recorded send** (Computer): Records “send started” right after the pre-send checks pass, then hands the message over once. A chat has only one send at a time.

   The line “send started” is written immediately before the message is handed over. After a crash once that line is written, Life knows that the message may have gone, and does not send it again.

   A second send to the same chat waits its turn, and can still be cancelled while it waits. On bridges, the send also has a fixed identifier, so the messaging server on the computer recognizes a repeated delivery.

   Separate messages go 1 second apart, and the chat is checked before each one. If somebody writes in between, the remaining messages become a new draft.

8. **Bridge, Messages, Gmail or Mail** (Outside service): Carries the message through the network of the chat. Each channel has its own proof that it went.

   A bridge is a program that connects one messaging network, such as WhatsApp. When both the approved draft and the live room accept formatting, Life sends capability-gated HTML alongside plain text, and never upgrades a plain draft. The send counts as confirmed when the bridge has recorded it. Life waits 20 seconds, or at least 60 with files.

   iMessage sends plain text through the Messages app, on a Mac only. It is confirmed when the message appears in the Messages database, within 20 seconds.

   Email goes through Gmail with a program called gog, sending HTML alongside plain text when formatted, from one of the owner's addresses and in the same thread. Files can total 25 MB. It never replies to everyone and adds no tracking.

   An address that is not Google's goes through the Mail app, on a Mac only, as plain text and with files up to 18 MB. It is confirmed when Mail files the sent copy, normally within a minute.

9. **Send outcome** (Stored on your computer): Records one of three results. Only a message that certainly did not leave can be sent again.

   “Sent” closes the draft. “Not sent” means that nothing left the computer: the draft opens again with the reason.

   Everything else is “may have gone”: no confirmation in time, a lost connection, or a computer that stopped during the send. The draft stays answered, without a second Send button, and the app gives a link to check in the messaging app.

10. **Post-send undo** (You): Deletes the sent message for everyone where the network still allows it, and opens the draft again.

   The app offers Undo only if the network can delete this message now. The time limit is counted from the start of the send. Undo is not offered once the agent has already continued with the answer.

   The other person may see that a message was deleted. For iMessage, Undo works for 2 minutes, and only on a Mac where this automation was tested successfully. A sent email cannot be undone.

## Other paths

- **Incoming chat message** (Outside service): Makes an agent's draft out of date. The app hides Send until a new draft is ready.

   When somebody else writes in the chat after the draft was made, the app shows “Life is redrafting…”. Send is not offered during this time, only Stop, because the draft answers an older state of the conversation.

   A draft the owner edited by hand is kept as it is. See [Message triage and agent start](attention.md).

- **Agent draft revision** (Computer): Gives the agent the new message or the owner's requested change, and puts its new draft in place of the old one.

   The owner can ask for a change in words, such as “shorter”. The request goes to the agent that wrote the draft, with the draft. A new message in the chat reaches the agent the same way as any news about its matter.

   The new draft replaces the old one and has a new version, so an approval of the old one no longer counts. If a requested change is not ready after 10 minutes, the app shows “Not changed” and Send is available again. See [Agent turns and waits](agent-work.md).

- **Direct send request** (You): Approves the draft directly when the owner's own words in this request ask Life to send it.

   This works in the Ask Life conversation: typed, spoken with Hey Life, asked through Siri, or passed to Ask Life by a connected assistant in the owner's name. The session must quote the words from the current request. An earlier request, a summary or a stopped request does not count. Other agents cannot use it.

   Code also requires a certain recipient, one plain way to send, no email copy to other people, no edit by hand, and no standing instruction to always ask before sending.

   If one condition is missing, nothing is sent. The draft stays open with a Send button and the reason. See [Hey Life](hey-life.md).

- **Scheduled send** (Computer): Holds an approved draft until its set time (up to 365 days ahead), then sends it once within 2 hours without running a model.

   Owner apps alone can cancel the schedule or send it immediately; a manual edit keeps it scheduled on the edited text. At send time, code checks the draft version, host takeover, whether someone wrote in the chat since approval, and `ask-before-send` when scheduled by Ask Life. Past the 2-hour window, or on any failure, Life records `not sent`, reopens the draft, never retries, and sends one notification (opaque id only). Success is silent.

- **Recurring standing send** (Computer): Lets a full-power deadline turn send one plain text message into one chat under a time-limited `send-on-schedule` standing instruction (up to 365 days).

   Only Ask Life (on the owner's typed or spoken words of that turn) or the owner's app can set the instruction, never a worker. Before sending, code checks all six conditions: a live grant matching the matter and exact channel and chat; a full-power deadline turn with no incoming message events or steered wakes; nothing already sent under that grant in that turn; a plain new text message (no files, Cc, edits, reactions, forwards or mentions); no `ask-before-send` rule in force; and no new message in the chat since. If any check fails, the draft stays open for approval. Each sent message stays in the thread with Undo and sends one quiet notification.

Privacy and security: [Approve and send a message](../../messaging/approve-and-send-a-message.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
