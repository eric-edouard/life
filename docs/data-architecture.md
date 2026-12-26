# Data architecture

Explanation of how Life turns evidence into memory and decides when to involve an agent.

```mermaid
flowchart TD
  subgraph capture["1 · Capture"]
    original["Apps, imports and Voice"] --> evidence["Source records and archives"]
  end
  subgraph memory["2 · Memory"]
    evidence -->|Across the day| history["Units → episodes → observations"]
    history --> pages["Cited pages and search"]
    evidence -->|On arrival| attention["Attention → Matters"]
  end
  pages --> read["App and connector reads"]
  evidence -. Verify the original .-> read
  subgraph action["3 · Action"]
    attention -->|When work is due| life["Life tracks assignments and wakes"]
    life --> agent["An agent in T3 chooses a response"]
    agent --> checks["Life checks authority and records the outcome"]
  end
  agent -. Look up evidence .-> read
```

“The appointment moved to Friday.” The chat archive keeps the message and its source identifier.
Attention can update an open Matter as soon as the change arrives. An agent waiting for a date
can wake before the nightly run. It might check the original message and suggest a reply.
Only the owner can approve sending that exact draft.

Later, Life reads the day across sources. It can record the new plan as a dated observation with a
citation. The message is evidence of a change of plans. It cannot prove attendance. The owner can follow the
citation back to the message even if the agent runtime is offline.

## Where the records live

The installed root is `~/Library/Application Support/Life` on macOS and `%LOCALAPPDATA%\Life` on
Windows. Both hosts use the same memory formats. [Windows setup](use/windows.md) lists the available
sources. A checkout defaults to `~/Life` for owner data and `derived/` for state. The app supplies
[separate roots](../apps/server/src/core/paths.ts) through `LIFE_OWNER_DATA_DIR` and `LIFE_STATE_DIR`.

### Capture

- [Source readers](sources.md) read some records in place, such as iMessage on macOS. Availability
  then depends on the original app. The archive process copies other sources into separate stores in
  `archive/`. Sources advance independently. A deleted message or an older note version may survive
  only there. Messaging bridges and their Matrix homeserver keep their own sync state.
- The [phone](voice/README.md) holds recording packs and tracks receipts, the timeline, uploads and
  pending edits. The Voice server owns the audio and its own database. Life reads the feed over the
  Voice API, so recording can continue during a Life restart. Voice has a separate backup.
- Original assistant exports stay in `data/imports/`. A newer export sits beside earlier copies.
  Losing an older copy can lose a conversation that disappeared from the service.

### Memory

The local Git repository in `data/` has no remote. The owner defines people, projects and goals in
`truth/`. Under `memory/`, the pipeline writes daily units and episodes, monthly observations and
corrections as JSON Lines. Each line is a separate record. JSON holds summaries such as the current
situation. Markdown pages for people and areas cite the observations behind them. The
[record schema](SCHEMA.md) describes the files and their writers.

A few examples from the [memory paths](../apps/server/src/memory/store/memory-paths.ts) show which
files you can read as pages and which hold the evidence.

```text
data/memory/
├── units/YYYY-MM-DD.jsonl
├── episodes/YYYY-MM-DD.jsonl
├── observations/YYYY-MM.jsonl
├── corrections.jsonl
├── matter-log.jsonl
├── situations/<id>.json
└── pages/
    ├── people/<id>.md
    └── areas/<id>.md
```

The Matter log records changes to open work. Its index can be rebuilt separately while the main
index serves recall. That main index mirrors records and supports keyword search. Passages need
the original source text to rebuild. Vectors are expensive to compute, so rebuilding the main
index leaves them intact. Messaging also keeps chat search separate from live updates so building
a search index need not delay incoming messages.

### Action

Life’s [agent service](architecture.md#who-runs-an-agent) owns assignments, waits and turn outcomes.
Losing those records can strand unfinished work. T3 owns sessions and tool execution. Its private
runtime directory stays out of Life exports. The [web relay](../apps/web-relay/store.ts) stores
routing information and signup state. It has no copy of personal memory.
See [what leaves the host](../SECURITY.md) for model and connection boundaries.

## What survives a restore

[Backup and restore](use/backup.md) covers the Life snapshot and the separate Voice snapshot.
Life exports owner data, registered archives and selected state, including the agent service database,
photo descriptions and the local Voice feed copy. A description can be generated again at the cost
of another model call. Life fetches Apple Health again from Voice and rebuilds chat changes on the next sync.
Settings and delivery records share the state directory with disposable indexes, so deleting that
directory can lose work.

[Rebuilding derived stores](operations.md#historical-collection) requires the underlying records. An index alone cannot
recover missing history. Check the original source, its archive and the relevant backup first.

## Host store reference

Paths are relative to the installed root. The [source registry](../apps/server/src/memory/units/sources.ts)
lists every supported archive, including those absent on this host. SQLite sidecars belong to their
database. The last column shows how the memory pipeline rebuilds a store. Other rows are outside
that pipeline. The [derived stores](../apps/server/src/memory/derived-stores.ts) are all excluded
from [exports](../apps/server/src/host/backups/export.ts). For other state, see the
[export tests](../apps/server/src/host/backups/export.test.ts).

<!-- stores:start -->

| Path | Kind | Rebuilt by |
| --- | --- | --- |
| `archive/github.sqlite` | Archive |  |
| `archive/gmail.sqlite` | Archive |  |
| `archive/instagram.sqlite` | Archive |  |
| `archive/line.sqlite` | Archive |  |
| `archive/linkedin.sqlite` | Archive |  |
| `archive/messenger.sqlite` | Archive |  |
| `archive/notes.sqlite` | Archive |  |
| `archive/phone.sqlite` | Archive |  |
| `archive/screen.sqlite` | Archive |  |
| `archive/telegram.sqlite` | Archive |  |
| `archive/whatsapp.sqlite` | Archive |  |
| `state/agent-service/agent-service.sqlite` | State |  |
| `state/chat-changes.sqlite` | State |  |
| `state/chat-search.sqlite` | Derived | chat-sync's next passes, in slices |
| `state/memory/exchange-counts.json` | Derived | Step `exchange-counts` |
| `state/memory/index.sqlite` | Derived | Step `index` |
| `state/memory/matter-index.sqlite` | Derived | its next read, folding the matter log again in one transaction |
| `state/memory/mentions` | Derived | Step `mentions` |
| `state/memory/passages.sqlite` | Derived | Step `passages` |
| `state/memory/period-cursors.sqlite` | Derived | its next reader (`readChangedPeriods`): every period dirty once, outputs gated by their stored inputs |
| `state/memory/photo-descriptions.sqlite` | State |  |
| `state/memory/recorded-days.json` | Derived | Step `recorded-days` |
| `state/memory/satellite-photos.sqlite` | State |  |
| `state/memory/skill-selections.json` | Derived | the observer's next passes, selecting in-scope skills for each matter again |
| `state/memory/vectors.sqlite` | Derived | the watcher's embed timer, every searched text again (local model, `embedNew`) |
| `state/message-translations.sqlite` | State |  |
| `state/screen-words-search.sqlite` | Derived | the next screen-words search, indexing incrementally from archive/screen.sqlite |
| `state/watch/apple-health.sqlite` | State |  |
| `state/watch/voice.sqlite` | State |  |

<!-- stores:end -->

Regenerate this table with `LIFE_UPDATE_DATA_DOC=1 bun test scripts/gates/derived-stores.test.ts`.
For record fields and writers, see the [schema](SCHEMA.md).
