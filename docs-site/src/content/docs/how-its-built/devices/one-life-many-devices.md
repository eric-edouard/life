---
title: Device roles and permissions
description: What each paired device stores, how it connects to the host, and which routes its token allows.
code:
  - apps/mac/Sources/LifeApp/HelperUpdates.swift
  - apps/server/src/host/http/auth.ts
  - apps/server/src/host/connector/oauth.ts
  - apps/server/src/host/http/satellite-routes.ts
  - apps/server/src/host/watcher/satellite-runner.ts
  - apps/server/src/host/watcher/satellite-files.ts
  - apps/server/src/host/connector/second-mac.ts
---

One computer, the host, holds the memory and runs Life. Every other device connects with a signed access token whose claim determines which routes and actions the host accepts.

<!-- visual: many-devices -->

## Device permissions

| Device | Token claim | Permissions | Transport |
| --- | --- | --- | --- |
| Phone | `phone` | Use memory tools, approve cards by tap, unlock a Mac, control the screen, approve an admin command | iroh |
| Mac app | `macApp` | Use memory tools, approve cards by tap | iroh |
| ChatGPT, Claude | none | Use memory tools on the owner's request | HTTPS |
| App paired as an agent | `agent` | Read within a size limit; owner-only tools are refused | HTTPS, or loopback on the host |
| Second Mac | `satellite` | Call `/satellite/*` routes only | HTTPS |

Token claims are mutually exclusive. `ownerTokens` refuses any token that carries more than one claim. A `satellite` token receives HTTP 403 on `/mcp`, and every other token receives HTTP 403 on `/satellite/*`.

The host signs each access token for 1 hour. A refresh token lasts 90 days from its last use.

## Storage by device

| Device | Stored data |
| --- | --- |
| Host | Memory, archive, recordings, and keys |
| Phone | Connection key, tokens, a cache of displayed items, and recordings waiting to upload |
| Mac app | Connection key, tokens, and a cache |
| Second Mac | Tokens, local photos, and a queue of up to 2,000 screen readings or 5 MiB (oldest entries are dropped when full) |
| Assistants (ChatGPT, Claude) | Data read by the assistant is sent to its provider; retention depends on that provider |

## Second Mac

To pair a second Mac, the owner copies a pairing key starting with `LIFE1-` from the host. The key works once, expires after 5 minutes, and requires a host with an HTTPS address. Only one second Mac can be paired at a time; pairing a new one replaces the previous one.

| Route | Payload |
| --- | --- |
| `POST /satellite/photos` | Photo metadata (date, location, people's names, text in the photo) and descriptions generated on that Mac |
| `POST /satellite/photos/described` | Photo ids; the host returns which ids already have a description, never the description text |
| `POST /satellite/screen-words` | Up to 50 screen readings as text |
| `POST /satellite/heartbeat` | Device name, version, state, and missing permissions, sent every 5 minutes; the host replies with its version and update-check setting |
| `GET /satellite/config` | Host name and collection settings |
| `GET /satellite/commands` | Read-only commands from the owner's agents, while **Files** is on; held up to 10 seconds |
| `POST /satellite/commands/:id` | One command's output, of any size, with its exit code and the end of its errors |

- **Upload hygiene**: the photo and screen routes never carry a photo or a screenshot. Duplicate batches of screen text are ignored, unknown fields in uploads are stripped, and a batch rejected for a version mismatch stays in the queue.
- **Read-only commands (`Files`)**: the **Files** setting is stored on the second Mac, and no host response can change it. While **Files** is on, an agent's `run_read_only_on_second_mac` call waits in the gateway's memory until the second Mac polls for work. The second Mac runs the command in a macOS sandbox that allows reading files, running programs, and writing to one temporary folder, while blocking the network, other apps, and the Keychain service. The host saves the output as a file and returns its path plus the first 40,000 bytes of text. Only agents at full power have this tool.
- **Automatic updates**: when the host's version is newer and its update checks are on, the second Mac installs that release automatically from GitHub using Sparkle, which verifies the signature and refuses older versions.

## In the code

- `apps/server/src/host/http/auth.ts`: token claims and route authorization
- `apps/server/src/host/connector/oauth.ts`: pairing and token issuance
- `apps/server/src/host/http/satellite-routes.ts`: second Mac HTTP routes
- `apps/server/src/host/watcher/satellite-runner.ts`: second Mac upload client
- `apps/server/src/host/watcher/satellite-files.ts`: commands on the second Mac and their sandbox
- `apps/server/src/host/connector/second-mac.ts`: command queue on the host

## Next steps

- [Assistant access](../../reference/how-it-works/assistant-access.md): full reference for paired assistant tokens and limits
- [Security and privacy](../../reference/how-it-works/security.md): host security model and data boundaries
- [Agent limits and approvals](../../privacy-and-security/agent-limits-and-approvals.md): how Life bounds agent actions across devices
- Feature privacy and security details: [Pair or remove a device](../../devices-and-connections/pair-or-remove-a-device.md#privacy-and-security), [Add a second Mac](../../devices-and-connections/add-a-second-mac.md#privacy-and-security), [Connect ChatGPT or Claude](../../devices-and-connections/connect-chatgpt-or-claude.md#privacy-and-security), [Unlock your Mac](../../control-your-computer/unlock-your-mac.md#privacy-and-security), [Screen and clipboard](../../control-your-computer/screen-and-clipboard.md#privacy-and-security), and [Run as administrator](../../control-your-computer/run-as-administrator.md#privacy-and-security)
