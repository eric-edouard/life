---
title: What leaves your computer
description: External services that receive data from Life, what each receives, its default state and how to turn it off.
code:
  - SECURITY.md
  - apps/server/src/core/redact.ts
  - apps/server/src/core/developer-reporting.ts
  - apps/server/src/models/providers/*.ts
  - apps/ios/Life/Settings/Areas/PrivacyPage.swift
  - apps/ios/Kit/Sources/LifeNavigation/Navigation/PrivacyFacts.swift
---

Your memory stays on your computer. Life sends parts of it to the services below. Each table says what a service receives and how to stop it. On your phone, **Settings**, **Privacy** shows what Life holds from each source and which companies receive something now.

<!-- visual: what-leaves -->

## AI and speech

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| Your AI provider: Claude, ChatGPT, OpenRouter or allmodels.io | Text from your sources, your questions, files, and what agents read | Off until you choose one | Choose another provider, or turn off the feature that uses it |
| An assistant you connect, such as ChatGPT or Claude | The memory, chats, files and other results it asks for | Off until you connect one | **Revoke** it in **Settings**, **Security**, **Connected apps** |
| Transcription by Microsoft, through OpenRouter | Recordings, and up to 100 spelling hints: your **Custom words**, then names and nicknames of people Life knows | Off | Set **Speech to text** to **On your computer**. On iPhone, also set **“Hey Life” questions** |

Life removes payment card numbers, IBANs and labelled secrets from the text it prepares for AI. The filter matches known patterns. It can miss a secret written another way. It does not check images, PDFs or files an agent opens.

How long a provider keeps your data depends on the provider. With OpenRouter, Life asks for hosts that keep nothing, unless you accept a model marked **May keep a copy** or **Couldn’t check**. allmodels.io ignores that request.

## Messages and accounts

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| Messaging networks you link | Your sign-in, messages you approve, reactions and edits | Off | Sign out of the network |
| Google | Requests for the mail, calendar, contacts and tasks you connect, emails you approve and events you add | Off | Disconnect Google |
| 1Password | Requests for logins in the one vault you connect | Off | Disconnect 1Password |

Read receipts and typing indicators are off for each network until you turn them on.

## Your phone and Life's relays

| Service | Receives | Can it read your content? |
| --- | --- | --- |
| Phone relay, run by iroh | Encrypted traffic, IP addresses, times and volume | No |
| Life's web relay | Encrypted traffic, your web address name, your computer's connection ID, proof of the phone app, IP addresses and volume | No |
| Let's Encrypt, public certificate logs and Life's DNS provider | Your web address name, which becomes public | No |
| Life's push relay, Apple and Google | The phone's push token, the type and priority of a notification, and IDs | No |
| Life's push relay and Apple, for Live Activities on iPhone | Your question, Life's current step, the first line of the answer or why it ended, times, the question's ID, whether Life waits for your Face ID, and agent task titles, steps and providers | Yes |
| Cloudflare, Google and Quad9 name servers | A request for the phone relay's address, and your IP address, when your network's own name servers don't answer | No |

**Away from home** (**Remote access** on Android) in **Settings**, **Computer**, **Connection and setup**, **Connection** turns off the web address. Turning off Live Activities for Life in iPhone Settings stops them from appearing. Life may still send updates through the relay for a while.

## From your phone

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| Apple Maps, on iPhone | Coordinates, to find the name of a place | On with location recording | Remove Life's location permission |
| Siri, on iPhone | Your question, Life's answer, close contacts' names and details about a person you ask about | On | **Siri** in **Settings** |

## Updates and reports

| Service | Receives | Default | Turn it off |
| --- | --- | --- | --- |
| GitHub, for updates | Your IP address, when Life checks for updates | On | **Updates** in **Settings**, **Computer** |
| Hugging Face, for search by meaning | Your IP address, when the model is downloaded | On | **Search by meaning** in **Settings**, **AI usage**, **Accounts and models** |
| Hugging Face, for photo descriptions on a Mac | Your IP address, when the model is downloaded | On when Photos is a source | Turn off Photos in **Settings**, **Privacy**, **Data sources** |
| Hugging Face and GitHub, for speech and speaker recognition | Your IP address, when the models and their code are downloaded | Automatic on Macs that can transcribe locally, otherwise when speech is set up | Skip the speech step during setup. Macs that can transcribe locally have no switch for this download |
| GitHub, for iMessage reactions, edits and unsends | Your IP address, when the tool is downloaded | Off | Do not [unlock those actions](../messaging/imessage.md) |
| Astral, PyPI, npm and Anthropic | Your IP address, when speech or agent programs are installed | Off until you use them | Do not install those features |
| PostHog, in the EU | Your IP address, platform, errors, feature counts and setup steps, under random IDs | On | **Usage and diagnostics** in **Settings**, **Privacy**, **People and services**, or on the first setup screen |
| Google, for the nightly report by email | The full report, from your own Google account to itself | Off | **Computer alerts** in **Settings**, **Interruptions**, **Alerts and wording** |
| Your cloud storage | Encrypted backup files | Off | **Backup** in **Settings**, **Computer** |
| Google Fonts | Your IP address, when you open the page that connects an assistant | On | No setting |

Life's reports to PostHog leave out message text, names and email addresses.

## What this list does not cover

An agent with full access can contact any service from your computer. So can a plugin you install, and a website you let an agent sign in to. Life cannot list those requests in advance. See [Agent limits and approvals](agent-limits-and-approvals.md).

Next: [Storage and encryption](storage-and-encryption.md).
