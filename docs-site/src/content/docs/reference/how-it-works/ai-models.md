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

Routes model calls to the owner's chosen AI provider, enforces spending and usage limits, and handles provider failures.

Life has no AI account of its own. The owner chooses who builds the memory: Claude or ChatGPT with an existing subscription, or OpenRouter with the owner's own key. That company receives the text Life has to understand. Agents have a separate choice.

Memory calls run without tools so message text cannot trigger actions. Background work pauses at 75% of a subscription window so interactive questions keep capacity.

Life never changes the provider by itself for memory work. If the chosen one fails, the work waits and the failure is recorded.

The default is Claude at the lightest level. Memory work on a subscription adds no bill. OpenRouter is billed by use, and setup then sets a limit of 20 dollars a month. Some small models run on the computer itself and send nothing.

## Steps

1. **Provider selection** (You): The owner chooses Claude, Codex or OpenRouter for the memory. Claude is the default.

   Setup also offers OpenRouter for memory with Claude for agents. The owner can choose a separate provider for older history.

   Changing the provider does not read everything again. Each stored result names the model and the instructions that made it, but the choice of the provider alone makes no result outdated.

   Claude and Codex use an existing subscription. OpenRouter charges per use.

2. **Sign-in** (Computer): The owner signs in on the provider's own page in the browser. Life sees no password.

   With Claude, Life uses the Claude Code program on the computer and its own sign-in. If the program is missing, setup runs Anthropic's installer from claude.ai. With Codex, Life installs a private copy from npm, checks the publisher's signature, and gives it a folder and a sign-in of its own. In both cases the program holds the sign-in and sends the requests.

   With OpenRouter, the browser returns a one-time code to the computer. Life exchanges it for a key with a spending limit of 20 dollars and stores the key in a private file.

3. **Subscription usage check** (Computer): Background work pauses when more than 75% of the subscription is used, so that questions still get an answer.

   Life asks the provider's own program how much is used: Claude Code with its usage command, Codex through its local interface. This costs no model call. If there are several time windows, the fullest one counts. The 75% is a setting.

   Above it, reading of older history, imports, the updates of the memory during the day and optional steps of the night wait until the window starts again. New messages are still checked, one group an hour, so that a deadline is not missed. The main steps of the nightly run continue.

   If the usage cannot be read, reading of older history goes on in small parts. This check reserves an allowance but cannot promise one: the owner may use the same subscription elsewhere. OpenRouter uses a monthly spending limit instead of a subscription window. See [History import into memory](history.md).

4. **Model and effort selection** (Computer): Selects the model and reasoning effort for each task in code. Subscriptions default to the lightest level.

   On a subscription, one setting covers almost all memory work. “Economy” is the default: Haiku with Claude, or GPT-6.1 Sol at low effort with Codex. “Balanced” means Sonnet or medium effort, “High” means Opus or high effort.

   OpenRouter defaults to DeepSeek V4.1 Flash on hosts listed as having no routine storage. The owner can choose another model that supports images and reasoning and has enough context. Life marks models that may keep a copy. Life uses low reasoning effort for facts and episodes and high effort for pages. In a test, low effort produced about as many correct facts and half as many wrong ones as high effort.

   Finding the end of a “Hey Life” request always uses the fastest level. The model that grades Life's tests has its own fixed level, so that results stay comparable.

5. **Tool-free model call** (Computer): A model gets fixed instructions and the material, and can only return text. It cannot open files or act.

   The material is the owner's messages, notes, recorded words and the like, with names, and images from message files. Passwords, codes, card numbers and bank account numbers are hidden in source text first, and the words around them stay. That filter works by pattern and can miss one.

   Claude Code and Codex are normally programs that read files and run commands. For memory calls Life starts them in a new empty folder, with tools, extensions and the owner's own settings turned off, and without Life's other keys. The folder is deleted afterwards. Codex must also pass a test on the computer that proves its tools are off; otherwise it is not used.

   The question and the reply are usually kept on the computer, so that every result can be compared with what the model read. The programs themselves are told to keep no session. At most 4 such calls run at once, or 32 with a key. See [Security and privacy](security.md).

6. **Explicit host routing** (Computer): With a key, Life names the exact host that may answer, and asks the next one only if the first fails.

   OpenRouter forwards the request to a company that runs the model, called a host. Life names one host per request and prevents OpenRouter from choosing another.

   If a host sends nothing for 5 minutes, breaks off, is overloaded or returns an unusable reply, Life tries the next host in the list. Life does this itself, because the service changes hosts only before a reply has begun, and one host had failed in the middle of one. Payment or key problems are not tried elsewhere, since another host would not help.

   The next host always belongs to the same service.

7. **OpenRouter** (Outside service): openrouter.ai passes the call to one named host. The default model uses hosts listed for zero retention.

   OpenRouter receives the instructions, the text and the images, and passes them to the host. Life asks hosts to decline data collection. When OpenRouter lists hosts for that model with no routine storage, Life uses only those hosts and requests zero data retention. Life relies on that list. See [what zero retention covers and its exception](../../privacy-and-security/what-leaves-your-computer.md).

   A model without such a host may keep a copy. It receives nothing until the owner chooses it in the app, where it is marked. If a chosen model loses its zero-retention hosts, Life pauses it and the owner keeps it or chooses another.

   Life reads OpenRouter's public list again after one hour. Without the list, only the default model runs, on fixed hosts: DeepInfra and Morph, or Modal and Fireworks first for “Fastest”. Reading the list sends no key and no personal data.

8. **Reply validation** (Computer): A reply must be complete, readable data. With a key, it must also come from the host that was asked.

   A refusal, an error, a reply that breaks off or one that is not in the expected form is not used. A reply from another host than the one named is refused too, even if it is good.

   A failure is recorded with its kind, such as “timed out”, and never with the model's words, because these could repeat a private message. The material stays marked as unread, and a later run tries again. No other provider is asked instead.

   Whether the content is true is a separate question. For facts, code compares each quote with the source. See [Fact extraction](facts.md).

9. **Cost and monthly limit** (Stored on your computer): Billed dollars and the estimated value of subscription use are recorded apart. Only dollars count for the limit.

   Every call records its tokens and which sources it read, as counts. OpenRouter reports the price of each reply. For a subscription, Life calculates what the same use would cost at list prices. This is a comparison, not a bill, so the two are never added. If a price is missing, the sum is marked as incomplete instead of guessed.

   When the billed dollars reach the monthly amount, reading of older history and imports stop until the next month, or until the owner raises the amount. Agents' background work starts 60 minutes later than usual. The owner's own questions do not wait.

   There is no limit unless the owner sets one. Choosing OpenRouter in setup sets 20 dollars. See [Message triage and agent start](attention.md).

## Other paths

- **Claude** (Outside service): Anthropic (api.anthropic.com) receives the calls through Claude Code, on the owner's subscription.

   Anthropic receives the instructions, the text and the images of each call. Claude Code also sends its own usage statistics.

   What Anthropic keeps, and for how long, follows from the owner's agreement with Anthropic. Life cannot set it for a subscription and makes no promise about it. This is a difference from OpenRouter, where Life can request zero retention when the model has a host that offers it.

- **Codex** (Outside service): OpenAI (chatgpt.com) receives the calls through the Codex program, on the owner's ChatGPT subscription.

   OpenAI receives the same as Anthropic would: instructions, text and images. Codex also sends its own usage statistics. Web search is turned off for these calls.

   As with Claude, what OpenAI keeps follows from the owner's agreement with OpenAI, not from Life.

- **Agent accounts** (Computer): Ask Life and the agents run on their own chosen account: Claude Code, Codex or Pi. They have tools.

   An agent has to act, so it is not limited to one question without tools. Its provider receives the conversation, attached files and the results of the tools it used. With Claude Code that is Anthropic, with Codex it is OpenAI, and with Pi the provider of that account.

   During initial setup, Claude and Codex use the chosen subscription for agents. OpenRouter uses Pi for agents. The combined option uses Claude for agents and OpenRouter for memory. Changing the memory provider later leaves the agent account unchanged.

   The owner can name a backup account for Ask Life. If the main account has reached a limit, the conversation, with its earlier turns, can then continue there. Without that choice nothing is moved. The memory has no backup account. See [Agent turns and waits](agent-work.md).

- **Local models** (Computer): Transcribes speech on the host by default. On a Mac, photo descriptions and semantic search embeddings also run locally.

   Parakeet writes the words of recordings. On a Mac, Qwen3.5-9B describes photos from the photo library, so the photos themselves never leave, and EmbeddingGemma-300M compares meaning for the search. The resulting words are then text like any other, and can go to the chosen provider.

   The files of these two models come from Hugging Face, which sees only the download. Life compares each file with a fixed fingerprint before use.

   Cloud speech is off by default. If the owner turns it on, the sound goes to Microsoft's MAI model on Azure through OpenRouter, with zero retention requested. That can be only the parts in a language Parakeet does not know, or everything. See [Recording transcription](transcription.md).

Privacy and security: [AI models and spending](../../agents-and-ai/ai-models-and-spending.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
