---
title: Architecture
description: Programs, server layers and folders of the codebase.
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
| `apps/windows-screen/` | Windows | Windows host helper for screen and desktop features. |
| `apps/web-relay/` | TypeScript | Passes TLS traffic to a host's public address without decrypting it; TLS ends on your computer. |
| `apps/push-relay/` | TypeScript | Delivers push tokens, types, priorities and IDs to Apple and Google (plus readable Live Activity text on iPhone). |

## Server layers (`apps/server/src/`)

Code in `apps/server/src/` flows downward: each layer imports only from layers above it.

| Folder | Role |
| --- | --- |
| `core/`, `wire/`, `records/` | Shared utilities, locks, paths, non-stored wire shapes and Zod schemas for stored records. |
| `models/`, `voice-server/`, `phone-push/` | Model provider calls (with no tools or instruction files for memory steps), voice-server REST client and phone push client. |
| `sources/`, `todo-list/`, `payments/` | Source readers, local archives, to-do backends (Apple Reminders or Google Tasks) and payments readers. |
| `memory/`, `personal/` | Units, episodes, observations, pages, situations, matters, search index, communication styles, personas and histories. |
| `plugins/`, `events/` | Local plugin loader, stdio JSON-RPC host and domain event streams. |
| `agent-service-reads/`, `host/`, `agent-service/` | Read-only agent views, HTTP/MCP gateway and the supervisor that starts and wakes agents on the embedded T3 server. |

## How data moves

1. Sources copy or read messages, mail, notes and recordings into local archives or the voice server.
2. The memory pipeline builds deterministic units, then runs tool-free model calls to produce episodes, observations, pages and situations.
3. The HTTP gateway serves the MCP connector (`/mcp`), phone sync and the Events extension.
4. When an agent runs, Life passes memory and priorities to the embedded T3 server and enforces approvals, budgets and send guards in code.

Privacy and security: [Overview](../privacy-and-security/overview.md) and [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).

Next: [Contributing](contributing.md).
