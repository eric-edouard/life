---
title: One Life, many devices
description: What does each device store, and what may it do?
---

One computer, the host, holds the memory and does the work. Every other device connects with a token that decides what the host accepts.

<!-- visual: many-devices -->

## What each device may do

| Device | Token claim | It may | Way in |
| --- | --- | --- | --- |
| Phone | `phone` | Use the memory, confirm by tap, unlock a Mac, control the screen, approve an admin command | iroh |
| Mac app | `macApp` | Use the memory, confirm by tap | iroh |
| ChatGPT, Claude | none | Use the memory tools on the owner's words | HTTPS |
| App paired under an agent's name | `agent` | Read within a size limit. Tools reserved for the owner are refused | HTTPS, or loopback on the host |
| Second Mac | `satellite` | Use the `/satellite/*` routes, and nothing else | HTTPS |

The claims exclude one another. `ownerTokens` refuses a token that carries two. The second Mac gets 403 on `/mcp`, and every other token gets 403 on `/satellite/*`.

The host signs each access token for one hour. A renewal token lasts 90 days from its last use.

## What each device stores

- **Host:** the memory, the archive, the recordings and the keys.
- **Phone:** its connection key, tokens, a cache of what it showed, and recordings waiting to upload.
- **Mac app:** its connection key, tokens and a cache.
- **Second Mac:** its tokens, its photos, and up to 2,000 screen readings or 5 MiB waiting to be sent. When that is full, it drops the oldest.
- **Assistants:** what they read goes to the company that runs them. What it keeps depends on that company.

## The second Mac

The owner copies a key that starts with `LIFE1-` from the host. It works once, for 5 minutes, and needs a host with an HTTPS address. Only one second Mac is paired at a time: a new one replaces the last.

| Request | Carries |
| --- | --- |
| `POST /satellite/photos` | Photo details, such as the date, place, people's names and text in the photo, and descriptions written on that Mac |
| `POST /satellite/photos/described` | Photo ids. The host answers which of them already have a description, never the text |
| `POST /satellite/screen-words` | Up to 50 screen readings, as text |
| `POST /satellite/heartbeat` | Name, state and missing permissions, every 5 minutes |
| `GET /satellite/config` | The host's name and collection settings |

Photos and screenshots are never sent. A repeated batch of screen text is ignored.

## In the code

- `apps/server/src/host/http/auth.ts`: claims, and who may call each route
- `apps/server/src/host/connector/oauth.ts`: pairing and tokens
- `apps/server/src/host/http/satellite-routes.ts`: what the second Mac may post
- `apps/server/src/host/watcher/satellite-runner.ts`: what the second Mac sends

Privacy and security: what each part reads, stores and sends, and how to turn it off:

- [Pair or remove a device](../../devices-and-connections/pair-or-remove-a-device.md#privacy-and-security)
- [Add a second Mac](../../devices-and-connections/add-a-second-mac.md#privacy-and-security)
- [Connect ChatGPT or Claude](../../devices-and-connections/connect-chatgpt-or-claude.md#privacy-and-security)
- [Unlock your Mac](../../control-your-computer/unlock-your-mac.md#privacy-and-security)
- [Screen and clipboard](../../control-your-computer/screen-and-clipboard.md#privacy-and-security)
- [Run as administrator](../../control-your-computer/run-as-administrator.md#privacy-and-security)
- [Agent limits and approvals](../../privacy-and-security/agent-limits-and-approvals.md)

More detail: [Assistant access](../../reference/how-it-works/assistant-access.md) and [Security and privacy](../../reference/how-it-works/security.md).
