# Voice archive transcripts zstd compression

Stores `transcripts.raw` and `transcripts.parsed` in `voice/archive.sqlite` as zstd-compressed JSON BLOBs via `compressedJson` (`packages/voice-db/src/schema/columns.ts`), keeping the SQLite `text` column DDL (SQLite stores BLOBs without affinity conversion).

- **Owner approval:** explicitly approved by the owner on 2026-12-17 ("go" on the 3-track archive storage plan).
- **Live conversion verified (2026-12-17):** all 18,627/18,627 transcript rows on the owner's Mac converted to zstd BLOBs (`raw` 72.8 MiB + `parsed` 61.3 MiB; `archive.sqlite` shrank 2.7 GiB → 1.8 GiB) with atomic pre-conversion snapshot retained beside the archive.
- **Kept for older installs (23 Dec 2026):** v0.9.0 and v0.10.0 wrote plain JSON, and the converter had been removed before v0.12.0, so their transcripts could not be read on any later version. `migrateDb` compresses them at the voice server's start (`compressPlainTranscripts`, `packages/voice-db/src/index.ts`): found by storage type, one snapshot beside the archive first, one transaction. With no room for the snapshot nothing is converted, the error is reported, the server starts and the next start tries again. Their float32 search vectors become float16 in place, no model asked (`convertFloat32`, `memory/search/vectors.ts`). `tools/swap-life.sh`'s guard stays removed.
