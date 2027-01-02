---
title: Connect ChatGPT or Claude
description: Connect ChatGPT, Claude or another compatible assistant to Life and revoke access.
code:
  - apps/server/src/host/http/assistant-powers.ts
  - apps/server/src/host/connector/oauth.ts
  - apps/server/src/host/connector/oauth-store.ts
  - apps/server/src/host/http/auth.ts
  - apps/server/src/host/http/tools/pairing-tools.ts
  - apps/server/src/host/http/web-address*.ts
  - apps/ios/Life/Settings/Areas/Messaging/ConnectedAppsPage.swift
---

You can connect ChatGPT, Claude, Claude Code, or another compatible assistant to Life using your computer's web address and a 6-character code. Manage or remove any connected assistant in **Settings → Security → Connected apps**.

## Connect an assistant

1. Open **Settings → Computer → Connection and setup → Connection** and turn on **Away from home** (**Remote access** on Android) so your computer has a web address.
2. On your phone or Mac app, open **Settings → Security → Connected apps** and tap **Connect an app** to get your address and a 6-character code.
3. In ChatGPT, Claude, or your assistant, add a connector with your Life address.
4. On the sign-in page, review what the assistant can do and what stays in the Life app (derived from Life's connector tools and enabled plugins), enter the 6-character code, and approve.

> **Note:** Each code works once for 5 minutes. Too many wrong tries cancel it; tap **Connect an app** to get a fresh code.

## Access and limits

> **Warning:** Life treats a connected assistant as you. Connect only an assistant you trust with your computer.

- **Can do**: Search and read your memory and chats, save to memory, report your answers to drafts and most cards, close or reopen matters, preview and ask for memory deletions (you confirm the card in the Life app on your phone or Mac within 10 minutes), change most settings, start agents with full access to your computer, and ask Life in your name. Through Ask Life, it can also send a message without a second approval or publish a page.
- **Cannot do**: Confirm a deletion, approve a plugin or its action, turn a plugin on, let a plugin read more chats, control your screen, unlock your Mac, approve administrator commands or website sign-ins, or pair devices.
- **Direct sends**: Turning on **Always ask before sending** in **Settings → Automation → Instructions** stops direct sends through Ask Life. A connected assistant can still approve a draft, or change the instruction.
- **Session lifetime**: Unused connections stay valid for 90 days and renew automatically as the assistant uses them.

## Remove an assistant

1. Open **Settings → Security → Connected apps**.
2. Tap the assistant, then tap **Revoke** and confirm.

Its access stops immediately. Connecting again requires a new 6-character code.

## Privacy and security

- Reads: Memory, chats, and status the assistant requests through Life's connector tools.
- Stored: The assistant's registration and token hashes are stored on your computer.
- Leaves your computer: Responses are sent over an encrypted connection through Life's web relay (decrypted on your computer) to the assistant's servers. The sign-in page loads its font from Life itself.
- Who approves: You, with the 6-character code. Once connected, the assistant reports your answers to drafts, and Life trusts that report.
- Turn it off: Tap **Revoke** in **Settings → Security → Connected apps**, or turn off **Away from home** (**Remote access** on Android) in **Settings → Computer → Connection and setup → Connection**.
- Limits: A malicious text in a chat with the assistant could make it read your memory, answer a draft, or give Life a task in your name. Life cannot check that the words are yours.

## Next steps

- [Connect T3 Code](connect-t3-code.md): pair T3 Code threads as an agent or link Life to your T3 Code server
