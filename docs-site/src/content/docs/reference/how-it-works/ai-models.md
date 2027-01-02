---
title: "AI accounts and models"
description: "Routes model calls to the owner's chosen AI provider, enforces spending and usage limits, and handles provider failures."
code:
  - docs/SECURITY.md
  - apps/server/src/agent-service/runtimes/t3/t3-provider-setup.ts
  - apps/server/src/agent-service/runtimes/t3/t3-runtime.ts
  - apps/server/src/agent-service/wakes/wake-due.ts
  - apps/server/src/core/cli-env.ts
  - apps/server/src/core/embedder.ts
  - apps/server/src/core/engine.ts
  - apps/server/src/core/prices.ts
  - apps/server/src/core/redact.ts
  - apps/server/src/host/health/spending.ts
  - apps/server/src/host/night/nightly.ts
  - apps/server/src/host/settings/settings-gate.ts
  - apps/server/src/host/setup/init.ts
  - apps/server/src/host/setup/provider-sign-in.ts
  - apps/server/src/host/watcher/watch.ts
  - apps/server/src/memory/runs/schedule.ts
  - apps/server/src/memory/runs/spends.ts
  - apps/server/src/models/contract/model-call.ts
  - apps/server/src/models/describer.ts
  - apps/server/src/models/llm.ts
  - apps/server/src/models/providers/api-engines.ts
  - apps/server/src/models/providers/api-routes.ts
  - apps/server/src/models/providers/claude.ts
  - apps/server/src/models/providers/cli-engines.ts
  - apps/server/src/models/providers/codex/codex-component.ts
  - apps/server/src/models/providers/codex/codex-sign-in.ts
  - apps/server/src/models/providers/codex/codex-verify.ts
  - apps/server/src/models/providers/codex/codex.ts
  - apps/server/src/models/providers/openrouter-catalog.ts
  - apps/server/src/wire/settings/setting-rows.json
  - apps/voice-server/src/transcribe/hear-routed.ts
  - apps/voice-server/src/transcribe/mai.ts
---

Life has no AI account of its own. The owner chooses which provider builds memory—Claude or ChatGPT through an existing subscription, or OpenRouter with the owner's own key—and agents use a separate account choice. Memory calls run without tools so message text cannot trigger actions, background work pauses at 75% of a subscription window to keep interactive questions responsive, and Life never switches memory providers on its own when a call fails.

The default is Claude at the lightest level (**Economy**). Subscription memory work adds no separate bill; OpenRouter bills by use, and setup sets a $20 monthly limit. Several small models run locally on the host and send nothing out.

## Memory model tiers

On a subscription, one setting covers almost all memory work:

| Level | Claude | Codex |
| --- | --- | --- |
| **Economy** (default) | Haiku | GPT-6.1 Sol at low effort |
| **Balanced** | Sonnet | Medium effort |
| **High** | Opus | High effort |

On OpenRouter, the default is DeepSeek V4.1 Flash on hosts listed as having no routine storage. The owner can pick another model that supports images and reasoning and has enough context; Life marks any model that may retain a copy. Life uses low reasoning effort for facts and episodes and high effort for pages—in testing, low effort produced about as many correct facts and half as many wrong ones as high effort. Detecting the end of a "Hey Life" request always uses the fastest level, and the model that grades Life's tests uses its own fixed level so results stay comparable.

## How memory calls run

1. **Choose a provider.** The owner picks Claude (default), Codex, or OpenRouter for memory. Setup also offers OpenRouter for memory paired with Claude for agents, and the owner can choose a separate provider for older history. Changing the provider does not re-read existing history: each stored result records the model and instructions that produced it, and changing the provider alone does not mark results outdated.
2. **Sign in through the provider.** The owner signs in on the provider's own browser page, so Life never sees a password. For Claude, Life uses Claude Code on the computer (running Anthropic's installer from `claude.ai` if missing). For Codex, Life installs a private copy from npm, verifies the publisher's signature, and gives it its own folder and sign-in. In both cases, the CLI holds the sign-in and sends the requests. For OpenRouter, the browser returns a one-time code that the host exchanges for a key with a $20 spending limit and stores in a private file.
3. **Check subscription usage.** Before running background work on a subscription, the host queries usage through Claude Code's usage command or Codex's local interface at no model cost, using the fullest active time window. When usage exceeds 75% (configurable), older history reading, imports, daytime memory updates, and optional nightly steps pause until the window resets. New messages are still checked at one group per hour so deadlines are not missed, and the main nightly steps continue. If usage cannot be read, older history continues in small batches. Because the owner may use the same subscription elsewhere, this check reserves capacity without guaranteeing it. OpenRouter uses a monthly spending limit instead. See [History import into memory](history.md).
4. **Select model and effort.** Host code picks the model and reasoning effort for the task based on the chosen tier or OpenRouter model (see [Memory model tiers](#memory-model-tiers)).
5. **Run a tool-free call.** The model receives fixed instructions and source material—messages, notes, recorded words with names, and images from message files—and can return only text. A pattern filter removes lines that look like passwords, codes, card numbers, and bank account numbers first, though pattern matching can miss some. Because Claude Code and Codex normally read files and run commands, Life launches them in a fresh empty temporary folder with tools, extensions, owner settings, and Life's other keys disabled, and instructs them to keep no session; the folder is deleted afterwards. Codex must also pass a local test proving its tools are off, or Life refuses to use it. Prompts and replies are usually kept on the computer for inspection. At most 4 memory calls run concurrently on a subscription, or 32 with an API key. See [Security and privacy](security.md).
6. **Route explicitly by host (OpenRouter).** With an API key, Life names one exact host per request and prevents OpenRouter from picking another. If a host sends nothing for 5 minutes, drops the connection, is overloaded, or returns an unusable reply, Life tries the next host in the list itself—OpenRouter only switches hosts before a reply starts, and a host had previously failed mid-reply. Payment or key errors do not fail over, and the next host always belongs to the same service.
7. **Enforce OpenRouter retention rules.** `openrouter.ai` forwards the instructions, text, and images to the named host. Life asks hosts to decline data collection and, whenever OpenRouter lists hosts for a model with no routine storage, restricts calls to those hosts and requests zero data retention. Life relies on that list; see [what zero retention covers and its exception](../../privacy-and-security/what-leaves-your-computer.md). A model without zero-retention hosts receives nothing until the owner explicitly selects it in the app, where it is marked. If a chosen model loses its zero-retention hosts, Life pauses it until the owner keeps it or selects another. Life refreshes OpenRouter's public list every hour (sending no key or personal data); if the list is unavailable, only the default model runs on fixed hosts: DeepInfra and Morph, or Modal and Fireworks first for **Fastest**.
8. **Validate the reply.** A reply must be complete, readable data and, with an API key, come from the exact host requested. Refusals, errors, truncated or malformed replies, and replies from a different host are rejected. Failures are logged by kind (such as "timed out") and never with the model's words, which could echo private text. The source material stays unread for a later run, and no other provider is called. Factual accuracy is checked separately by matching quotes against sources. See [Fact extraction](facts.md).
9. **Record cost and enforce the monthly limit.** The host records token counts and source counts for every call, keeping billed dollars separate from estimated subscription value (calculated at list prices for comparison, never added to billed dollars). If a price is missing, the total is marked incomplete instead of guessed. When billed dollars reach the monthly limit, older history reading and imports pause until the next month or until the owner raises the limit, and background agent work starts 60 minutes later than usual; the owner's own questions never wait. No limit applies unless set; choosing OpenRouter in setup sets $20. See [Message triage and agent start](attention.md).

## Providers, agent accounts, and local models

- **Claude (`api.anthropic.com`)**: Anthropic receives instructions, text, and images through Claude Code on the owner's subscription, and Claude Code sends its own usage statistics. Retention follows the owner's agreement with Anthropic; Life cannot set zero retention on a subscription.
- **Codex (`chatgpt.com`)**: OpenAI receives instructions, text, and images through Codex on the owner's ChatGPT subscription, and Codex sends its own usage statistics. Web search is turned off for memory calls. Retention follows the owner's agreement with OpenAI.
- **Agent accounts**: Ask Life and registered agents run with tools on Claude Code (Anthropic), Codex (OpenAI), or Pi (that account's provider), which receives the conversation, attached files, and tool results. During initial setup, Claude and Codex use that subscription for agents, OpenRouter uses Pi, and the combined option uses Claude for agents with OpenRouter for memory. Changing the memory provider later leaves the agent account unchanged. The owner can name a backup account for Ask Life so a conversation (with its earlier turns) continues there if the main account hits a limit; without that choice nothing moves, and memory has no backup account. See [Agent turns and waits](agent-work.md).
- **Local models**: Speech transcription runs locally via Parakeet by default. On a Mac, Qwen3.5-9B describes photos from the photo library so photos never leave the machine, and EmbeddingGemma-300M computes semantic search embeddings; the resulting text can still go to the chosen AI provider like any other text. Both Mac model files download from Hugging Face (which sees only the download) and are verified against a fixed fingerprint before use. Cloud speech is off by default; if enabled (either for languages Parakeet does not support or for all speech), audio goes to Microsoft's MAI model on Azure via OpenRouter with zero retention requested. See [Recording transcription](transcription.md).

## Next steps

- [AI models and spending](../../agents-and-ai/ai-models-and-spending.md#privacy-and-security): privacy and security summary for AI accounts and spending limits
- [How it works](../how-it-works.md): full map of Life's internal mechanisms
