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

Life separates your durable data from host state. `LIFE_OWNER_DATA_DIR` chooses the data folder (in a checkout it defaults to a folder named `Life` in your home directory), kept in a local Git repository with no remote. Host state lives in `LIFE_STATE_DIR`.

The directory and memory include Markdown, YAML, JSON and JSON Lines validated by Zod schemas in `apps/server/src/records/`. Logs grow by appending records, while generated files can be replaced. Times are ISO 8601 with an offset, and local dates follow your time-zone log (`memory/zones.jsonl`).

## Directory files (`truth/`)

You can change the directory directly or through `change_directory_entry`. A connected assistant can also use that tool in your name.

| Path | Format | What it holds |
| --- | --- | --- |
| `truth/me.md` | Markdown | Your profile, numbered goals and what Life may keep. |
| `truth/people.yaml` | YAML | People you know, with handles, aliases, relations, birthdays and languages. |
| `truth/organizations.yaml` | YAML | Organizations, their domains, handles and members. |
| `truth/areas.yaml` | YAML | Your life areas and their ids. |
| `truth/projects/<id>.md` | Markdown with frontmatter | Each project's status, area, people, chats, repos and notes. |

## Memory logs and generated pages (`memory/`)

Memory logs grow by appending records, while generated files (pages, situations, communication styles and appointments) can be replaced as Life rebuilds them. Deletions and corrections append a record to `memory/corrections.jsonl` and are applied at read time.

| Path | Format | What it holds |
| --- | --- | --- |
| `memory/units/YYYY-MM-DD.jsonl` | JSONL | Deterministic daily units from chats, mail, notes, voice and other sources. |
| `memory/episodes/YYYY-MM-DD.jsonl` | JSONL | Daily episodes produced from units. |
| `memory/observations/YYYY-MM.jsonl` | JSONL | The month's extracted facts, to-dos, promises and quotes linked to sources. |
| `memory/pages/people/<slug>.md`, `memory/pages/areas/<slug>.md` | Markdown | Cited summary pages for people and areas. |
| `memory/situations/<slug>.json` | JSON | Current situation summaries for people and organizations. |
| `memory/project-situations/<id>.json` | JSON | Current summary for a project. |
| `memory/communication-styles/` | JSON | Per-person and per-chat writing style profiles. |
| `memory/matter-log.jsonl` | JSONL | Event log for matters and their working notes. |
| `memory/requests-for-owner.jsonl` | JSONL | Cards waiting on your decision and their answers. |
| `memory/ledger.jsonl` | JSONL | Actions taken on your word, with evidence refs. |
| `memory/corrections.jsonl` | JSONL | Your corrections, outdated marks and deletions applied at read time. |
| `memory/zones.jsonl` | JSONL | Recorded time-zone offsets for bounding local days. |
| `memory/extracted.jsonl`, `memory/supersessions.jsonl`, `memory/verdicts.jsonl` | JSONL | Extraction state, retired observations and unit verdicts. |
| `memory/people-inferred.jsonl`, `memory/people-contacts.jsonl`, `memory/closeness.jsonl` | JSONL | Model-inferred people, Contacts matches and closeness scores. |
| `memory/read-replies/YYYY-MM.jsonl` | JSONL | Stored exchange reads, conversation summaries and voice naming replies. |
| `memory/appointments.json`, `memory/appointment-events.jsonl` | JSON / JSONL | Upcoming appointments and calendar sync events. |

| `memory/instructions.jsonl` | JSONL | Your standing instructions. |
| `memory/told-life.jsonl` | JSONL | What you asked Life to remember, in your words. |
| `memory/learned-skills.jsonl` | JSONL | Skills learned from your repeated feedback. |
| `memory/files.jsonl` | JSONL | Text and descriptions read from files attached to messages. |
| `memory/labels.jsonl` | JSONL | Your importance labels on units, used to evaluate Life. |
| `memory/imported.jsonl`, `memory/unresolved.jsonl`, `memory/publications.jsonl` | JSONL | Which imported assistant chats are kept, names Life could not match, and which days and sources were read. |
| `memory/icon-picks.jsonl` | JSONL | Icons chosen for matters and requests. |
| `memory/personas/`, `memory/histories/` | JSON | Persona and history summaries, written only while those add-ons are on. |

One lock guards memory writes; a few single-line appends, such as corrections, write without it.

Raw imported assistant exports (Claude and ChatGPT) are kept untouched in `imports/<source>/` beside `memory/`.

## Host state (`LIFE_STATE_DIR`)

Host state is local to the computer and is not committed to your data repository. It includes rebuildable indexes as well as agent records and installed plugins; keep it when moving Life.

| Path | Format | What it holds |
| --- | --- | --- |
| `memory/index.sqlite` | SQLite | Rebuildable mirror of JSONL logs and projected search tables. |
| `memory/passages.sqlite` | SQLite | Rebuildable source-backed search passages. |
| `memory/vectors.sqlite` | SQLite | Normalized float16 embeddings keyed by text hash. |
| `memory/exchange-counts.json`, `memory/mentions/<YYYY-MM>.json`, `memory/recorded-days.json` | JSON | Nightly derived counts, mentions and recorded days. |
| `agent-service/agent-service.sqlite` | SQLite | Registered agents, waits, turns and queued events. |
| `agent-service/t3/` | Files | The embedded T3 server's settings, sign-ins and journals. Not included in backups. |
| `watch/voice.sqlite` | SQLite | Life's local index of the voice server's conversations. |
| `plugins/<id>/`, `plugin-data/<id>/` | Files / JSON | Installed plugins and their settings, state and annotations. |

Copies of messages and notes (`archive/`) and the voice server's recordings (`voice/`) are in neither folder. They are in Life's application folder on the computer: `~/Library/Application Support/Life` on macOS, `%LOCALAPPDATA%\Life` on Windows.

Privacy and security: [Storage and encryption](../privacy-and-security/storage-and-encryption.md) and [Deletion and retention](../privacy-and-security/deletion-and-retention.md).

Next: [Architecture](architecture.md).
