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

Life's relays carry encrypted traffic they cannot read. Paired apps, connected assistants, other Life instances, and published web links each receive a distinct level of access to your computer.

## Relays

| Relay | Used for | Can it read your content? |
| --- | --- | --- |
| Phone relay | Connects your phone to your computer; on the same network, they connect directly when possible | No |
| Web relay | Connects assistants and public links to your computer | No |
| Push relay | Delivers notifications and encrypted iPhone Live Activities | No |

> **Note:** Your web address (`<name>.hostedbyme.app`) is public because every TLS certificate is recorded in public certificate transparency logs. Pick a name that does not identify you if that matters. Life checks those logs once a day for certificates it did not request, and retries hourly if a check fails; an unauthorized certificate could go unnoticed until a check succeeds.

## What each app can do

| App | Access |
| --- | --- |
| Your phone | Everything: chats, drafts, settings, screen control, and unlocking your Mac |
| Mac app | Most of what your phone can do; screen control, unlocking, administrator commands, and some backup, voice, and reminder actions require your phone |
| Connected assistant (such as ChatGPT or Claude) | Read your memory and chats, change most settings and instructions, approve drafts, request a deletion that you confirm in the Life app, and start agents with full access to your computer |
| Second Mac | Send words on screen and photo details to your main computer; no screenshots and no photos |

A connected assistant pairs with a six-character code that works once and expires after 5 minutes. To revoke any paired device or assistant, open **Settings → Security → Connected apps**.

## Another Life

You can connect your Life to someone else's Life. Their Life can ask yours a question, and it cannot run anything on your computer.

- **Ask me first** (default): You approve each answer before it is sent.
- **Answer directly**: Your agent answers without asking you and can share what it finds in your memory.

To pause or remove a connection, open **Settings → Privacy → Connected Lives**.

## Public links

When you publish a page, your computer serves it at a long random address.

- **Open access**: Anyone with the link can open the page without signing in.
- **Search engines**: Life asks search engines not to index published pages.
- **Ending access**: Take the page down to permanently end the link. Turning off remote access makes the link unreachable, but it becomes reachable again when you turn remote access back on.

## Next steps

- [Deletion and retention](deletion-and-retention.md): see what deleting from memory removes and how long backups retain copies
- [What leaves your computer](what-leaves-your-computer.md): check the exact metadata each relay receives
- [Agent limits and approvals](agent-limits-and-approvals.md): review what connected assistants can approve and run
