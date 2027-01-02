---
title: Requests and undo
description: Types of decision cards Life shows, including payments and security checks, and which answers can be undone.
code:
  - apps/server/src/memory/asks/needs.ts
  - apps/server/src/memory/owner-requests/draft-unsend.ts
  - apps/server/src/memory/owner-requests/payment-slip.ts
  - apps/server/src/host/owner-requests/answer-undo.ts
  - apps/server/src/host/health/broken-setup.ts
  - apps/server/src/sources/imessage/imessage-takes.ts
  - apps/server/src/payments/*.ts
  - apps/ios/Life/Items/AskLook.swift
---

When Life or an agent needs a decision from you, it shows one card with clear choices. You can answer the card, put it off, or undo your answer while nothing irreversible has happened.

## Types of decision cards

- **Choices and drafts**: Approve a reply, pick an option, or say who someone is. On a draft card, you can edit the text directly or tell Life what to change.
- **Events**: Approve adding a calendar event.
- **Payments**: Display an amount, the payee's account or QR code, and your payment app. Life does not send money. Connect a tracker in **Settings → Automation → Agents and apps → Payment tracker** so Life can check whether a payment went through, and choose apps in **Settings → Automation → Agents and apps → Payment apps**. If the payee asks for proof, Life can look for the bank's receipt image in your Mac's Photos library and attach it to a reply draft for you to approve.
- **Your move**: A step you owe, where you can mark it done, drop it, say not yet, or start an agent.
- **Access**: Names a permission your computer needs, such as Full Disk Access, along with the steps to grant it.
- **Fixes**: Flags something that worked and stopped, such as a signed-out account, which Life could not repair itself.
- **Security checks**: Handles website sign-in, CAPTCHAs, unlocking your Mac, administrator commands, or Face ID. On iPhone, a Face ID check stays inline in Ask Life for 20 seconds before pushing as a card.

> **Note:** If a card changes while you are reading it, Life refuses a stale tap and shows the updated card instead.

## What you can undo

Undo is available while no action is actively running:

| Card answer | Can you undo it? |
| --- | --- |
| Choice not yet taken by an agent | Yes, reopens the card |
| Later | Yes, restores the card or matter |
| Added calendar event | Yes, if removable and not yet taken by an agent |
| Sent message | If the network allows deleting for everyone and no agent took the answer. iMessage: within 2 minutes, on a Mac that passed the live check. Email: no |
| Website sign-in | Yes, at any time; closes the sign-in browser |
| Administrator command, or answer taken by an agent | No |

## Privacy and security

- Reads: Matter context, drafts, payment records and payee bank details.
- Stored: Cards and answers stay on your computer. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Card text goes to your AI provider with payee bank details redacted. Push notifications carry IDs. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You, in Life or through a connected assistant for ordinary choices and drafts. Typed drafts, website sign-in and identity checks need the Life app. Unlocking your Mac and administrator commands need your phone.
- Turn it off: Adjust alerts in **Settings → Interruptions**, or limit automatic work in **Settings → Automation**.
- Limits: A connected assistant with owner access receives unredacted payee bank details and can report answers to non-typed cards.

## Next steps

- [To-dos, reminders and calendar](to-dos-reminders-and-calendar.md): connect your task app, configure Life reminders, and manage calendar sync
- [Matters](matters.md): see how open matters generate steps and decision cards
