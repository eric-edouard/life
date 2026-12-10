# B-CAPTURE data changes

| Change | How existing data maps |
|---|---|
| Archive indexes (`ARCHIVE_INDEXES`, `sources/archive/archive-store.ts`): `messages_by_at` on whatsapp, every bridged store and github; `calls_by_at` on phone; `events_by_at` on screen; `versions_by_at` and `versions_by_seenAt` on notes | Index-only (the owner's A1 yes, 10 Dec 2026): no table, row or column changes. The openers create them on every open (`create index if not exists`); the final migration applies the same exported list once, for github, which no copier opens. Gmail: none, its `messages_at` stays (no rename). |
| Copier checkpoints in `LIFE_STATE_DIR` (`archive-checkpoints.ts`): `archive-phone.json` and `archive-notes.json` are new (`fresh`, `lap`, `stamp`); `archive-whatsapp.json` gains `fresh`, `lap` and `stamp`, and keeps `completedAt` | Derived, no migration. A missing file means the first pass reads fresh rows from the start, one slice a pass. Re-reads are absorbed by each table's existing append-if-changed dedupe. A WhatsApp checkpoint holding only `completedAt` (from before) keeps it as its anchor and opens one overlap lap. |
| Registry, capabilities, typed archive handles, file renames | None (code only; no stored name changed: `photo-descriptions.sqlite` keeps its name). |
