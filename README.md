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
  <a href="#maps">Maps</a>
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

### Yours alone

Your memory is plain text in a folder on your own computer, and nothing of it goes to us. The only text that leaves
goes to the AI you pick, to read your day, and to the services you turn on yourself, each named in
[what leaves your computer](SECURITY.md#what-leaves-the-mac). Don't take our word for it. Give this to your own coding agent in a clone
of this repository:

```text
Audit this project: will any of my data leak? Is it safe? Read SECURITY.md, then check it against the code: every
host the code calls, what each one is sent, and how to turn it off.
```

Every host Life talks to, and how to turn it off: [SECURITY.md](SECURITY.md#what-leaves-the-mac). A test fails when
the code calls one that isn't listed there.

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
dinner end up in one place. Your phone reaches that computer directly, encrypted end to end. Life drafts a message, and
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

## Maps

[**Product map**](https://eric-edouard.github.io/life/product.html) · what Life can do.
[**Technical map**](https://eric-edouard.github.io/life/technical.html) · how the code does it.
[**How it works**](https://eric-edouard.github.io/life/how.html) · 37 mechanisms, step by step: Hey Life, how messages arrive, how Life decides, the private connection, security and more.

<a href="https://eric-edouard.github.io/life/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="floorplan/images/product-dark.png">
    <img src="floorplan/images/product-light.png" alt="The Product map: Capture, Memory and Ask Life as the main parts, then work and messages, then control and setup, each with its features." width="100%">
  </picture>
</a>

<a href="https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Ahey-life">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="floorplan/images/hey-life-dark.png">
    <img src="floorplan/images/hey-life-light.png" alt="How Hey Life works: from the live sound of the pendant to the answer on the phone, in nine numbered steps." width="100%">
  </picture>
</a>

The switch at the top opens the same place on another map. [How the maps are made](floorplan/README.md).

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
