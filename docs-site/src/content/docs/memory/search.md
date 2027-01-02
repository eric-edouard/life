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

Ask Life a question, or search in the Life app or a connected assistant. The search itself runs on your computer. If you ask through Ask Life or a connected assistant, its AI provider receives your question and the results it reads.

## How search works

Life combines two local searches on your computer:

- Matching words, across your memory, chats, mail, Apple Notes and voice transcripts.
- Search by meaning, using a small model that runs on your computer.

Ask Life and connected assistants get related summaries first, then matching facts, messages, emails, notes and recordings. They can limit a search to dates and open a result to read the original words. If [screen words](../sources/screen-time-and-screen-words.md) are on, these searches cover them too; registered agents do not get them. Deleted items and hidden sources are left out.

The **Search** tab in the iPhone and Android apps shows people, projects, matters, settings, earlier requests to Life, screen words, mail, notes, photos and words said out loud. When a result matches a code you kept in **Codes and passwords**, it appears locked and reveals only after you unlock with biometrics or your passcode on that device. Chats have their own search.

## When search by meaning is off or busy

Search by meaning is on by default and downloads a 440 MB model once from Hugging Face. If you turn it off, or the local model is stopped or slow, Life falls back to matching words and says so.

Turn it on or off in **Settings**, **AI usage**, **Accounts and models**, **Search by meaning**.

## Privacy and security

- Reads: Your memory, chats, mail, notes, photo descriptions, voice transcripts and screen words on your computer.
- Stored: Search indexes stay on your computer (encrypted when folder encryption is on). Backups skip them, and Life rebuilds them if removed. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Nothing leaves for search itself. Downloading the model once sends your IP address to Hugging Face. Searching through Ask Life or a connected assistant sends the results it reads to your AI provider. See [What leaves your computer](../privacy-and-security/what-leaves-your-computer.md).
- Who approves: You, in Life or through a connected assistant.
- Turn it off: **Search by meaning** in **Settings**, **AI usage**, **Accounts and models** turns off meaning search. Hide a source in **Settings**, **Privacy**, **Data sources** to keep it out of search.
- Limits: Very long texts are cut before indexing for meaning search. Deleted items and hidden sources stay in Life's archive and original apps.

How it works: [Hybrid search](../how-its-built/memory/search.md).

Next: [People and organizations](people-and-organizations.md).
