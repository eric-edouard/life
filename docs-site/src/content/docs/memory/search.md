---
title: Search
description: How local word search and meaning search work on your computer, and when queries reach an AI provider.
code:
  - apps/android/app/src/main/kotlin/com/ericedouard/life/search/**
  - apps/ios/Life/Search/**
  - apps/server/src/core/embedder.ts
  - apps/server/src/host/http/tools/memory-read-tools.ts
  - apps/server/src/host/search/**
  - apps/server/src/memory/search/**
---

You can search your memory from the Life app, through Ask Life, or from a connected assistant. Every search index runs locally on your computer; queries reach an AI provider only when you search through Ask Life or a connected assistant, which sends your question and the results it reads.

## How local search works

Life combines two local search methods on your computer:

- **Word search**: Matches exact words across your memory, chats, mail, Apple Notes, and voice transcripts.
- **Search by meaning**: Finds related items using a small embedding model that runs locally on your computer.

Deleted items and hidden sources are excluded from every search.

### What each surface searches

- **Ask Life and connected assistants**: Receive related summaries first, followed by matching facts, messages, emails, notes, and recordings. They can filter by date and open a result to read the original words. If [screen words](../sources/screen-time-and-screen-words.md) are on, these searches include them too; registered agents do not receive screen words.
- **Search tab (iPhone and Android)**: Searches people, projects, matters, settings, earlier requests to Life, screen words, mail, notes, photos, and words said out loud. Chats have their own search.

> **Note:** When a search result matches an entry stored in **Codes and passwords**, it appears locked and reveals only after you unlock with biometrics or your device passcode.

## Manage search by meaning

Search by meaning is on by default and downloads a 440 MB model once from Hugging Face.

To turn it on or off, open **Settings → AI usage → Accounts and models → Search by meaning**. If you turn it off, or if the local model is stopped or slow, Life falls back to word search and tells you.

## Privacy and security

- Reads: Your memory, chats, mail, notes, photo descriptions, voice transcripts and screen words on your computer.
- Stored: Search indexes stay on your computer (encrypted when folder encryption is on). Backups skip them, and Life rebuilds them if removed. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Nothing leaves for search itself. Downloading the model once sends your IP address to Hugging Face. Searching through Ask Life or a connected assistant sends the results it reads to your AI provider. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You, in Life or through a connected assistant.
- Turn it off: **Search by meaning** in **Settings → AI usage → Accounts and models** turns off meaning search. Hide a source in **Settings → Privacy → Data sources** to keep it out of search.
- Limits: Very long texts are cut before indexing for meaning search. Deleted items and hidden sources stay in Life's archive and original apps.

## Next steps

- [People and organizations](people-and-organizations.md): see how Life matches contacts and organizes people pages
- [Hybrid search](../how-its-built/memory/search.md): read how local word search and meaning search rank and merge results
