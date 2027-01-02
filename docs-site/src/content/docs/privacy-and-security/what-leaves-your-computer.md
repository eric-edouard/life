---
title: What leaves your computer
description: External services that receive data from Life, what each receives, its default state and how to turn it off.
code:
  - apps/server/src/host/settings/settings-gate.ts
  - apps/server/src/models/llm.ts
  - apps/ios/Kit/Sources/LifeSettingsMeta/AI/OpenRouterPicker.swift
  - docs/SECURITY.md
  - apps/server/src/host/processes/voice.ts
  - apps/push-relay/apns-request.ts
  - apps/server/src/core/redact.ts
  - apps/server/src/core/developer-reporting.ts
  - apps/server/src/models/providers/*.ts
  - apps/ios/Life/Settings/Areas/Privacy/PrivacyPage.swift
  - apps/ios/Kit/Sources/LifeSettingsMeta/Settings/PrivacyFacts.swift
---

Life stores your memory on your computer and sends parts of it to other services. Each table says what a service receives and how to stop it. On your phone, **Settings**, **Privacy** shows what Life holds from each source and which services your settings allow.

<!-- visual: what-leaves -->

## AI and speech

Choose **Set up later** on a new computer to pair your phone without connecting AI. Memory processing and Ask Life wait. Once you connect AI, Life can process your connected sources in the background. Cloud speech has its own setting.

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| The AI provider you choose, such as Claude, ChatGPT or OpenRouter | Questions, messages, emails, notes, recent Phone and FaceTime call logs (who and how long), photos and PDF pages from chats, files agents read, and location, sleep and workout details if connected | Off until you choose one | Choose another provider, or turn off the feature that uses it |
| An assistant you connect, such as ChatGPT or Claude | The memory, chats, files and other results it asks for | Off until you connect one | **Revoke** it in **Settings**, **Security**, **Connected apps** |
| Transcription by Microsoft, through OpenRouter | Recordings, and up to 100 spelling hints: your **Custom words**, then names and nicknames of people Life knows | Off | Set **Speech to text** to **On your computer**. On iPhone, also set **“Hey Life” questions** |

Cloud transcription costs extra. **Cloud** can send whole recordings. **Cloud for some languages** sends parts that Life identifies as needing cloud transcription. It can misidentify a language. These settings also apply when your phone asks your computer to finish dictation. **“Hey Life” questions** has its own setting. If you choose cloud speech there, Life can send audio from the greeting to the end of the recording block even when other speech stays local.

Life looks for and removes payment card numbers, IBANs and labelled secrets from the text it prepares for AI. The filter matches known patterns. It can miss a secret written another way. It does not check images, PDFs or files an agent opens.

Claude and ChatGPT apply the terms of your account. With OpenRouter, Life asks for zero retention when the host reports that policy. It suggests an alternative when available if your choice may keep a copy. Life waits for your approval before using that model and checks again if the policy changes. Life cannot inspect the provider’s systems.

Under [OpenRouter’s zero data retention policy](https://openrouter.ai/docs/guides/features/zdr), OpenRouter and the model host process your request. Prompts and replies aren’t normally stored afterward. OpenRouter may keep content flagged as possible child sexual abuse material for review, reporting or legal preservation.

Models marked **May keep a copy** have different terms. A provider may keep even unflagged messages to check for abuse, or it may make no retention promise.

## Messages and accounts

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| Messaging networks you link | Your sign-in, messages you approve, reactions and edits | Off | Sign out of the network |
| Google | Requests for the mail, calendar, contacts and tasks you connect, emails you approve and events you add | Off | Disconnect Google |
| 1Password | Requests for logins in the one vault you connect | Off | Disconnect 1Password |
| Google reCAPTCHA, hCaptcha or Cloudflare Turnstile | Your IP address, browser details, page address and puzzle presses when a sign-in or public page shows a CAPTCHA (never your password) | Off until you solve a CAPTCHA | Decline or skip the card |

Read receipts and typing indicators are off for each network until you turn them on.

## Your phone and Life's relays

| Service | Receives | Can it read your content? |
| --- | --- | --- |
| Phone relay, run by iroh | Encrypted traffic, IP addresses, times and volume | No |
| Life's web relay | Encrypted traffic, your web address name, your computer's connection ID, proof of the phone app, IP addresses and volume | No |
| Let's Encrypt, public certificate logs and Life's DNS provider | Your web address name, which becomes public | No |
| Life's push relay, Apple and Google | The phone's push token, the type and priority of a notification, and IDs | No |
| Life's push relay and Apple, for Live Activities on iPhone | Push token, topic, size, event, priority, generation, sequence, timing, a fixed start alert, and an AES-256-GCM encrypted snapshot (decrypted only by that iPhone) | No |
| Cloudflare, Google and Quad9 name servers | A request for the phone relay's address, and your IP address, when your network's own name servers don't answer | No |

**Away from home** (**Remote access** on Android) in **Settings**, **Computer**, **Connection and setup**, **Connection** turns off the web address. Turning off Live Activities for Life in iPhone Settings makes the app clear this phone's Live Activity tokens on your computer, and Life stops sending updates. If the phone is offline, this happens when it reconnects.

## From your phone

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| Apple Maps, on iPhone | Coordinates, to find the name of a place | On with location recording | Remove Life's location permission |
| Siri, on iPhone | Your question, Life's answer, close contacts' names and details about a person you ask about | Off | **Siri** in **Settings** |

## Updates and reports

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| GitHub, for updates | Your IP address, when Life checks for updates | On | **Updates** in **Settings**, **Computer** |
| Hugging Face, for search by meaning | Your IP address, when the model is downloaded | On | **Search by meaning** in **Settings**, **AI usage**, **Accounts and models** |
| Hugging Face, for photo descriptions on a Mac | Your IP address, when the model is downloaded | On when Photos is a source | Turn off Photos in **Settings**, **Privacy**, **Data sources** |
| Hugging Face and GitHub, for speech and speaker recognition | Your IP address, when the models and their code are downloaded | Only after you agree to download them (computers that already have them keep working without asking again) | Tap **Not now** when asked in **Settings**, **Computer**, **Speech** (or skip the speech step on Windows) |
| GitHub, for iMessage reactions, edits and unsends | Your IP address, when the tool is downloaded | Off | Do not [unlock those actions](../messaging/imessage.md) |
| Astral, PyPI, npm and Anthropic | Your IP address, when speech or agent programs are installed | Off until you use them | Do not install those features |
| PostHog, in the EU | Your IP address, platform, errors, feature counts and setup steps, under random IDs | Off | **Usage and diagnostics** in **Settings**, **Privacy**, **People and services**, or on the first setup screen |
| Google, for the nightly report by email | The full report, from your own Google account to itself | Off | **Computer alerts** in **Settings**, **Interruptions**, **Alerts and wording** |
| Your cloud storage | Encrypted backup files | Off | **Backup** in **Settings**, **Computer** |

Life's reports to PostHog leave out message text, names and email addresses. Earlier versions switched reports on automatically. Check each switch in **Usage and diagnostics**.

## What this list does not cover

An agent with full access can contact any service from your computer. So can a plugin you install, and a website you let an agent sign in to. Life cannot list those requests in advance. See [Agent limits and approvals](agent-limits-and-approvals.md).

Next: [Storage and encryption](storage-and-encryption.md).
