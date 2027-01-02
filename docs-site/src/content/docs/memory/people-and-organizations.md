---
title: People and organizations
description: How Life matches phone numbers, emails, handles and voices to one person, and how it scores closeness.
code:
  - apps/android/app/src/main/kotlin/com/ericedouard/life/people/PersonPage.kt
  - apps/ios/Life/Profile/**
  - apps/server/src/memory/identity/**
  - apps/server/src/memory/needs-owner/owner-request-model.ts
  - apps/server/src/memory/people/**
  - apps/server/src/sources/contacts/**
---

Life combines phone numbers, emails, chat handles, names, and voices into one person using a fixed trust order. Your corrections always win, followed by your directory, your address books, and Life's guesses.

## How Life resolves a person

| Order | Source | What Life uses |
| --- | --- | --- |
| 1 | Your corrections | Merges and handle assignments you gave Life |
| 2 | Your directory | People and organizations you added |
| 3 | Contacts | Apple Contacts on Mac, and Google Contacts when Gmail is on |
| 4 | Life's guesses | Matches inferred from conversations |

Life uses its own guesses right away without interrupting you. It asks who a guessed person is only while an open matter depends on the answer.

Two matching rules prevent accidental merges:

- **Phone numbers**: Life matches on the last 9 digits so country codes do not create duplicates. A shorter national number written two different ways can miss a match.
- **Conflicting contact cards**: If a contact card points to two different people in your directory, Life leaves it unmerged for you to decide.

### Address books on Mac and Windows

- **Mac**: Apple Contacts provides names, phone numbers, emails, birthdays, and profile details. When you give Life a phone number or email for someone, Life also adds it to their Apple Contacts card (or creates a new card), and iCloud can sync it to your iPhone. Life never edits or deletes existing fields on a card.
- **Windows**: Google Contacts supplies saved names, primary emails, and primary phones while Gmail is connected. Phone numbers or emails you give Life stay in Life.

## View a person's page

In the iPhone and Android apps, opening a person's page shows:

- Ways to reach them
- Open requests and matters
- Their current situation
- Details from your directory and contacts, such as birthday, work, and family
- How Life handles them

Life also builds a [writing style profile](../messaging/writing-style-and-translation.md) from your messages with them to match your tone in reply drafts.

## Organizations and closeness

Organizations stay separate from people in your directory.

Life scores personal and work closeness separately. Code counts your 1:1 chats, emails, calls, and recordings over the last 3 years, and your AI model chooses a closeness level from those counts. Closeness determines who gets a summary page, and your own correction always overrides the score.

> **Tip:** Tell Ask Life to merge duplicates, reassign a handle, or dismiss a question about who someone is.

## Privacy and security

- Reads: Your directory, your address books, 1:1 interaction counts, calls and voice turns.
- Stored: Matched names, handles, inferred matches and closeness levels stay on your computer, and phone numbers or emails you give Life for a person are also added to Apple Contacts on Mac. Deleting a contact from Contacts leaves its historical name in Life. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Contacts syncs what Life adds to the account you use, such as iCloud. Interaction counts and directory context go to your AI provider to score closeness. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You, in Life or through a connected assistant, when editing your directory or correcting matches.
- Turn it off: Remove Contacts permission on Mac to stop reading and saving, or turn off Gmail to stop reading Google Contacts.
- Limits: Life's guesses can split or merge people wrongly until corrected. Third-party spoken claims carry lower confidence.

## Next steps

- [Areas, projects and add-ons](areas-projects-and-add-ons.md): see how summary pages, current situations, and optional add-ons work
- [Identity matching](../how-its-built/memory/who-is-who.md): read how Life resolves handles, voices, and contact records under the hood
