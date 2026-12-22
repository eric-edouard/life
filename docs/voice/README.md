<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/icon-dark.png">
  <img src="assets/icon-light.png" alt="Life" width="112" height="112">
</picture>

# Life Voice

**Everything your wearable recorder hears, kept safe on your iPhone and turned into conversations you can find, read
and replay, with the server on your own Mac.**

[![License: MIT](https://img.shields.io/badge/license-MIT-1b1d1f.svg)](../../LICENSE)
![iOS 27 · watchOS · macOS](https://img.shields.io/badge/platforms-iOS%2027%20·%20watchOS%20·%20macOS-1b1d1f.svg)
![Swift 6 · Bun · SQLite](https://img.shields.io/badge/stack-Swift%206%20·%20Bun%20·%20SQLite-1b1d1f.svg)
![Local-first](https://img.shields.io/badge/local--first-yes-1b1d1f.svg)

</div>

<!-- screenshot: the Pendant screen and a conversation, with the simulator's demo library (-fixtureLibrary) -->

## What it is

Life's voice layer replaces the companion app of a wearable recorder (a Limitless Pendant, or an Omi) with one you control. The
iPhone drains the recorder over Bluetooth, keeps every page on the phone before the recorder may delete it, and
uploads only the speech. A small server on your Mac transcribes it, groups it into conversations, recognizes who
spoke, and writes chapters, titles and summaries with your own ChatGPT or Claude subscription.

It is built for real days: distant voices, street noise, several languages in one sentence (English, French and Thai
are what it is tuned on), and a phone that is often offline. It never says it is recording when it can't prove it,
and it never pays twice for the same audio.

## Features

- **The Pendant screen:** is it recording, is the audio safe, what is still on the device, with honest "last known"
  states when the phone can't see it.
- **A library of conversations by day,** with transcripts in capture time, speakers, places, chapters and summaries,
  searchable by keyword offline and by meaning online.
- **Listening that follows the words:** the transcript lights as audio plays; tap a line to jump there.
- **Who spoke:** speaker recognition that only learns from your own answers, and one short list of voices to name.
- **Limitless Pendant controls:** hold the button to pause or resume recording.
- **Dictation stays out:** when you dictate to your Mac, the recorder hears it too; the voice server keeps that audio but never
  sends it to a transcriber or a model.
- **Glances:** widgets, Control Center, Shortcuts and a Watch app, each showing the recorder's last report with its
  age.
- **Your data, portable:** an open export format, encrypted daily backups of the server, and a read API for other
  programs such as [Life](https://github.com/eric-edouard/life).

## How it works

```mermaid
flowchart LR
  P(["Pendant or Omi"]) -- "Bluetooth" --> I["iPhone<br/>stores every page, uploads speech"]
  subgraph Mac["Your Mac · Life.app"]
    S["voice server<br/>SQLite · audio folder"]
    H["Mac helper"]
  end
  I -- "Mac link, tailnet or your domain" --> S
  S -- "speech blocks" --> E["Local or MAI<br/>transcription"]
  S <-- "who each voice is" --> C["Claude or ChatGPT<br/>your subscription"]
  H -- "when you dictate" --> S
  S -- "read API" --> R["Readers such as Life"]
  S -. "words, summaries" .-> I
```

- The phone acknowledges a page to the recorder (which then deletes it) only once the page is on disk and fsync'd.
- Speech goes up in fragments; the server closes them into short blocks, transcribes each block in the selected language mode, and
  places every word back in capture time.
- The server reads who each voice is on your own subscription, in an empty folder with no tools. When you are signed
  out or at your limit, it waits; there is no paid fallback.
- The phone keeps a local copy of everything it shows, so every screen opens at once, offline.

More in [docs/voice/architecture.md](architecture.md).

## Requirements

- An iPhone on iOS 27, and a Limitless Pendant or an Omi (firmware 3.0.20 or later; read the Omi's
  [custody warning](research/omi.md) first).
- A Mac that stays on, on macOS 15 or later, for the server.
- An [OpenRouter](https://openrouter.ai) key only for cloud speech (billed per hour).
- A ChatGPT subscription with the Codex CLI, or a Claude subscription with Claude Code, for summaries.
- A way for the phone to reach the Mac: [Tailscale](https://tailscale.com) on both (free), or a domain on Cloudflare.
- Optional: the [identity service](../../apps/voice-identity) for speaker recognition. Search by meaning runs on the Mac, no key.
- To build: Xcode 27, [XcodeGen](https://github.com/yonaskolb/XcodeGen) 2.46+, [Bun](https://bun.sh) 1.4, Homebrew's
  `librsvg`, and an Apple developer team to sign the app.

## Install

Build both from source (prebuilt, notarized releases are not published yet). The commands below run from Life's root.

```sh
git clone https://github.com/eric-edouard/life.git   # voice lives in Life's repo, in the root workspace
cd life
bun install
```

**The Mac: Life.app.**

Build it with `bun scripts/packaging/app.ts`:

```sh
bun scripts/packaging/app.ts          # builds Life.app (ad hoc signed without LIFE_SIGN_IDENTITY)
```

Move it to Applications and open it. To bring in earlier recordings, choose **Imports** → **Voice recordings…**
in Life’s menu. The phone reaches the Mac over the Mac link carried by its
pairing QR (iroh, encrypted end to end), and Life's connector for other clients goes on your tailnet with
`bun life connect`. Life.app then keeps the voice server and the Mac
helper running as launchd jobs (`apps/server/src/host/processes/voice.ts`), even while Life is closed. Under **Settings ›
Voice**, sign voice in to ChatGPT in the browser (Life carries its own Codex); with Claude, it uses the Claude Code login
Life already has. Turn on the daily backup and keep its password somewhere safe.

**The iPhone.**

```sh
bun run ios:project         # generates apps/ios/Life.xcodeproj
```

Set `DEVELOPMENT_TEAM` and `PHONE_BUNDLE_ID` in `apps/ios/project.yml` to your own (every id derives from the bundle
id), open the project in Xcode, pick your iPhone and run the `Life` scheme. Then point the iPhone's Camera at the QR
code Life's setup shows (later, **Pair an app…** in Life's menu) to pair it, and pair your recorder from
the Pendant screen.

## Usage

- **Status at a glance:** Life's menu shows **Voice** and **Pendant**, each with a dot, red when something is wrong
  ([set up voice](../../docs/use/voice.md)).
- **Pause processing:** Settings → Processing on the phone (transcription and AI, each on or off).
- **Switch the summary engine:** Settings → Processing → AI model on the phone, or Settings › Voice in Life.
- **Connect a reader:** `bun run --cwd apps/voice-server mint-token read` prints a token for a program that follows your
  conversations ([docs/voice/voice-source.md](voice-source.md)) and its hash: put `READ_TOKEN_HASH=<hash>` in
  `~/Library/Application Support/Life/voice/server.env`, then restart the voice server
  (`bun life voice stop`, then `bun life voice start`).
- **Export everything:** **Voice › Export recordings…** in Life's menu, or the phone's export
  ([docs/voice/formats.md](formats.md)).

## Development

See [Contributing](../../CONTRIBUTING.md) for isolated setup and [the check](../operations.md#the-check) for scope and prerequisites.

```sh
bun run check                                # affected checks
bun run check --full                         # all suites available on this platform
bun run fix                                  # format
bun run --cwd apps/voice-server test ./src/reads/feed-contract.test.ts
swift test --package-path apps/ios/Kit --scratch-path .build/kit
bun run --cwd apps/voice-server dev                # the server from a checkout, with apps/voice-server/.env (see .env.example)
```

In the simulator, Debug builds take `-fixtureLibrary` (a demo library with audio), `-fakePendant <scenario>`
(`healthyRecording`, `offlineBacklog`, `paused`, `busyElsewhere`, `bluetoothOff`, `corruptPage`,
`disconnectMidDrain`, `neverSetUp`) `-offline` and `-serverFlaky` (a server that fails intermittently). None of them exist in Release builds.

Contributor and agent rules, with the invariants no change may break: [AGENTS.md](../../apps/voice-server/AGENTS.md).

## Docs

|                                                    |                                                                               |
| -------------------------------------------------- | ----------------------------------------------------------------------------- |
| [Architecture](architecture.md)                    | The pieces, who owns what, how a page becomes a chapter, where a feature goes |
| [Decisions](decisions.md)                          | The choices that shape Life's voice layer and why                             |
| [Sync](sync.md)                                    | What the phone, the server and the Mac each own, and the feed                 |
| [Processing](processing.md)                        | From speech to words, conversations, speakers and summaries                   |
| [Transcription server](transcription-server.md)    | Jobs, paying once, running the server, export and backups                     |
| [Pendant](pendant.md)                              | The Bluetooth protocol, the drain, ACK and the button                         |
| [Hey Life research](research/hey-life.md)          | Asking after speaking, hands-free detection and battery tests                 |
| [Timeline](timeline.md)                            | Capture time, the speech rules and grouping                                   |
| [Formats](formats.md)                              | The export format and the raw backup                                          |
| [Providers](providers.md)                          | What each outside service sees and keeps                                      |
| [Voice-source contract](voice-source.md)           | The read API for other programs                                               |
| [Design](design.md)                                | The look and each screen                                                      |
| [The Mac helper](../../apps/voice-quiet/README.md) | How it runs, its sign-in, its log                                             |

## Security

Life's voice layer holds recordings of your life and of the people around you. Its threat model, where data and secrets live,
and how to report a vulnerability: [SECURITY.md](SECURITY.md). Recording people may need their consent where you live.

## License

[MIT](../../LICENSE)
