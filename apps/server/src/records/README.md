# records/

Reference: the strict Zod schemas for every record Life stores on disk.

These shapes define the owner's memory, truth, and durable state files (never wire-only shapes — those live in `../wire/`).

| Area | Key files | What it defines |
| --- | --- | --- |
| Shared primitives | `fields.ts`, `source.ts`, `zone.ts`, `file-entry.ts`, `owner-text.ts`, `owner-change.ts` | Reusable schema fields, source tags, time zones, file entries, owner edits. |
| Memory pipeline | `unit.ts`, `episode.ts`, `observation.ts`, `extracted.ts`, `correction.ts`, `supersession.ts`, `memory-label.ts`, `unresolved.ts` | Append-only memory layers from raw units through episodes, observations and corrections. |
| Matters & appointments | `matter.ts`, `matter-event.ts`, `appointment.ts`, `appointment-event.ts`, `ledger-entry.ts`, `publication.ts` | Open/closed matters, calendar appointments, to-do ledger lines, published pages. |
| People, truth & areas | `people-file.ts`, `inferred-person.ts`, `contact-person.ts`, `project.ts`, `areas.ts`, `organizations.ts`, `situation.ts`, `closeness-line.ts` | Truth directory entries, inferred people, projects, areas and current situation. |
| Chats & style | `chats.ts`, `chat-mark.ts`, `chat-read-through.ts`, `chat-filter-reading.ts`, `communication-style.ts`, `imported.ts` | Chat metadata, local marks/read cursors, style profiles, imported history. |
| Agents, add-ons & evals | `registered-agent.ts`, `learned-skill.ts`, `persona.ts`, `history.ts`, `icon-pick.ts`, `fact-check.ts`, `fact-check-answer.ts`, `eval-score.ts`, `verdict.ts`, `model-analysis-result.ts` | Registered agent records, learned skills, personas/histories, eval and fact-check outputs. |

## Where to start

- Schema inventory and storage contracts: `stored-schema-inventory.test.ts` and `docs/SCHEMA.md`.
- Changing any stored shape: follow the 5-category migration flow in `.claude/rules/memory.md`.
- Wire-only shapes sent to the phone or agents belong in `../wire/`, not here.
