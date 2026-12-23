---
paths:
  - "apps/server/src/sources/**"
  - "apps/server/src/voice-server/**"
  - "apps/server/src/host/bridges/bridges*.ts"
  - "apps/server/src/memory/intake/imports*.ts"
  - "apps/server/src/memory/units/units.ts"
---

# Sources, the archive and imports

Moved from the root `AGENTS.md`.

- **The export copies in `imports/<source>/` are never rewritten, merged or deleted without his yes.** They are the only
  copy of his assistant history besides the backup (a conversation he deleted in the app survives only there); a newer
  export lands as a copy of its own, and a conversation reads from the copy holding its latest version.

- **The archive is the only live copy of deleted messages and old note versions.** Never move, wipe or migrate its
  files; a new table only with the owner's OK, never a rewrite of rows. Keep it running. App stores are opened
  read-only; only the apps of enabled sources are kept open (`keptStores`). The bridges' homeserver is the buffer
  before the archive's copy: its `redaction_retention_period` stays null, its rooms are never purged and its database is
  never made again (the copy counts its event numbers) (his OK of the
  new archive files `line.sqlite`, `instagram.sqlite`, 29 Oct 2026; `screen.sqlite`, 4 Nov 2026; the table `phone_calls` in `whatsapp.sqlite`, his "any architectural change" for calls, 5 Nov 2026; `phone.sqlite`, table `calls`, 10 Nov 2026; `messenger.sqlite`, his ask for the Messenger bridge, 14 Nov 2026; `github.sqlite`, the issues and comments of the repos he listed, 19 Nov 2026, kept but no longer copied (GitHub left, 30 Nov 2026); `gmail.sqlite`, a full, append-only copy of each mailbox he signs in with Google, his "Archive, full copy", 28 Nov 2026; one-time migration of bridged Matrix-shaped archives to drop `unique (chat, eventId, text, deleted)` on `messages` so `A -> B -> A` edit reverts append cleanly, 2 Dec 2026; the same for `whatsapp.sqlite`'s `unique (chat, id, type, text, media)`, 8 Dec 2026; the index `messages_by_chat_at` on `whatsapp.sqlite`'s `messages`, for a chat's page, his "new archive tables: yes", 8 Dec 2026; the same index on every Matrix-shaped store, the tables `reactions` and `stickers` in each bridged store and `message_details` in each bridged store and `whatsapp.sqlite`, his "new archive tables: yes", 8 Dec 2026; the index `reactions_by_at` on each bridged store's `reactions`, for reaction memory's time-bounded read, his reaction-memory ruling, 10 Dec 2026; index-only DDL on the live capture archive (`(at)` on whatsapp, bridged and github messages, phone calls, screen events; `(at)`/`(seenAt)` on note versions; no table, row or column change), created by each store's opener (`ARCHIVE_INDEXES`, `archive-store.ts`) and applied once by the final migration for stores no copier opens, his "(Recommended) Yes to all A1-A5 (archive indexes, immediate close + ask on non-record endings, facts-only wakes, DNS check)", 10 Dec 2026 16:14 +07:00).

- **An archive table of versions never puts a unique key on a field an edit changes** (text, media): an edit reverted (`A -> B -> A`) is a new version; dedupe against the message's latest version in code (#1928).
- **A dedupe compares a nullable key with `is`, never a unique key or `=`**: SQLite treats each null as distinct, so a null-chat WhatsApp row was re-archived on every pass (13,059 copies, #2671).

- **Life's own output never re-enters memory:** its chat and mail are dropped as `life-output` (`units.ts`). A card's
  draft Life sent on his answer is his own message, read back from its chat like any other; only the communication
  styles skip it (`sentDraftsOf`: drafts never learn from drafts). What Life
  read off a file (`memory/files.jsonl`) shows inside the file's brackets and is evidence of what was sent, never
  anyone's words. The agent's done tasks enter only as the agent's source (named by `AGENT_WORD`), as evidence of what was done, never as his
  words or a request.

- **Screen words are never a unit** (his yes to the table `screen_words` in `screen.sqlite`, 23 Dec 2026): one writer, `keepScreenWords`; one
  read door, `memory/search/screen-words-read.ts`; told only to his own reads and the main session. Never call either from `Descriptor.read`,
  `search.ts` or any background work: `scripts/gates/screen-words.test.ts` lists who may.
- The voice server is read through its REST API; the zod shapes accept every null and absent field its contract allows
  (`voice-server/voice-server-contract.test.ts` checks them against `apps/voice-server/openapi.json`).

- **Voice turns are read from `heard_turns`, never `turns`** (`voice-store.ts`): it hides the Pendant's turns of a call the computer heard too, the owner's own only once the computer has them as the owner's, an unknown voice's only under a computer turn that covers half of it. `scripts/gates/heard-turns.test.ts` lists the two raw readers.

- **Every archive reader polled by the agent service must bound `m.at`:** never pass `new Date(0)` or scan unindexed `messages` without a lower time bound (e.g. `CALL_CONTEXT` or a bounded max call age).
  One exemption: the gateway's Messaging reads over the `(chat, at)` index (the chat fold's cold `chatList`, a chat
  page's calls range, `host/messaging/chat-fold.ts`, `host/messaging/chat-page.ts`). A reader polled by the agent service is never exempt.

- **Stores another app holds open are read by stat, never a watch:** chat.db and the WhatsApp bridge database (`inPlaceFiles`, the
  `-wal` beside each) change in place while their processes keep them open, so a watch never hears them.
  `chat-sync` reads their stat every 500 ms (`core/file-trigger.ts`), as Reminders' store is read.

- **Chat rows never enter `messages`:** an `m.reaction` or `m.sticker` (and its redaction) goes to `reactions` or
  `stickers` (but WhatsApp's: a sticker is natively a `messages` row of type 15 there, from Desktop and the bridge alike), a version's details to `message_details` (`sources/bridges/bridged-details.ts`, `sources/whatsapp/whatsapp-details.ts`).
  Memory readers separately emit active reactions as `SourceEvent {isReaction, reaction: {key, onId?, onText?, onSender?}}`;
  units own their line and target deletions scrub their quote. Quote-check uses the target author and id, or rejects unavailable attribution, never crediting its words to the reactor. Removals, arrivals, incoming events, wrote-since, style samples
  and recent-message previews exclude them (owner, 10 Dec). Stickers stay in Messaging. A reaction in `messages`
  would also arrive as `message.received`, which must never happen.

- **Only the archive process copies.** Another process asks for one store's copy by rewriting
  `ARCHIVE/copy-now/<source>.stamp` (`COPY_NOW_DIR`, a copy ask); the archive loop copies that store alone, at most once
  a second (asks inside it coalesce into one copy after it). A copy says what it wrote (`Copied`): `messages` touch
  `MESSAGES_ARRIVED`, chat rows alone `CHATS_CHANGED` (no unit build wakes).

- WhatsApp reads live traffic and reactions through its one linked bridge. Only an explicit history import opens Desktop. Prove the same account before copying, skip known stanzas across aliases and never emit pre-link history as arrivals.

- **Copiers hold typed handles, never a database:** each store's DDL and writes live in `sources/archive/archive-store.ts`
  alone (`with<Store>Archive`), each pass copies one bounded slice, fresh rows first, its checkpoint written after the
  commit (`archive-checkpoints.ts`); `capture-archive-handles` and `copier-tests.test.ts` hold it.
