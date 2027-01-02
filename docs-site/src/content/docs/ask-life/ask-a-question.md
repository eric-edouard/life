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

You talk to Life in one running conversation on your iPhone, Android phone, or Mac. Ask about your memory, trigger actions, attach files or share content from other apps, add to a question while Life works, or stop a running answer.

> **Note:** Ask Life requires your computer to be awake and reachable.

## Questions, actions, and controls

- **Questions**: Ask about your messages, emails, notes, recordings, recent Phone and FaceTime calls, photos, people, and plans.
- **Actions**: Draft a reply, save a fact to memory, add a to-do item, set a reminder, change a setting, or start an agent.
- **Direct sends**: Tell Ask Life to send a message, and it can send without a second approval when the recipient is certain. See [Approve and send a message](../messaging/approve-and-send-a-message.md).
- **Live voice**: Add your OpenAI or Google key in **Settings → Pendant → Live voice**, then start a spoken conversation inside the Life chat. The key stays on your computer, and the provider bills you for what you use. If the connection to your computer drops, the bar shows **Reconnecting** and the conversation continues once it returns. To end it, tap **End** or say you are done (for example, "okay, hang up"); two soft notes confirm it closed. If you change your mind, keep talking over the goodbye to stay connected.
- **Private codes**: When an answer references a message containing a code saved in **Codes and passwords**, Life shows a locked reveal row that opens only on your device with biometrics or your passcode. The code itself is not sent to the AI provider.
- **Top pill**: Tap the pill at the top of the **Life** tab to switch Ask Life's AI provider, model, and thinking effort inline, view running agents, or check status blocks from enabled plugins.

## Attach files and share to Life

- Attach photos, documents, or other files to a question, or send a file on its own.
- Use the Share sheet on iPhone or Android to send photos, files, links, or text from another app into Life. Shared items wait in the message field until you send them. On iPhone, folders cannot be shared.

## Follow up and manage running answers

- **Add to a running answer**: Send another message while Life is working to add to your question.
- **Queue a follow-up**: On iPhone and Android, hold **Send** and choose **Queue** to send a follow-up after the current answer finishes. Queued messages survive app restarts.
- **Streamed parts**: Ask for parts in order, such as one result first and another after it, and each part appears as soon as it is ready.
- **Stop or cancel**: Tap **Stop** to end a running answer. Without a connection, it shows **Stopping…** until your computer confirms. Tap **Don’t send** under a message waiting for a connection to remove it.
- **Rich answer blocks**: Answers can include places, photos, files to open and share (including PDFs from mail or chats and files an agent created), link cards, contacts to call, questions you answer with a tap, decision cards, a list of what Life changed, and interactive visuals.
- **Follow-up suggestions**: After an answer, the message field can suggest your next question. Turn this off in **Settings → Phone → Suggestions**.

## Privacy and security

- Reads: Your question, attached files, recent context, open matters and references to what is open on your screen.
- Stored: The conversation and attachments stay on your computer. Deleting a turn removes its text. Its files are removed once no other turn, open work or card needs them.
- Leaves your computer: Your AI provider receives the question, files and context needed to answer. On iPhone, a Live Activity sends a compressed, AES-256-GCM encrypted snapshot (keyed per paired iPhone) plus delivery metadata and a fixed start alert through Life's push relay and Apple; only that iPhone decrypts it. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You ask from your paired phone or Mac app. An assistant you connected, such as ChatGPT or Claude, can also ask in your name.
- Turn it off: Delete turns through Life, or remove a device in **Settings → Security → Connected apps**.
- Limits: Life's secret filter does not check attached files. Agents started from Ask Life run programs as your computer user. See [Agent limits and approvals](../privacy-and-security/agent-limits-and-approvals.md).

## Next steps

- [Hey Life and dictation](hey-life-and-dictation.md): ask hands-free with a pendant or dictate into text fields
- [Context sent to the model](../how-its-built/agents/context-every-turn.md): see how Life builds the context for each Ask Life turn
- [Approve and send a message](../messaging/approve-and-send-a-message.md): review how direct sends and approval cards work
