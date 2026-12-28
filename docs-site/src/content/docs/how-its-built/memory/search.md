---
title: Hybrid search
description: Passage splitting, keyword search, local vector search and rank merging across memory and recordings.
code:
  - apps/server/src/core/embedder.ts
  - apps/server/src/core/fusion.ts
  - apps/server/src/memory/search/**
  - apps/server/src/memory/units/passages.ts
  - apps/voice-server/src/search/**
---

Life takes a search query, runs keyword search and semantic vector search over the same indexed passages, and merges both ranked lists by position into one result list per section.

<!-- visual: two-searches -->

The figure shows 2D vectors for illustration. Actual embeddings have 768 dimensions and are compared by cosine similarity. Vector search drops passages scoring below 0.25; those passages can still match keyword search.

## Passage splitting

| Source type | New passage boundary |
| --- | --- |
| Chat | More than 30 minutes of silence, 12 messages, or before exceeding 700 characters |
| Mail, note, photo | Each message, version or photo |
| Recording | 30 seconds elapsed or 1,500 characters reached; capped at 60 seconds unless a single turn is longer |

A single long chat message is not split. The embedding model reads only the first 2,040 bytes of any text. Facts, units, episodes and conversation summaries are also indexed, each as a single passage.

## Vectors

The embedding model is EmbeddingGemma 300M, served by a local llama.cpp process bound to `127.0.0.1` only, so no text leaves the host for embedding. The model file is downloaded once after setup.

Each vector is keyed by a hash of the model name and text, so identical text is embedded once and index rebuilds reuse stored vectors. After new units are written, and every 10 minutes, a background watcher embeds up to 256 missing texts, newest first.

Vectors are stored as 16-bit floats in partitions of 4,096 rows. Each search scans every candidate directly without an approximate index and keeps the top 200 matches per section.

Recordings use a separate vector store and search path in the voice server. When the passage count is large, that search reads only the clusters nearest to the query.

## Merging

Results are merged with reciprocal rank fusion: a result at position `n` in a list scores `1 / (60 + n)`, and scores from both lists are summed. Each result section, such as facts, chats or mail, is ranked independently.

Screen words have a separate index, searched by words and by meaning only for the owner's own searches.

Keyword search requires every word in the query. For recordings, words shorter than 3 letters are ignored. Matching chats and mail are ordered newest first; facts and units are ordered by SQLite's text rank.

## Embedder fallback

If the embedder is disabled, unavailable, or takes more than 5 seconds, search falls back to keyword search only and notes this on the first line of the result. Recording search times out after 2.5 seconds and falls back silently.

## In the code

- `apps/server/src/memory/units/passages.ts`: passage splitting and keyword matching
- `apps/server/src/core/embedder.ts`: embedding model, local address and timeouts
- `apps/server/src/memory/search/vectors.ts`: vector storage and scan
- `apps/server/src/core/fusion.ts`: rank merging
- `apps/voice-server/src/search/search.ts`: recording search

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Search](../../memory/search.md#privacy-and-security).

More detail: [Fact extraction](../../reference/how-it-works/facts.md) and [Question answering](../../reference/how-it-works/answer.md).
