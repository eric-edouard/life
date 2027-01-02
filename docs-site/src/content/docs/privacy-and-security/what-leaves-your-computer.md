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

Life stores your memory locally on your computer and sends parts of it to external services only for features you enable. The tables below list every service Life can contact, what each receives, its default state, and how to turn it off.

To check what your own installation holds from each source and which services your current settings allow, open **Settings → Privacy** on your phone.

<!-- visual: what-leaves -->

## AI and speech

Choose **Set up later** on a new computer to pair your phone without connecting an AI provider; memory processing and Ask Life wait until you connect one. Once you connect AI, Life can process your connected sources in the background. Cloud speech has its own setting.

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| The AI provider you choose (such as Claude, ChatGPT, or OpenRouter) | Questions, messages, emails, notes, recent Phone and FaceTime call logs (who and how long), photos and PDF pages from chats, files agents read, and location, sleep, and workout details if connected | Off until you choose one | Choose another provider, or turn off the feature that uses it |
| A connected assistant (such as ChatGPT or Claude) | The memory, chats, files, and other results it requests | Off until you connect one | Tap **Revoke** in **Settings → Security → Connected apps** |
| Transcription by Microsoft, through OpenRouter | Recordings, plus up to 100 spelling hints: your **Custom words**, then names and nicknames of people Life knows | Off | Set **Speech to text** to **On your computer**; on iPhone, also set **“Hey Life” questions** |

Cloud transcription incurs additional cost:

- **Cloud**: Can send entire recordings for transcription.
- **Cloud for some languages**: Sends segments Life identifies as needing cloud transcription. Language detection can occasionally misidentify a segment.
- **Dictation and Hey Life**: These settings also apply when your phone asks your computer to finish dictation. **“Hey Life” questions** has its own setting; if you choose cloud speech there, Life can send audio from the greeting to the end of the recording block even when other speech stays local.

> **Note:** Life removes payment card numbers, IBANs, and labelled secrets from text it prepares for AI. Because this filter matches known patterns, it can miss secrets written in other formats, and it does not scan images, PDFs, or files an agent opens directly.

### AI provider retention

Claude and ChatGPT apply the retention terms of your account. With OpenRouter, Life requests zero data retention whenever the host reports that policy. If your chosen model may keep a copy, Life suggests an alternative when available, waits for your approval before using the model, and checks again if the policy changes. Life cannot inspect a provider's systems.

Under [OpenRouter’s zero data retention policy](https://openrouter.ai/docs/guides/features/zdr), OpenRouter and the model host process your request without normally storing prompts or replies afterward, though OpenRouter may retain content flagged as possible child sexual abuse material for review, reporting, or legal preservation. Models marked **May keep a copy** carry different terms: a provider may retain even unflagged messages for abuse review, or make no retention promise.

## Messages and accounts

Read receipts and typing indicators remain off for each linked messaging network until you turn them on.

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| Messaging networks you link | Your sign-in, messages you approve, reactions, and edits | Off | Sign out of the network |
| Google | Requests for the mail, calendar, contacts, and tasks you connect, emails you approve, and events you add | Off | Disconnect Google |
| 1Password | Requests for logins in the single vault you connect | Off | Disconnect 1Password |
| Google reCAPTCHA, hCaptcha, or Cloudflare Turnstile | Your IP address, browser details, page address, and puzzle presses when a sign-in or public page shows a CAPTCHA (never your password) | Off until you solve a CAPTCHA | Decline or skip the card |

## Your phone and Life's relays

| Service | Receives | Can it read your content? |
| --- | --- | --- |
| Phone relay (run by iroh) | Encrypted traffic, IP addresses, times, and volume | No |
| Life's web relay | Encrypted traffic, your web address name, your computer's connection ID, proof of the phone app, IP addresses, and volume | No |
| Let's Encrypt, public certificate logs, and Life's DNS provider | Your web address name, which becomes public | No |
| Life's push relay, Apple, and Google | The phone's push token, the type and priority of a notification, and IDs | No |
| Life's push relay and Apple (for Live Activities on iPhone) | Push token, topic, size, event, priority, generation, sequence, timing, a fixed start alert, and an AES-256-GCM encrypted snapshot (decrypted only by that iPhone) | No |
| Cloudflare, Google, and Quad9 name servers | A request for the phone relay's address and your IP address when your network's own name servers do not answer | No |

To disable your web address, turn off **Away from home** (**Remote access** on Android) in **Settings → Computer → Connection and setup → Connection**. Turning off Live Activities for Life in iPhone Settings makes the app clear that phone's Live Activity tokens on your computer so Life stops sending updates; if the phone is offline, it clears them when it reconnects.

## From your phone

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| Apple Maps (on iPhone) | Coordinates, to find the name of a place | On with location recording | Remove Life's location permission |
| Siri (on iPhone) | Your question, Life's answer, close contacts' names, and details about a person you ask about | Off | Turn off **Siri** in **Settings** |

## Updates and reports

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| GitHub (for updates) | Your IP address, when Life checks for updates | On | Turn off **Updates** in **Settings → Computer** |
| Hugging Face (for search by meaning) | Your IP address, when the model is downloaded | On | Turn off **Search by meaning** in **Settings → AI usage → Accounts and models** |
| Hugging Face (for photo descriptions on a Mac) | Your IP address, when the model is downloaded | On when Photos is a source | Turn off Photos in **Settings → Privacy → Data sources** |
| Hugging Face and GitHub (for speech and speaker recognition) | Your IP address, when the models and their code are downloaded | Only after you agree to download them (computers that already have them keep working without asking again) | Tap **Not now** when asked in **Settings → Computer → Speech** (or skip the speech step on Windows) |
| GitHub (for iMessage reactions, edits, and unsends) | Your IP address, when the tool is downloaded | Off | Do not [unlock those actions](../messaging/imessage.md) |
| Astral, PyPI, npm, and Anthropic | Your IP address, when speech or agent programs are installed | Off until you use them | Do not install those features |
| PostHog (in the EU) | Your IP address, platform, errors, feature counts, and setup steps, under random IDs | Off | Turn off **Usage and diagnostics** in **Settings → Privacy → People and services**, or on the first setup screen |
| Google (for the nightly report by email) | The full report, sent from your own Google account to itself | Off | Turn off **Computer alerts** in **Settings → Interruptions → Alerts and wording** |
| Your cloud storage | Encrypted backup files | Off | Turn off **Backup** in **Settings → Computer** |

Life's reports to PostHog omit message text, names, and email addresses. Earlier versions enabled these reports automatically, so check each switch under **Usage and diagnostics**.

## What this list does not cover

An agent with full access can contact any service from your computer. Installed plugins and websites you sign an agent in to can do the same, and Life cannot list those requests in advance. See [Agent limits and approvals](agent-limits-and-approvals.md).

## Next steps

- [Storage and encryption](storage-and-encryption.md): see where Life stores data locally and how folder and backup encryption work
- [Agent limits and approvals](agent-limits-and-approvals.md): review what full-access and isolated agents can contact and change
- [Remote access and public links](remote-access-and-public-links.md): inspect how relays, connected assistants, and published links reach your computer
