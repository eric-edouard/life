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

Life runs on a Mac or Windows PC that stays awake, paired with an iPhone or Android phone. Life is free today; memory processing and Ask Life require an AI account that you pay your AI provider for directly.

## Computer and phone

| Device | Requirements |
| --- | --- |
| Mac | Apple silicon, macOS 14 or newer. The Mac app window requires macOS 26.5 |
| Windows PC | Windows 10 or 11, x64 |
| iPhone | iOS 26.5 or newer. Apple Watch requires watchOS 27 |
| Android phone | Android 13 or newer. Wear OS watches require Android 13 |

> **Note:** Life works while your computer is awake. When your computer sleeps or is off, your phone cannot reach your memory.

## Free disk space

These downloads are optional. Life checks for free space before installing them.

| Feature | Mac | Windows |
| --- | --- | --- |
| Transcription and speaker recognition on your computer | 6 GiB | 12 GiB |
| Speaker recognition only, with cloud transcription | 3 GiB | 4 GiB |
| Search by meaning | 440 MB | 440 MB |

## AI account

Choosing AI during first setup turns on agents with **Full Access** to your computer. Leave **Draft my replies** on to get a suggested reply when you owe someone an answer, or switch it off before choosing AI to skip automatic drafts.

Your agent's AI provider can process a chat and related information to write a draft before you see it, and Life waits for your approval before sending it. On your phone, you can change **Draft replies** in Settings or [change agent access](../privacy-and-security/agent-limits-and-approvals.md) in AI usage.

> **Tip:** Choose **Set up later** to skip both defaults and pair your phone first. Connecting AI later can enable agents with Full Access, while leaving reply drafting off unless you turn it on.

| Option | How you pay |
| --- | --- |
| Claude | Your Claude subscription |
| ChatGPT | Your ChatGPT subscription |
| OpenRouter | Per use |
| Claude and OpenRouter | OpenRouter for memory, Claude for agents |

Check with each provider for supported plans and current pricing.

With OpenRouter, two separate limits apply:

- **OpenRouter key limit**: When you sign in, Life asks OpenRouter for a key limited to $20 a month. You can change that limit on OpenRouter.
- **Life's budget**: **Settings → AI usage → Spending limit** sets when Life slows or pauses background work.

> **Note:** Cloud transcription is off by default. When enabled, it is billed per use on your OpenRouter account.

## Next steps

- [Install on Mac](install-on-mac.md): install Life on an Apple silicon Mac and review macOS permissions
- [Install on Windows](install-on-windows.md): install Life on Windows and finish setup in your browser
- [Platform differences](platform-differences.md): compare features across Mac, Windows, iPhone, and Android
