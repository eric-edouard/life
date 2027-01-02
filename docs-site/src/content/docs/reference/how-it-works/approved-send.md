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

Life gives agents no tool to send a message directly. Instead, an agent proposes a draft, and the host stores it as an owner request tied to one specific chat or email thread. The app shows that same stored draft across every screen so editing or answering it in one place updates it everywhere.

Approval carries a version hash of the exact draft shown; if the text, recipient, or an attached file has changed since, the host refuses the send. Life can also accept a connected assistant's answer to an ordinary draft. Once pre-send checks pass, the host records that sending has started and hands the message off once to a bridge, Messages, Gmail, or Mail. It never retries an uncertain send, because a duplicate cannot be unsent everywhere whereas a missing message can be checked and sent by hand.

One shorter path exists: in the Ask Life conversation (or through a connected assistant passing a request to Ask Life), an explicit request to send can count as approval without a second tap when the recipient is certain.

## From draft to delivery

1. **Create and resolve the draft** (Computer): Receives a draft from an agent or Ask Life and resolves it to a single chat, refusing if zero or multiple chats match.

   The host searches the last 365 days for a matching chat and fixes the destination before anything is shown. If zero or multiple chats match, it stores nothing and explains why to the agent.

   A draft can hold one text, 2 to 6 separate messages, or files (recording each file's size and SHA-256 digest). The host also reads the chat's verified formatting capabilities from its bridge or Gmail and stores them on the draft.

   Agent proposals normalize to what the chat accepts (native syntax on WhatsApp, Messenger, and Instagram; supported Markdown on Telegram and Gmail; plain text on iMessage, LINE, and LinkedIn), while text the owner typed, forwarded, or edited by hand stays literal.

   The **Draft my replies** setting starts reply drafts automatically. Setup turns it on at the default **Asks first**, and **Only when asked** turns it off. Writing style matching is covered in "Writing style profiles". See [Agent permissions](agent-limits.md).

2. **Store the owner request** (Stored on your computer): Saves text, files, destination, and options as an append-only event log.

   The log records created, edited, answered, send started, sent, or failed events, and current state is computed from the full log so restarts lose nothing.

   A chat allows one open agent draft at a time. If a second agent proposes one, it waits 10 minutes for the first agent to keep, combine, or yield its draft before replacing it.

   If the channel cannot send when the draft is created (for example, because its bridge is not running on this computer), the draft omits **Send** and can only be copied.

3. **Display in sync across surfaces** (Phone): Shows the same stored draft in the chat, on the matter page, on Home, and in a notification.

   The chat shows the draft below the latest messages, and the notification offers **Send**, **Edit**, and **Later**. Answering in one place closes the draft everywhere. Both iPhone and Android render draft bubbles using the chat's stored formatting capabilities and show link destinations before approval.

   Every 30 seconds, host code checks whether the owner replied directly in the chat or sent an email in the same thread; if so, it withdraws the draft and marks the matter as owner-handled. See [Notification privacy](notification-privacy.md).

4. **Apply manual edits** (You): Replaces the draft with the owner's edited text so no agent can overwrite it.

   The new words replace the draft inside the same owner request with no notification. The edit carries the on-screen version and is refused if the draft changed, was answered, or is already sending.

   After a manual edit, the matter becomes owner-handled: Life starts no new work on it, and no agent can overwrite the edited text.

5. **Verify versioned approval** (You): Submits approval from the app or a connected assistant with the 16-character version of the draft shown, refusing any changed draft.

   The 16-character version is computed from everything that would be sent and its options (excluding translations or adjacent recent messages).

   If the stored draft has a different version, the host refuses and asks the owner to read it again without sending. If a dropped connection causes the phone to repeat the same approval, the host returns the stored result instead of sending twice.

6. **Run pre-send checks** (Computer): Re-checks the draft version, files, and conversation before writing "send started", stopping on any difference.

   If the computer stops during these checks, nothing has left and the draft stays ready to send.

   For a chat or email reply thread, Life checks that nobody, including the owner from another device, has written since the draft was made, and stops if the chat or mail archive cannot be read. This check applies only to Life's own words sent from outside that chat (not to owner-written words, drafts sent from the chat's own page, or a new email with no thread).

   Each file is copied to a private folder and re-hashed; any changed or missing file stops the send. On refusal here, nothing leaves and the draft reopens.

7. **Record and serialize the send** (Computer): Writes "send started" immediately after pre-send checks pass and hands the message off once, one send per chat at a time.

   After a crash past "send started", Life knows the message may have gone and never resends it.

   A second send to the same chat waits its turn and can still be cancelled while waiting. On bridges, the send carries a fixed identifier so the local messaging server recognizes duplicate delivery.

   Multi-part drafts send 1 second apart with a chat check before each part; if someone writes in between, the remaining parts become a new draft.

8. **Deliver through the channel** (Outside service): Carries the message through the chat's network, with channel-specific formatting, file limits, and confirmation rules.

   | Channel | Format and file limits | Confirmation rule |
   | --- | --- | --- |
   | **Bridge** (e.g. WhatsApp) | Capability-gated HTML alongside plain text when both approved draft and live room accept formatting; never upgrades a plain draft | Confirmed when the bridge records it; waits 20 seconds (at least 60 seconds with files) |
   | **iMessage** (Mac only) | Plain text via the Messages app | Confirmed when the message appears in the Messages database within 20 seconds |
   | **Gmail** | HTML alongside plain text when formatted, via `gog`, from one of the owner's addresses in the same thread; files up to 25 MB; never replies all, no tracking | Confirmed by Gmail delivery response |
   | **Mail** (Mac only, non-Google address) | Plain text via the Mail app; files up to 18 MB | Confirmed when Mail files the sent copy, normally within 1 minute |

9. **Record the send outcome** (Stored on your computer): Stores one of three outcomes; only a confirmed non-send can be sent again.

   - **Sent**: Closes the draft.
   - **Not sent**: Confirms nothing left the computer and reopens the draft with the reason. This is the only outcome that can be sent again.
   - **May have gone**: Covers timeouts, lost connections, or a host crash during sending. The draft stays answered with no second **Send** button, and the app links to the messaging app to check.

10. **Undo after sending** (You): Deletes the sent message for everyone where the network still allows it and reopens the draft.

    The time limit counts from the start of the send, and **Undo** disappears once the agent has continued with the answer.

    The other person may see that a message was deleted. For iMessage, **Undo** works for 2 minutes on a Mac only where this automation was tested successfully. Sent emails cannot be undone.

## Other paths and scheduled sends

- **Incoming chat message** (Outside service): Marks an agent's draft as outdated and hides **Send** until a new draft is ready.

  If someone else writes in the chat after an agent draft was created, the app shows "Life is redrafting…" and leaves only **Stop** until a new draft is ready.

  A draft the owner edited by hand is left untouched. See [Message triage and agent start](attention.md).

- **Agent draft revision** (Computer): Routes a new message or the owner's requested change to the drafting agent and replaces the old draft with a new version.

  The owner can ask for a change in words (such as "shorter"), which routes to the drafting agent alongside the draft. Incoming chat messages reach the agent like any matter update.

  The revised draft replaces the old one with a new version, invalidating prior approvals. If a requested change is not ready after 10 minutes, the app shows "Not changed" and **Send** returns. See [Agent turns and waits](agent-work.md).

- **Direct send request** (You): Approves the draft directly when the owner's own words in the current Ask Life request ask Life to send it.

  This works only in the Ask Life conversation (typed, spoken with Hey Life, asked via Siri, or passed to Ask Life by a connected assistant in the owner's name), never from other agents. The session must quote the owner's words from the current request. An earlier request, a summary, or a stopped request does not count.

  Code also requires a certain recipient, one plain way to send, no email copy to other people, no manual edit, and no standing instruction to always ask before sending. If any condition fails, nothing is sent and the draft stays open with **Send** and the reason. See [Hey Life](hey-life.md).

- **Scheduled send** (Computer): Holds an approved draft until its set time (up to 365 days ahead), then sends it once within 2 hours without running a model.

  Only owner apps can cancel the schedule or send immediately; a manual edit keeps it scheduled on the edited text. At send time, code verifies the draft version, host takeover, whether someone wrote in the chat since approval, and `ask-before-send` when scheduled by Ask Life.

  Past the 2-hour window or on any failure, Life records `not sent`, reopens the draft, never retries, and sends one notification (opaque ID only). Success is silent.

- **Recurring standing send** (Computer): Lets a full-power deadline turn send one plain-text message into one chat under a time-limited `send-on-schedule` standing instruction (up to 365 days).

  Only Ask Life (on the owner's typed or spoken words of that turn) or the owner's app can set this instruction, never a worker.

  Before sending, code checks all six conditions: a live grant matching the matter and exact channel and chat; a full-power deadline turn with no incoming message events or steered wakes; nothing already sent under that grant in that turn; a plain new text message (no files, Cc, edits, reactions, forwards, or mentions); no `ask-before-send` rule in force; and no new message in the chat since.

  If any check fails, the draft stays open for approval. Each sent message stays in the thread with **Undo** and triggers one quiet notification.

See also: [Approve and send a message](../../messaging/approve-and-send-a-message.md#privacy-and-security).
