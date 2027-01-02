---
title: AI models and spending
description: Choose AI providers by role, set pay-per-use spending limits, and reserve subscription quota.
code:
  - apps/server/src/wire/settings/setting-rows.json
  - apps/server/src/agent-service/owner-requests/spending-stop.ts
  - apps/server/src/host/health/spending.ts
  - apps/server/src/memory/matters/matter-scope.ts
  - apps/server/src/models/providers/openrouter-catalog.ts
  - apps/server/src/host/setup/init.ts
  - apps/ios/Kit/Sources/LifeSettingsMeta/AI/BackupAI.swift
  - apps/ios/Life/Settings/Areas/AI/*.swift
---

Life lets you choose which AI provider builds your memory and runs your agents: Claude, ChatGPT, or OpenRouter. You can assign different accounts by role, cap pay-per-use spending, add per-task stops, and reserve part of a subscription quota for your own use.

## Choose your AI providers

Pick your main AI in **Settings → AI usage**, or assign separate providers in **Settings → AI usage → Accounts and models**:

| Setting | What it controls |
| --- | --- |
| **Memory AI** | Daily memory, pages, and situations |
| **Agent AI** | Ask Life and background agents |
| **Ask Life AI** | Optional override for Ask Life alone |
| **History AI** | Older history backfill (defaults to **Memory AI**) |
| **Portrait AI** | Optional add-on portraits (defaults to **Memory AI**) |
| **AI by project** | Which AI account and model a life area or project starts on, and which accounts may be handed its work |
| **Backup AI** | Account Ask Life can continue on when its usual account reaches its usage limit; chosen on the computer |

With OpenRouter, you can also pick another model for memory from the list of compatible models. Automatic recommendations use only hosts that OpenRouter lists for zero retention; if those hosts are unavailable, automatic selection waits without counting a backfill failure.

To switch Ask Life's AI provider, model, or thinking effort on the fly, tap the pill at the top of the **Life** tab.

> **Note:** Photos library analysis runs locally on your computer without sending photos to a cloud AI provider.

## Limit spending and quota use

Spending limits apply to pay-per-use accounts such as OpenRouter, while Claude and ChatGPT subscriptions use their own provider quotas. No spending limit applies until you set a monthly amount or a budget instruction; choosing OpenRouter during setup sets **$20** a month.

- **Spending limit** (**Settings → AI usage**): sets your monthly amount in dollars. Past this limit, Life stops some background work and slows the rest, so spending can continue. For a hard cap, set a limit with your provider. Signing in to OpenRouter through Life also requests a $20 monthly key cap on OpenRouter, which you can change there.
- **Background work limit**: reserves subscription quota before background work pauses.
- **Task spending limit**: defaults to 2% of your monthly limit per task, or 3 times that for important tasks (**Important task limit**). At the stop, Life asks on a card whether to continue, allowing up to 5 more tool calls (**Steps after the limit**) before halting.
- **Slowdown at the limit**: delays non-urgent background wakes once the monthly limit is passed (default 60 minutes).

> **Note:** Turns started by your own words or your answer to a card do not stop at the task spending limit.

## Privacy and security

- Reads: Redacted text from your sources, memory, questions and files agents open.
- Stored: Daily spending totals and API keys stay on your computer (encrypted when folder encryption is on). See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Text and files go to your chosen AI provider. On OpenRouter, Life asks for hosts that report no routine storage. If you accept a model marked **May keep a copy** or **Couldn’t check**, its host may keep your data. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You choose providers, set limits and approve continuing past a task stop on a card.
- Turn it off: Switch providers, lower **Spending limit**, or switch off **Automatic work** in **Settings → Automation → Agents and apps**.
- Limits: Redaction strips payment card numbers, IBANs and labelled secrets, not general private text, images, PDFs or files an agent opens. Subscriptions do not count toward **Spending limit**.

## Next steps

- [Website sign-in](website-sign-in.md): sign agents in to websites without sharing your password
- [Switching AI providers](../how-its-built/agents/one-layer-any-provider.md): see how Life routes work across different providers
