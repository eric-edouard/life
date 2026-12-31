<p align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="assets/readme/banner-dark.png"
    >
    <img
      src="assets/readme/banner-light.png"
      alt="Life. Your whole life, captured and remembered on your own computer. Then ask it anything, or plug in your own agent."
      width="100%"
    >
  </picture>
</p>

<p align="center">
  <a href="https://github.com/eric-edouard/life/actions/workflows/production.yml"
    ><img
      src="https://github.com/eric-edouard/life/actions/workflows/production.yml/badge.svg?branch=production"
      alt="Production: verified"
    ></a
  >
  <a href="#install"
    ><img
      src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20iPhone%20%C2%B7%20Android-1f2328?style=flat-square"
      alt="macOS, Windows, iPhone and Android"
    ></a
  >
  <a href="LICENSE"
    ><img
      src="https://img.shields.io/badge/license-MIT-59636e?style=flat-square&labelColor=1f2328"
      alt="MIT license"
    ></a
  >
  <a href="SECURITY.md#what-leaves-the-mac"
    ><img
      src="https://img.shields.io/badge/memory-on%20your%20computer-59636e?style=flat-square&labelColor=1f2328"
      alt="Memory on your computer"
    ></a
  >
</p>

<p align="center">
  <a href="#install">Install</a>
  &nbsp;·&nbsp;
  <a href="#how-it-works">How it works</a>
  &nbsp;·&nbsp;
  <a href="docs/README.md">Docs</a>
</p>

<br>

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="assets/readme/hero-dark.png"
  >
  <img
    src="assets/readme/hero-light.png"
    alt="Life on an iPhone: what waits on you this morning; what you and a friend decided about a trip, from a dinner conversation, a flight booking and a WhatsApp message; and whether your week matched your goals."
    width="100%"
  >
</picture>

### It captures your whole life

Life reads your messages, mail, notes, calls and photos where they already are, and keeps what the apps forget:
deleted messages and old versions of a note. Each source is a switch, so it reads only what you turn on. It works
best with a pendant that hears your conversations (a Limitless Pendant or an Omi), and works without one.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="assets/readme/capture-dark.png"
  >
  <img
    src="assets/readme/capture-light.png"
    alt="Sources as switches (a pendant, WhatsApp, iMessage, Mail, Apple Notes, calls, photos, Telegram, Instagram, Screen Time on; LINE, Messenger, LinkedIn, code and past AI chats off) beside an answer that joins a dinner conversation, a flight booking from mail and a WhatsApp message."
    width="100%"
  >
</picture>

What each source reads: [sources](docs/sources.md). The pendant: [set up voice](docs/use/voice.md). The chat
networks Life reads through its own bridges: [bridges](docs/use/bridges.md).

### It remembers, and shows where from

Every night Life works out what happened, who matters to you, where things stand with each of them and what is still
open. Ask it anything in the app, by text or by voice, and every answer quotes what it read, word for word.
Nothing is ready the first day: tonight Life reads your last 7 days, then every night after.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="assets/readme/answer-dark.png"
  >
  <img
    src="assets/readme/answer-light.png"
    alt="Asked whether the week matched the goals, Life answers 'Mostly, yes' with a table of each goal, a quote from a voice note and a link to a friend's birthday dinner."
    width="100%"
  >
</picture>

The models misread: a fact can name the wrong person or the wrong day. Check its source before you act on it, and
when Life is wrong, say so: your word is kept and wins. Tell it, in your own words, what it may not keep, and it
writes nothing of it from then on.

Without being asked, Life sends you a [nightly report](docs/use/settings.md#the-report-by-email) of what's new and
what you promised, tells you the day a source stops reading, and can put the appointments it reads in your messages
into your calendar. Your to-do list, in Apple Reminders or Google Tasks, changes only when you ask.

More questions to ask, with full answers: [examples](docs/examples.md). See [how Life stores data](docs/data-architecture.md) and [how memory is built](docs/architecture.md).

### Bring your own agent

Life is a memory, not another assistant you have to switch to. Plug the one you already use into it through Life's
MCP connector, and it answers from your life too, with the same sources.

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="assets/readme/agents-dark.png"
  >
  <img
    src="assets/readme/agents-light.png"
    alt="Life's memory, on your computer, reached through one MCP connector by ChatGPT, Claude, Grok, Hermes Agent, OpenClaw, Claude Code, Codex or any MCP client."
    width="100%"
  >
</picture>

Connect one: [connect your assistant](docs/use/connect.md). Agents that work for you in the background, started and
woken by Life: [your agents](docs/use/agent.md).

### Who can read your data?

Life stores your memory on your Mac or Windows PC. You can choose **Set up later** during setup and
pair your phone without connecting an AI account. Memory processing and Ask Life wait until you connect one.

Life can process connected sources in the background, including messages, email, notes, chat photos
and PDF pages, location and health information. You don’t have to ask a question first.

- **Claude or ChatGPT** receives that content under the terms of your account.
- **OpenRouter** also receives the content and forwards it to the selected model host. Life prefers hosts
  that report zero retention and suggests alternatives when a model may keep a copy. Using such a model
  requires your approval. [Zero retention](https://openrouter.ai/docs/guides/features/zdr) means no routine storage after processing.
OpenRouter and the host still see the request. OpenRouter may keep flagged content for review or legal reasons. See [AI privacy](SECURITY.md#what-leaves-the-mac).
- **Choosing AI during first setup** enables agents with Full Access. **Draft my replies** is on
  by default. Switch it off before choosing a provider to skip automatic drafts.
  Your agent’s provider can process the chat and related records before you see a draft. Sending that
  draft requires your approval. Look for **Draft replies** in phone settings.
- **Agent access** defaults to Full Access. [Isolated](SECURITY.md#agents) restricts new supported work
  to a private workspace and approved Life lookups. The selected model still receives what the agent reads
  into the conversation. Full Access agents and plugins can contact other services.
- **Speech** can stay local. Cloud transcription can send audio and names to Microsoft through OpenRouter.
  Local transcription alone doesn’t keep transcripts out of AI memory processing.

Life encrypts iPhone Live Activity text for the paired phone. Apple and Life’s push relay see delivery
metadata. [Deleting from memory](SECURITY.md#where-the-data-is) removes selected content from memory
reads. Copies can remain in source apps, archives, local history and backups.

See [Privacy and security](SECURITY.md) for pairing, Vault, disk encryption, download verification and
[what leaves your computer](SECURITY.md#what-leaves-the-mac).

To check the code yourself, give your coding agent this prompt in a clone of the repository.

```text
Audit this project: will any of my data leak? Is it safe? Read SECURITY.md, then check it against the code: every
host the code calls, what each one is sent, and how to turn it off.
```

## How it works

<picture>
  <source
    media="(prefers-color-scheme: dark)"
    srcset="assets/readme/how-dark.png"
  >
  <img
    src="assets/readme/how-light.png"
    alt="Capture, each a switch: your chats, mail and notes, what gets deleted, your conversations. Memory, on your computer: your days, the people in your life, what's open. Use, your pick: Life's app, your agent over MCP, messages you approve."
    width="100%"
  >
</picture>

Life runs on a computer of yours that stays on: a Mac, or a Windows PC. A model reads your
life a day at a time, every channel together, so the voice note, the WhatsApp thread and the mail about the same
dinner end up in one place. The connection between your phone and computer is encrypted end to end, even through a relay. Life drafts a message, and
it goes when you tap **Send**, or without a tap only where you told Life to send without asking.

You pay for the AI Life thinks with: your Claude or ChatGPT plan, or OpenRouter. Nothing else.

## Install

Life is in a private pilot. Choose the computer that will stay on.

- [Windows PC](docs/use/windows.md) · Install the pilot from your invitation and open setup from the system tray.
- [Mac](docs/use/install.md#on-your-mac) · Open the disk image and finish setup from the menu bar.

Then [install Life on your iPhone](docs/use/install.md#on-your-iphone) through TestFlight or on Android, and scan the code on your computer.

For development, follow the [Mac source build](docs/use/install.md#from-source) or [Windows packaging instructions](docs/releasing.md#windows-builds).

## Platforms

Life runs as twin hosts (**macOS** and **Windows**) and twin phone apps (**iOS** and **Android**). `—` marks OS-only capabilities.

### Computer (macOS & Windows)

| Feature | macOS | Windows |
| --- | :---: | :---: |
| Memory, MCP connector & registered agents | ✅ | ✅ |
| Local semantic search (`llama-server`) | ✅ | ✅ |
| Desktop Overview & Universal Settings UI | ✅ | ✅ |
| Messaging bridges & inline sign-in from menu bar / tray | ✅ | ✅ |
| Website / Vault sign-in cards | ✅ | ✅ |
| Remote computer screen, preview still & input control | ✅ | ✅ |
| Frozen-supervisor detection & recovery | ✅ | ✅ |
| Encrypted cloud backups & auto-updates | ✅ | ✅ |
| Connected Lives (peer-to-peer Life links) | ✅ | ✅ |
| Remember the screen (on-device screen text search) | ✅ | ✅ |
| Move Life (migrate between computers via backup) | ✅ | ✅ |
| Local dictation (`hearsDictation`) | ✅ | ✅ |
| Portrait virtual display ("Phone Screen") | ✅ | ❌ |
| Unlock from phone & phone-approved admin commands | ✅ | ❌ |
| Apple sources (iMessage, Apple Notes, Photos, Reminders) | ✅ | — |

### Phone & Watch (iOS & Android)

| Feature | iOS | Android |
| --- | :---: | :---: |
| Life thread, cards, drafts (including files) & multi-question blocks | ✅ | ✅ |
| Messaging (rooms, swipe-to-reply, reactions, read receipts, media) | ✅ | ✅ |
| Global Search (local + remote messages, answers & transcripts) | ✅ | ✅ |
| Connected Lives & Remember the screen controls | ✅ | ✅ |
| Voice, pendant (Omi & Limitless BLE), Hey Life & dictation | ✅ | ✅ |
| Remote computer screen, full control, unlock & admin approval | ✅ | ✅ |
| Home widget (avatars & next event) & earlier-draft comparison | ✅ | ✅ |
| Watch companion (pendant, waiting cards, next event & agent work) | ✅ | ✅ |
| Live status (Live Activities / ongoing live notification) | ✅ | ✅ |
| Animated Lottie stickers | ✅ | ⚠️ |
| Siri App Intents & on-device Library backup | ✅ | — |

## Documentation

[**hostedbyme.app/docs**](https://hostedbyme.app/docs) · how to use Life, how each mechanism works and how the code is built.

For expected behavior, read [every journey in OpenSpec](openspec/README.md) or [follow an example path](openspec/paths.md).

## Learn more

- [Install and update Life](docs/use/install.md) on your computer and iPhone.
- [Connect your assistant](docs/use/connect.md): ChatGPT, Claude, Claude Code and any MCP client.
- [See your computer from your iPhone](docs/use/computer-screen.md): its screen, your taps and your keyboard.
- [Unlock your Mac from your iPhone](docs/use/unlock.md): one tap behind Face ID.
- [Set up voice](docs/use/voice.md): a pendant, your conversations, and "hey Life".
- [What leaves your computer](SECURITY.md#what-leaves-the-mac), and how to report a vulnerability.
- [What comes next](docs/roadmap.md).
- [All of the docs](docs/README.md), from settings to how the memory is built.

## License

[MIT](LICENSE). Pull requests are welcome: [Contributing](CONTRIBUTING.md) has the commands, [AGENTS.md](AGENTS.md) the rules.

For developers distributing a fork, [Hosting services for a fork](docs-site/src/content/docs/reference/hosting-services-for-a-fork.md) covers replacing the default relays and release channels.
