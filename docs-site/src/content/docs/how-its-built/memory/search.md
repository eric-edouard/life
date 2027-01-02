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

When the owner searches memory, Life runs keyword search and local semantic vector search over the same indexed passages, then merges both ranked lists by position into one result list per section. All embedding runs locally on the host, so search queries and indexed text stay on the computer.

<!-- visual: two-searches -->

The figure shows 2D vectors for illustration. Actual embeddings have 768 dimensions and are compared by cosine similarity. Vector search drops passages scoring below 0.25, though those passages can still match keyword search.

## Passage splitting

Before indexing, Life breaks incoming content into searchable passages according to source type.

| Source type | New passage boundary |
| --- | --- |
| Chat | More than 30 minutes of silence, 12 messages, or before exceeding 700 characters |
| Mail, note, photo | Each message, version, or photo |
| Recording | 30 seconds elapsed or 1,500 characters reached; capped at 60 seconds unless a single turn is longer |

Life never splits a single long chat message, and the embedding model reads only the first 2,040 bytes of any text. Facts, units, episodes, and conversation summaries are also indexed, each as a single passage.

## Local vector embeddings

Life embeds text with EmbeddingGemma 300M, served by a local `llama.cpp` process bound to `127.0.0.1` only. The host downloads the model file once after setup, and no text leaves the host for embedding.

- **Deduplication**: Each vector is keyed by a hash of the model name and text, so identical text is embedded once and index rebuilds reuse stored vectors.
- **Background indexing**: After new units are written, and every 10 minutes, a background watcher embeds up to 256 missing texts, newest first.
- **Memory vector scan**: Life stores vectors as 16-bit floats in partitions of 4,096 rows. Each search scans every candidate directly without an approximate index and keeps the top 200 matches per section.
- **Recording vector scan**: Recordings use a separate vector store and search path in the voice server. When the passage count grows large, that search reads only the clusters nearest to the query.

## Rank merging and ordering

Life combines keyword and vector results using reciprocal rank fusion: a passage at position `n` in a list scores `1 / (60 + n)`, and Life sums the scores from both lists. Each result section (such as facts, chats, or mail) is ranked independently.

- **Keyword matching**: Keyword search requires every word in the query. For recordings, words shorter than 3 letters are ignored.
- **Keyword ordering**: Matching chats and mail are ordered newest first; facts and units are ordered by SQLite's text rank.
- **Screen words**: Captured screen text uses a separate index, searched by words and by meaning only for the owner's own searches.

## Embedder fallback

> **Note:** If the local embedder is disabled, unavailable, or takes more than 5 seconds, memory search falls back to keyword search only and notes this on the first line of the result. Recording search times out after 2.5 seconds and falls back silently.

## In the code

- `apps/server/src/memory/units/passages.ts`: passage splitting and keyword matching
- `apps/server/src/core/embedder.ts`: embedding model, local address, and timeouts
- `apps/server/src/memory/search/vectors.ts`: vector storage and direct scan
- `apps/server/src/core/fusion.ts`: reciprocal rank fusion
- `apps/voice-server/src/search/search.ts`: recording search

## Next steps

- [Search](../../memory/search.md#privacy-and-security): what hybrid search reads, stores, and sends, and how to turn it off
- [Fact extraction](../../reference/how-it-works/facts.md): how observations are produced and indexed
- [Question answering](../../reference/how-it-works/answer.md): how Life uses search results to answer questions
