---
title: Architecture
description: Programs, the connections between them, and where each part's code is.
code:
  - apps/server/src/core/life-processes.ts
  - apps/server/src/host/platform/host-platform-mac.ts
  - apps/server/src/host/platform/host-platform-windows.ts
  - apps/server/src/host/connector/connector-http.ts
  - apps/server/src/host/connector/mac-link.ts
  - apps/server/src/host/processes/voice.ts
  - apps/server/src/agent-service/agent-tool-port.ts
  - apps/server/src/agent-service/runtimes/t3/t3-server.ts
  - apps/server/src/voice-server/voice-server-call.ts
  - apps/server/src/sources/matrix/matrix-homeserver.ts
  - apps/server/src/core/embedder.ts
  - apps/voice-server/src/push/*.ts
  - apps/voice-identity/app.py
  - apps/web-relay/relay.ts
  - apps/push-relay/relay.ts
---

Life runs on your Mac or Windows PC as a local server paired with your phone apps. The repository is a Bun workspace split by runtime: the main server, the separate voice server, the phone and Mac apps, and two relays (a TLS passthrough web relay and a push relay).

## Programs in `apps/` and `packages/`

| Path | Runtime | What it does |
| --- | --- | --- |
| `apps/server/` | Bun, TypeScript | The main Life host: source readers, memory pipeline, MCP connector, plugin host and agent service. |
| `apps/voice-server/` | Bun, TypeScript | Separate process that owns pendant audio, transcription, speaker recognition and places. Life reads it only through its REST API (`apps/voice-server/openapi.json`). |
| `apps/voice-identity/` | Python | Local speech transcription, diarization and speaker embedding service called by the voice server. |
| `packages/voice-db/` | TypeScript | Database schema and migrations shared by the voice server. |
| `apps/ios/` | Swift | The iPhone app and the Mac Catalyst desktop app. Shared views live together; platform code is isolated in `Phone/` and `Mac/` folders. |
| `apps/android/` | Kotlin, Jetpack Compose | The Android phone app, with pendant capture, messaging, search and Ask Life. |
| `apps/mac/` | Swift | The macOS launcher and menu-bar host that supervises local processes and updates. |
| `apps/windows-screen/` | Rust | `life-screen` on Windows: streams the screen to the phone, takes its input and reads the words on screen. |
| `apps/web-relay/` | TypeScript | Passes TLS traffic to a host's public address without decrypting it; TLS ends on your computer. |
| `apps/push-relay/` | TypeScript | Delivers push tokens, types, priorities and IDs to Apple and Google (plus AES-256-GCM encrypted Live Activity snapshots on iPhone, with no plaintext fallback). |
| `apps/claude-plugin/` | Skill files | Skills that Life ships to the Claude app. |
| `apps/design/`, `apps/landing/` | TypeScript, HTML | A viewer for the design files, used in development, and the static pages at `hostedbyme.app`. |

## Running processes

One compiled program, `life`, runs most of the host as separate processes, one per subcommand. Life.app on macOS and `life.exe` on Windows start them and restart them after a crash.

| Process | What it does | Started by |
| --- | --- | --- |
| `life gateway` | Answers the phone, assistants and the desktop app. | Life.app or `life.exe` |
| `life watch` | Processes new messages and recordings as they arrive. | Life.app or `life.exe` |
| `life archive` | Copies source stores, keeping deleted and edited versions. | Life.app or `life.exe` |
| `life chat-sync` | Keeps chat lists and pages current. | Life.app or `life.exe` (on Windows only when the bridges are installed) |
| `life agent-service` | Starts and wakes agents, when agents are on. | Life.app or `life.exe` |
| Nightly run | Runs the memory steps that are due. | Life.app or `life.exe`, every 30 minutes |
| Embedded T3 server | Runs agent sessions with Codex, Claude or pi. | The agent service |
| Voice server, speech service, embedder | Recordings; local speech models; search vectors (llama.cpp). | launchd on macOS, `life.exe` on Windows |
| Bridges (Synapse and mautrix) | Connect messaging networks through a local Matrix server. | launchd on macOS, `life.exe` on Windows |
| `life-screen`, `life-eventkit`, `life-unlock` | Screen stream; calendar and reminders; Mac unlock. Windows has `life-screen` only. | The host, when needed |
| `life-recovery` (macOS) | Puts the previous app back when an update fails to start. | The update |

## Connections

The side in the first column opens the connection. Ports are on `127.0.0.1` unless stated, and are those of the first macOS user account; another account gets an offset.

| From | To | Protocol and route | Carries |
| --- | --- | --- | --- |
| Phone app | Gateway (port 46200) | MCP over HTTP, `POST /mcp`, inside the encrypted phone link (iroh) or over HTTPS | Tool calls: questions, answers, chats, settings |
| Phone app | Voice server, through the gateway | HTTP `/voice/*`, forwarded to port 47613 | Recordings, playback, dictation |
| Phone app | Gateway | HTTP `/computer-screen`, `/computer-screen/input` | Screen frames and input |
| Phone app | Pendant | Bluetooth Low Energy | Audio and button presses |
| Assistant | Web address | MCP over HTTPS with OAuth, `/mcp` | Tool calls |
| Web relay | Host (port 46203) | iroh; TLS ends on the host | Assistant and published-page traffic |
| Host | Web relay | iroh | Sign-up for a web address |
| Host | Voice server (port 47613) | REST; `GET /changes` is held open | New conversations, corrections, notification requests |
| Voice server | Gateway (port 46201) | HTTP `GET /paired-phones/status/<id>` | Whether a phone is still paired |
| Voice server | Speech service (port 47614) | HTTP with a shared secret | Audio, words and voice vectors |
| Voice server and host | Embedder (port 47615) | HTTP `POST /v1/embeddings` | Text to vectors |
| Voice server | Push relay, or Apple with your own key | HTTPS `POST /push` (relay) or `POST /3/device/<token>` (Apple) | Phone notifications (Android always uses the relay) |
| Host | Bridges (port 8008) | Matrix client API | Messages in and approved messages out |
| Gateway | Agent service (port 46202) | HTTP `POST /main-session` with a local key | Your requests to Ask Life |
| Agent service | Embedded T3 (port 46204) | HTTP and WebSocket | Agent turns |
| Agents | Agent service (port 46202) | MCP over HTTP with a per-turn token | Agent tool calls |
| Life.app | Host | Runs `life` commands; HTTP `/status/*` on port 46201 with a local key | Setup, status, network sign-in |
| Second Mac | Gateway | HTTPS `/satellite/*` | Screen words, photo details and the output of read-only file commands |
| Host | Plugins | JSON-RPC 2.0 over stdio | Plugin calls |
| Host | AI providers | The `claude` or `codex` program, or HTTPS to the AI provider the owner chose | Model calls |
| Voice server | AI providers, OpenRouter | The same model code; HTTPS | Optional names and summaries; cloud transcription, off by default |

The host processes share the data folder and SQLite stores, and memory writers take one lock.

## Parts of the host

| Part | Code in `apps/server/src/` | How it works |
| --- | --- | --- |
| Gateway, connector, pairing, published pages | `host/http/`, `host/connector/`, `host/artifacts/` | [Phone connection](how-it-works/private-connection.md), [assistant access](how-it-works/assistant-access.md) |
| Sources and archive | `sources/`, `host/processes/archive.ts` | [Message collection](how-it-works/messages-in.md) |
| Memory, search, corrections | `memory/`, `personal/`, `host/search/` | [Facts](how-it-works/facts.md), [pages](how-it-works/pages.md), [deletion](how-it-works/deletion.md) |
| Matters, appointments, to-do items, payments | `memory/matters/`, `memory/observer/`, `memory/appointments/`, `todo-list/`, `payments/` | [Matters](how-it-works/matters.md), [calendar](how-it-works/calendar-plans.md), [to-do list](how-it-works/to-do-list.md) |
| Owner requests, sends, notifications | `memory/needs-owner/`, `memory/owner-requests/`, `host/owner-requests/`, `phone-push/` | [Approved send](how-it-works/approved-send.md), [timing](how-it-works/notification-timing.md) |
| Agents | `agent-service/`, `agent-service-reads/`, `events/` | [Agent start](how-it-works/attention.md), [agent work](how-it-works/agent-work.md), [limits](how-it-works/agent-limits.md) |
| Messaging | `host/messaging/`, `host/bridges/` | [Message collection](how-it-works/messages-in.md) |
| Watcher, nightly run, report | `host/watcher/`, `host/night/`, `host/outputs/` | [Keeping Life running](how-it-works/keep-running.md) |
| Setup, settings, connected apps, plugins | `host/setup/`, `host/settings/`, `host/integrations/`, `host/site-sign-in/`, `plugins/` | [Website sign-in](how-it-works/website-sign-in.md), [plugin API](plugin-api.md) |
| Updates, backups, status, commands, macOS and Windows differences | `host/updates/`, `host/backups/`, `host/status/`, `host/commands/`, `host/platform/` | [Updates](how-it-works/updates.md), [backups](how-it-works/backups.md) |
| Model calls and record shapes | `models/`, `records/`, `wire/`, `core/` | [AI accounts and models](how-it-works/ai-models.md) |

## Parts of the voice server

The voice server is a separate process so that a crash or restart of the host does not stop it. It holds the original recordings.

| Part | Code in `apps/voice-server/src/` |
| --- | --- |
| API and the change feed | `app.ts`, `routes/`, `reads/`, `phone/` |
| Cutting uploaded sound into pieces | `cut/`, `thin-phone/` |
| [Transcription](how-it-works/transcription.md) | `transcribe/`; local models in `apps/voice-identity/` |
| [Speaker identification](how-it-works/speakers.md) | `speakers/`, `naming/`, `voices/` |
| Summaries and titles | `intelligence/`, `mac/` |
| [Hey Life](how-it-works/hey-life.md) | `wake/` |
| Search in recordings | `search/` |
| Notifications and alert mail | `push/` |
| Database, sound files, backups | `store/`, `keeping/`, `backup/`, `packages/voice-db/` |

## Parts of the phone apps

iPhone paths are in `apps/ios/`. Android paths are in `apps/android/app/src/main/kotlin/com/ericedouard/life/`.

| Part | iPhone | Android |
| --- | --- | --- |
| Navigation and design system | `Life/Root/`, `Life/DesignSystem/`, `LifeUI/` | `shell/`, `ui/`, `toasts/` |
| Ask Life conversation | `Life/Thread/`, `Life/Blocks/`, `Kit/Sources/LifeThreadState/` | `thread/`, `blocks/` |
| Owner requests and matters | `Life/Items/`, `Kit/Sources/LifeActions/` | `cards/`, `answers/`, `matters/` |
| Messaging and people | `Life/Messaging/`, `Life/People/`, `Life/Profile/` | `messaging/`, `people/` |
| Host connection | `Life/Connector/`, `Kit/Sources/LifeTransport/`, `Kit/Sources/MacLink/` | `connector/`, `maclink/`, `connection/`, `pairing/` |
| Pendant recording and upload | `Life/Pendant/`, `Life/Sync/`, `Kit/Sources/Capture/`, `Kit/Sources/Upload/` | `pendant/` |
| Hey Life and dictation | `Life/HeyLife/`, `Life/Dictation/` | `heylife/`, `dictation/`, `voice/` |
| Computer control | `Life/ComputerScreen/` | `screen/`, `unlock/` |
| Notifications, widgets, share sheet | `NotificationService/`, `Widgets/`, `Share/`, `Life/LiveActivity/` | `push/`, `home/`, `share/` |
| Setup and settings | `Life/Onboarding/`, `Life/Settings/` | `onboarding/`, `settings/` |

The Apple Watch app is in `apps/ios/Watch/`, the Wear OS apps in `apps/android/wear/` and `apps/android/watch/`. `apps/ios/LifeWire/` holds the Swift shapes of the host's answers, shared with Life.app.

## Parts of the desktop apps

| Part | Code |
| --- | --- |
| Life.app window, setup and menu bar | `apps/mac/Sources/LifeApp/` |
| Setup rules and process supervision (macOS) | `apps/mac/Sources/LifeAppCore/` |
| macOS helpers for calendar, reminders, screen and unlock | `apps/mac/Sources/` (`LifeEventKit/`, `LifeReminderKit/`, `LifeScreen/`, `LifeUnlock/`) |
| macOS update recovery | `apps/mac/Sources/LifeRecovery/`, `apps/mac/Sources/MacRecovery/` |
| Windows supervisor, tray, setup page, updates | `apps/server/src/host/windows/` |
| Windows screen helper | `apps/windows-screen/` |

## Server layers (`apps/server/src/`)

Code in `apps/server/src/` flows downward: each layer imports only from layers above it.

| Folder | Role |
| --- | --- |
| `core/`, `wire/`, `records/` | Shared utilities, locks, paths, non-stored wire shapes and Zod schemas for stored records. |
| `voice-server/` | Voice-server REST client. |
| `models/`, `phone-push/` | Model provider calls (with no tools or instruction files for memory steps) and phone push client. |
| `sources/`, `todo-list/`, `payments/` | Source readers, local archives, to-do backends (Apple Reminders or Google Tasks) and payments readers. |
| `memory/`, `personal/` | Units, episodes, observations, pages, situations, matters, search index, communication styles, personas and histories. |
| `plugins/`, `events/` | Local plugin loader, stdio JSON-RPC host and domain event streams. |
| `agent-service-reads/`, `host/`, `agent-service/` | Read-only agent views, HTTP/MCP gateway and the supervisor that starts and wakes agents on the embedded T3 server. |

## How data moves

1. Sources copy messages, mail and notes into local archives, or read them where they are (iMessage, Apple Mail). The voice server keeps the recordings.
2. The memory pipeline builds deterministic units, then runs tool-free model calls to produce episodes, observations, pages and situations.
3. The HTTP gateway serves the MCP connector (`/mcp`), phone sync and the Events extension.
4. When an agent runs, Life passes memory and priorities to the embedded T3 server and enforces approvals, budgets and send guards in code.

Privacy and security: [Overview](../privacy-and-security/overview.md) and [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).

Next: [Contributing](contributing.md).
