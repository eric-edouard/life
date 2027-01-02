# memory/units/

Unit ingestion, normalization, storage, reading, passages, recorded days, time zones, source registry, and unit verdicts.

## What lives here

| Area | Key files |
| --- | --- |
| Core unit model & IO | `units.ts`, `unit-ids.ts`, `unit-rules.ts`, `unit-words.ts`, `unit-lines.ts`, `unit-now.ts`, `unit-chapters.ts`, `unit-writer.ts`, `read-units.ts`, `build-units.ts`. |
| Gathering & sources | `gather.ts`, `sources.ts`, `source-registry.ts`, `agent-source.ts`, `life-mail.ts`, `record-plugin-source.ts`, `record-publication.ts`, `voice-units.ts`, `told-life.ts`, `record-told-life.ts`, `call-line.ts`, `tags.ts`. |
| Files & messages | `read-files.ts`, `record-files.ts`, `file-byte-readers.ts`, `message-by-id.ts`, `message-files.ts`, `computer-twin-deletions-read.ts`. |
| Passages & verdicts | `passages.ts`, `passage-writer.ts`, `passage-rebuild.ts`, `unit-verdicts.ts`, `record-verdicts.ts`, `quote-check.ts`, `matter-confirmed-units.ts`. |
| Time, periods & coverage | `activity-days.ts`, `changed-periods.ts`, `period-writer.ts`, `coverage.ts`, `episode-span.ts`, `historical-zones.ts`, `recorded-days-writer.ts`, `read-recorded-days.ts`, `recording-cut.ts`. |

## Where to start

- Reading and writing units: `read-units.ts`, `unit-writer.ts`, `units.ts`.
- Building units from sources: `gather.ts` → `build-units.ts`.
- Source registration and metadata: `source-registry.ts` and `sources.ts`.
- Passages and quote verification: `passages.ts` and `quote-check.ts`.
