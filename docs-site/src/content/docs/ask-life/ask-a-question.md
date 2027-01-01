---
title: Ask a question
description: Asking Life questions, attaching files, sharing from other apps and managing running answers.
code:
  - apps/ios/Life/Field/**
  - apps/ios/Life/Thread/**
  - apps/ios/Life/Blocks/**
  - apps/ios/Share/**
  - apps/ios/Kit/Sources/Sharing/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/thread/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/spokenask/HeyLifeAskTransport.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/share/**
  - apps/server/src/wire/answer-blocks.ts
  - apps/server/src/agent-service/main-session/main-session.ts
  - prompts/main-session.v*.md
---

You talk to Life in one running conversation on your iPhone, Android phone or Mac. Ask about your memory, attach files or share from another app, add to a question while Life works, or stop it.

## Questions and actions

- Questions about your messages, emails, notes, recordings, recent Phone and FaceTime calls, photos, people and plans.
- Actions: draft a reply, save a fact to memory, add a to-do, set a reminder, change a setting or start an agent.
- Direct sends: tell Ask Life to send a message, and it can send without a second approval when the recipient is certain. See [Approve and send a message](../messaging/approve-and-send-a-message.md).
- Live voice: add your OpenAI or Google key in **Settings**, **Pendant**, **Live voice**, then start a spoken conversation inside the Life chat. The key stays on your computer, and the company bills you for what you use. If the connection to your computer is lost, the bar says "Reconnecting" and the conversation goes on when it is back. To end it, tap **End** or say you are done, such as "okay, hang up": two soft notes tell you it is closed. Changed your mind? Keep talking over the goodbye and it stays.
- Private codes: when an answer references a message containing a code you kept in **Codes and passwords**, Life shows a locked reveal row that opens only on your device with biometrics or your passcode; the code itself is not sent to the AI provider.
- Top pill: tap the pill at the top of the **Life** tab to switch Ask Life's AI provider, model and thinking effort inline, view running agents, or see status blocks from enabled plugins.

## Attach files and share to Life

- Attach photos, documents or other files, or send a file on its own.
- Use the Share sheet on iPhone or Android to send photos, files, links or text from another app into Life. They wait in the message field until you send them. On iPhone, a folder cannot be shared.

## Follow up and stop

- Send another message while Life is working to add to your question.
- On iPhone and Android, hold **Send** and choose **Queue** to send a follow-up message after the current answer. Queued messages survive app restarts.
- Ask for parts in order, such as one result first and another after it, and each part appears as soon as it is ready.
- Tap **Stop** to end the answer. Without a connection it says **Stopping…** until your computer confirms it.
- Tap **Don’t send** under a message that is waiting for a connection to remove it.
- Answers can include places, photos, files to open and share (including PDFs from mail or chats and files an agent created), link cards, contacts to call, questions you answer with a tap, decision cards, a list of what Life changed, and interactive visuals.
- After an answer, the message field can suggest your next question. Turn this off under **Suggestions** in **Settings**, **Phone**.

Ask Life needs your computer awake and reachable.

## Privacy and security

- Reads: Your question, attached files, recent context, open matters and references to what is open on your screen.
- Stored: The conversation and attachments stay on your computer. Deleting a turn removes its text. Its files go once no other turn, open work or card needs them.
- Leaves your computer: Your AI provider receives the question, files and context needed to answer. On iPhone, a Live Activity sends a compressed, AES-256-GCM encrypted snapshot (keyed per paired iPhone) plus delivery metadata and a fixed start alert through Life's push relay and Apple; only that iPhone decrypts it. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You ask from your paired phone or Mac app. An assistant you connected, such as ChatGPT or Claude, can also ask in your name.
- Turn it off: Delete turns through Life, or remove a device in **Settings**, **Security**, **Connected apps**.
- Limits: Life's secret filter does not check attached files. Agents started from Ask Life run programs as your computer user. See [Agent limits and approvals](../privacy-and-security/agent-limits-and-approvals.md).

How it works: [Context sent to the model](../how-its-built/agents/context-every-turn.md).

Next: [Hey Life and dictation](hey-life-and-dictation.md).
