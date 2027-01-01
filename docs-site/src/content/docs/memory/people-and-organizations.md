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

Life matches phone numbers, emails, chat handles, names and voices to one person in a fixed trust order. Your corrections come first, then your directory, then your contacts, then Life's guesses.

## How Life resolves a person

| Order | Source | What Life uses |
| --- | --- | --- |
| 1 | Your corrections | Merges and handle assignments you gave Life |
| 2 | Your directory | People and organizations you added |
| 3 | Contacts | Apple Contacts on Mac, and Google Contacts when Gmail is on |
| 4 | Life's guesses | Matches inferred from conversations |

Life uses its own guess without asking. It asks who a guessed person is only while an open matter depends on the answer.

Phone numbers match by their last 9 digits, so country codes do not create duplicates. A shorter national number written two ways can miss a match.

Life reads your address books to match people to names, phone numbers and emails. On Mac, Apple Contacts also adds birthdays and profile details. On Windows, Google Contacts supplies saved names, primary emails and primary phones while Gmail is connected.

On Mac, a phone number or email you give Life for a person is also saved in Apple Contacts, and iCloud can bring it to your iPhone. Life adds it to their card or makes a new one. It never edits or deletes what a card holds. On Windows, it stays in Life.

If a contact card points to two different people in your directory, Life leaves it unmerged for you to decide.

## A person's page

In the iPhone and Android apps, a person's page shows the ways to reach them, open requests and matters, where things stand, their details from your directory and contacts (such as birthday, work and family), and how Life handles them. Life also builds a [writing style profile](../messaging/writing-style-and-translation.md) from your messages with them, used for drafts.

## Organizations and closeness

Organizations are kept separately from people in your directory.

Life scores personal and work closeness separately. Code counts your 1:1 chats, emails, calls and recordings over the last 3 years, then your AI model picks a level from those counts. Your own correction overrides it. Closeness decides who gets a summary page.

Tell Ask Life to merge duplicates, reassign a handle or dismiss a question about who someone is.

## Privacy and security

- Reads: Your directory, your address books, 1:1 interaction counts, calls and voice turns.
- Stored: Matched names, handles, inferred matches and closeness levels stay on your computer, and phone numbers or emails you give Life for a person are also added to Apple Contacts on Mac. Deleting a contact from Contacts leaves its historical name in Life. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Contacts syncs what Life adds to the account you use, such as iCloud. Interaction counts and directory context go to your AI provider to score closeness. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You, in Life or through a connected assistant, when editing your directory or correcting matches.
- Turn it off: Remove Contacts permission on Mac to stop reading and saving, or turn off Gmail to stop reading Google Contacts.
- Limits: Life's guesses can split or merge people wrongly until corrected. Third-party spoken claims carry lower confidence.

How it works: [Identity matching](../how-its-built/memory/who-is-who.md).

Next: [Areas, projects and add-ons](areas-projects-and-add-ons.md).
