---
title: Search by words and by meaning
description: How does Life find a message when the question uses other words?
---

Life runs two searches over the same texts, one by words and one by meaning, and merges the two result lists by position.

<!-- visual: two-searches -->

The figure draws directions on a flat page. The real ones have 768 dimensions, and closeness is the cosine of the angle. Below 0.25, the search by meaning drops a text. It can still be found by its words.

## How text is cut

| Text | A new passage starts |
| --- | --- |
| Chat | After more than 30 minutes of silence, after 12 messages, or before it would pass 700 characters |
| Mail, note, photo | For each message, version or photo |
| Recording | Once the open one spans 30 seconds or holds 1,500 characters. It never grows past 60 seconds, unless one turn is longer |

A single long chat message stays whole. The model reads only the first 2,040 bytes of any text. Facts, units, episodes and conversation summaries are searched too, each as one text.

## Vectors

The model is EmbeddingGemma 300M. A llama.cpp server runs it as its own process and listens on `127.0.0.1` only, so no text leaves the computer to be embedded. The model file is downloaded once, after setup.

Each vector is stored under a hash of the model's name and the text. The same text is embedded once, and rebuilding the index embeds nothing again. After new units are written, and every 10 minutes, the watcher embeds up to 256 missing texts, newest first.

Vectors are stored as 16-bit floats in partitions of 4,096 rows. A search compares the question with every candidate, without an approximate index, and keeps the best 200 for each section.

Recordings have their own store and search in the voice server. With many passages, that search reads only the clusters nearest to the question.

## Merging

A result at place `n` in a list scores `1 / (60 + n)`. Its scores from both lists are added. Each section of the answer, such as facts, chats or mail, is ranked on its own.

Word search needs every word of the question. For recordings, words under 3 letters do not count. Chats and mail that match are ordered newest first, facts and units by SQLite's text rank.

## Without the model

If the embedder is off, down, or takes more than 5 seconds, search uses words only. The first line of the result says so. The search in recordings stops waiting after 2.5 seconds, without saying so.

## In the code

- `apps/server/src/memory/units/passages.ts`: cutting and word matches
- `apps/server/src/core/embedder.ts`: the model, its address and limits
- `apps/server/src/memory/search/vectors.ts`: stored vectors and the scan
- `apps/server/src/core/fusion.ts`: the merge
- `apps/voice-server/src/search/search.ts`: recordings

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Search](../../memory/search.md#privacy-and-security).

More detail: [From a day to cited facts](../../reference/how-it-works/facts.md) and [From a question to an answer](../../reference/how-it-works/answer.md).
