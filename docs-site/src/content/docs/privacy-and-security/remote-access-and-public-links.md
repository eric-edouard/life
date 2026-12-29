---
title: Remote access and public links
description: Access boundaries for relays, paired apps, connected assistants, connected Lives and published web links.
code:
  - apps/server/src/host/http/auth.ts
  - apps/server/src/host/http/web-address*.ts
  - apps/server/src/host/artifacts/*.ts
  - apps/web-relay/*.ts
  - apps/server/src/host/connector/peer-*.ts
---

Life's relays carry encrypted traffic they cannot read, except Live Activities on iPhone. A paired app, another Life and a public link each get different access.

## Relays

| Relay | Used for | Can it read your content? |
| --- | --- | --- |
| Phone relay | Your phone reaches your computer. On the same network they connect directly when possible | No |
| Web relay | Assistants and public links reach your computer | No |
| Push relay | Notifications | Only Live Activities on iPhone |

Your web address, `<name>.hostedbyme.app`, is public: every certificate is listed in public logs. Choose a name that does not identify you if that matters. Life checks those logs once a day for a certificate it did not request, and retries hourly if a check fails. A false one could go unnoticed until that check succeeds.

## What each app can do

| App | Access |
| --- | --- |
| Your phone | Everything: chats, drafts, settings, screen control and unlocking your Mac |
| Mac app | Most of what your phone can do. Screen control, unlocking, administrator commands and some backup, voice and reminder actions need your phone |
| Connected assistant, such as ChatGPT or Claude | Read your memory and chats, change most settings and instructions, approve drafts, ask for a deletion that you confirm in the Life app, and start agents with full access to your computer |
| Second Mac | Send words on screen and photo details to your main computer. No screenshots, no photos |

An assistant connects with a six-character code that works once, for 5 minutes. Remove any app in **Settings**, **Security**, **Connected apps**.

## Another Life

You can connect your Life to someone else's. Their Life can ask yours a question. It cannot run anything on your computer.

- **Ask me first** is the default: you approve each answer.
- **Answer directly** lets your agent answer without asking you. It can share what it finds in your memory.

Pause or remove a connection in **Settings**, **Privacy**, **Connected Lives**.

## Public links

When you publish a page, your computer serves it at a long random address.

- Anyone with the link can open it, without signing in.
- Search engines are asked not to list it.
- Take the page down to end the link. Turning off remote access makes it unreachable, but it comes back when you turn remote access on.

Next: [Deletion and retention](deletion-and-retention.md).
