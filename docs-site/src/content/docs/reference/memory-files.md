---
title: Memory files
description: Files, formats and fields in the data folder.
code:
  - apps/server/src/core/paths.ts
  - apps/server/src/core/platform.ts
  - apps/server/src/memory/store/memory-paths.ts
  - apps/server/src/records/*.ts
  - apps/server/src/sources/archive/archived.ts
  - apps/server/src/voice-server/voice-store.ts
  - scripts/gates/memory-writers.json
---

Life separates durable owner data from computer-local host state. `LIFE_OWNER_DATA_DIR` selects the data folder (defaulting to a `Life` folder in the home directory in a checkout), which is kept in a local Git repository with no remote. Host state is stored in `LIFE_STATE_DIR`.

The directory and memory use Markdown, YAML, JSON, and JSON Lines validated by Zod schemas in `apps/server/src/records/`. Logs grow by appending records, while generated files are replaced when rebuilt. Timestamps use ISO 8601 with an offset, and local dates follow the owner's time-zone log (`memory/zones.jsonl`).

## Directory files (`truth/`)

The owner can edit directory files directly or through `change_directory_entry`. A connected assistant can also call that tool in the owner's name.

| Path | Format | What it holds |
| --- | --- | --- |
| `truth/me.md` | Markdown | The owner's profile, numbered goals, and what Life may keep. |
| `truth/people.yaml` | YAML | Known people, with handles, aliases, relations, birthdays, and languages. |
| `truth/organizations.yaml` | YAML | Organizations, their domains, handles, and members. |
| `truth/areas.yaml` | YAML | Life areas and their IDs. |
| `truth/projects/<id>.md` | Markdown with frontmatter | Each project's status, area, people, chats, repos, and notes. |

## Memory logs and generated pages (`memory/`)

Memory logs are append-only, whereas generated files (pages, situations, communication styles, and appointments) are overwritten when Life rebuilds them. Deletions and corrections append a record to `memory/corrections.jsonl` and take effect at read time.

| Path | Format | What it holds |
| --- | --- | --- |
| `memory/units/YYYY-MM-DD.jsonl` | JSONL | Deterministic daily units from chats, mail, notes, voice, and other sources. |
| `memory/episodes/YYYY-MM-DD.jsonl` | JSONL | Daily episodes produced from units. |
| `memory/observations/YYYY-MM.jsonl` | JSONL | The month's extracted facts, to-dos, promises, and quotes linked to sources. |
| `memory/pages/people/<slug>.md`, `memory/pages/areas/<slug>.md` | Markdown | Cited summary pages for people and areas. |
| `memory/situations/<slug>.json` | JSON | Current situation summaries for people and organizations. |
| `memory/project-situations/<id>.json` | JSON | Current summary for a project. |
| `memory/communication-styles/` | JSON | Per-person and per-chat writing style profiles. |
| `memory/matter-log.jsonl` | JSONL | Event log for matters and their working notes. |
| `memory/requests-for-owner.jsonl` | JSONL | Owner requests waiting on a decision and their answers. |
| `memory/ledger.jsonl` | JSONL | Actions taken on the owner's word, with evidence refs. |
| `memory/corrections.jsonl` | JSONL | Owner corrections, outdated marks, and deletions applied at read time. |
| `memory/zones.jsonl` | JSONL | Recorded time-zone offsets for bounding local days. |
| `memory/extracted.jsonl`, `memory/supersessions.jsonl`, `memory/verdicts.jsonl` | JSONL | Extraction state, retired observations, and unit verdicts. |
| `memory/people-inferred.jsonl`, `memory/people-contacts.jsonl`, `memory/closeness.jsonl` | JSONL | Model-inferred people, Contacts matches, and closeness scores. |
| `memory/read-replies/YYYY-MM.jsonl` | JSONL | Stored exchange reads, conversation summaries, and voice naming replies. |
| `memory/appointments.json`, `memory/appointment-events.jsonl` | JSON / JSONL | Upcoming appointments and calendar sync events. |
| `memory/instructions.jsonl` | JSONL | Standing instructions. |
| `memory/told-life.jsonl` | JSONL | Statements the owner asked Life to remember, verbatim. |
| `memory/learned-skills.jsonl` | JSONL | Skills learned from repeated feedback. |
| `memory/files.jsonl` | JSONL | Text and descriptions extracted from files attached to messages. |
| `memory/labels.jsonl` | JSONL | Owner importance labels on units, used to evaluate Life. |
| `memory/imported.jsonl`, `memory/unresolved.jsonl`, `memory/publications.jsonl` | JSONL | Kept imported assistant chats, unmatched names, and which days and sources were read. |
| `memory/icon-picks.jsonl` | JSONL | Icons chosen for matters and owner requests. |
| `memory/personas/`, `memory/histories/` | JSON | Persona and history summaries, written only while those add-ons are enabled. |

A single lock guards memory writes, except for a few single-line appends such as corrections. Raw imported assistant exports (Claude and ChatGPT) remain untouched in `imports/<source>/` alongside `memory/`.

## Host state (`LIFE_STATE_DIR`)

Host state is local to the computer and is not committed to the data repository. Because it contains agent records and installed plugins in addition to rebuildable indexes, keep it when moving Life to another machine.

| Path | Format | What it holds |
| --- | --- | --- |
| `memory/index.sqlite` | SQLite | Rebuildable mirror of JSONL logs and projected search tables. |
| `memory/passages.sqlite` | SQLite | Rebuildable source-backed search passages. |
| `memory/vectors.sqlite` | SQLite | Normalized float16 embeddings keyed by text hash. |
| `memory/exchange-counts.json`, `memory/mentions/<YYYY-MM>.json`, `memory/recorded-days.json` | JSON | Nightly derived counts, mentions, and recorded days. |
| `agent-service/agent-service.sqlite` | SQLite | Registered agents, waits, turns, and queued events. |
| `agent-service/t3/` | Files | Embedded T3 server settings, sign-ins, and journals (not included in backups). |
| `watch/voice.sqlite` | SQLite | Life's local index of the voice server's conversations. |
| `plugins/<id>/`, `plugin-data/<id>/` | Files / JSON | Installed plugins and their settings, state, and annotations. |

> **Note:** Copies of messages and notes (`archive/`) and voice server recordings (`voice/`) are stored outside both `LIFE_OWNER_DATA_DIR` and `LIFE_STATE_DIR`. They are kept in Life's application folder: `~/Library/Application Support/Life` on macOS and `%LOCALAPPDATA%\Life` on Windows.

## Next steps

- [Architecture](architecture.md): see which processes and server layers read and write these files
- [Storage and encryption](../privacy-and-security/storage-and-encryption.md): inspect how Life encrypts its application folder and backups
- [Deletion and retention](../privacy-and-security/deletion-and-retention.md): understand how `memory/corrections.jsonl` hides records and what remains on disk
