---
title: Requirements and costs
description: Supported computers, phones, disk space and AI account costs.
code:
  - apps/server/src/host/platform/computer-facts.ts
  - apps/server/src/host/processes/**
  - apps/ios/project.yml
  - apps/android/app/build.gradle.kts
  - scripts/packaging/app.ts
  - apps/server/src/models/llm.ts
  - apps/server/src/host/setup/init.ts
---

You need a Mac or a Windows PC that stays on, and an iPhone or Android phone. Life is free today. Memory processing and Ask Life require an AI account. You pay your AI provider.

## Computer and phone

| Device | You need |
| --- | --- |
| Mac | Apple silicon, macOS 14 or newer. The Mac app window needs macOS 26.5 |
| Windows PC | Windows 10 or 11, x64 |
| iPhone | iOS 26.5 or newer. Apple Watch needs watchOS 27 |
| Android phone | Android 13 or newer. Wear OS watches need Android 13 |

Life works while the computer is awake. When it sleeps or is off, your phone cannot reach your memory.

## Free disk space

These downloads are optional. Life checks for the space before it installs them.

| Feature | Mac | Windows |
| --- | --- | --- |
| Transcription and speaker recognition on your computer | 6 GiB | 12 GiB |
| Speaker recognition only, with cloud transcription | 3 GiB | 4 GiB |
| Search by meaning | 440 MB | 440 MB |

## AI account

Choosing AI during first setup turns on agents with **Full Access** to your computer.
Leave **Draft my replies** on to get a suggested reply when you owe someone an answer.
Switch it off before choosing AI to skip automatic drafts.
Your agent’s AI provider can process a chat and related information to write a draft before you see it.
You approve the draft before Life sends it. On your phone, change **Draft replies** in Settings or
[change agent access](../privacy-and-security/agent-limits-and-approvals.md) in AI usage.

Choose **Set up later** to skip both defaults and pair your phone first.
Connecting AI later can enable agents with Full Access. It leaves reply drafting off unless you turn it on.

| Option | How you pay |
| --- | --- |
| Claude | Your Claude subscription |
| ChatGPT | Your ChatGPT subscription |
| OpenRouter | Per use |
| Claude and OpenRouter | OpenRouter for memory, Claude for agents |

Check with the provider which plans it accepts and what they cost.

With OpenRouter there are two separate limits:

- The key: when you sign in, Life asks OpenRouter for a key limited to $20 a month. Change that limit on OpenRouter.
- Life's own budget: **Spending limit** in **Settings**, **AI usage** sets when Life slows or pauses background work.

Cloud transcription is off by default. It is billed per use on your OpenRouter account.

Next: [Install on Mac](install-on-mac.md) or [Install on Windows](install-on-windows.md).
