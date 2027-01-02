# Glossary: Folders and client boundaries

## Folders

| Word | Means | Use in context |
|---|---|---|
| owner data dir | The owner's data repo: `truth/`, `memory/` (`OWNER_DATA_DIR`, env `LIFE_OWNER_DATA_DIR`). No git remote, ever. | |
| Life state dir | Life's own state: settings, log, the search index (`LIFE_STATE_DIR`, env too). | |
| machine dir | One per computer: the archive, the locks, Codex's home (`MACHINE_DIR`). | |
| Life code dir | Life's code, prompts and assets (`LIFE_CODE_DIR`, env too). | |
| time zone | Where the owner was, for local days (`zones.jsonl`, `memory/time/zone-store.ts`): a recorded line's at that instant (`zoneAt`), the present's the latest noticed (`zoneNow`); where he is now is the phone's latest zone, else the Mac's (`readZoneHere`). | |
| settled day | A day whose stored zone derived lines never change, so its units keep their dates and ids: a day a record cites by a unit id, one on or after the first episode, a deferred day that holds units, and one neighbour each side (`settledDays`, `historical-zones.ts`). | |
| travel day | A derived-era day whose own sent mail shows the zone changing between its known neighbours (it names both the zone of the known day before and of the one after, and they differ), a clock change included (2023-10-30, Europe's DST switch). Deferred, with no units, until a source can tell which part of the day was where (`historicalZonesOf`). | |
| derived era | The days before his first zone record that has no `source` (`derivedEraEnd`, `historical-zones.ts`): the only days photo offsets and sent-mail Date headers may set, defer or gap. | |
| boundary zone | One layer of the code in fallow's checks (`.fallowrc.json`). | |
| observation restoration | His taking back of an observation's outdated status (`observations-restored`): observation ids only, read by `outdatedBy`; no matter state. | |
| people file | The strict stored directory document `truth/people.yaml` (`records/people-file.ts`), including the owner’s entry and its canonical parser. | PeopleFile |
| closeness line | One appended judgment in `memory/closeness.jsonl` (`records/closeness-line.ts`); its complete history is retained. | Closeness |
| projected agent status | An agent’s activity as read now: its stored active lifecycle split into running or waiting; ended, stopped and handed over keep their stored labels (`wire/agent-status.ts`). | ProjectedAgentStatus |

Next: the [architecture](../architecture.md) and [every record](../SCHEMA.md).

### Kit and phone client boundaries

| Word | Meaning | Code |
|---|---|---|
| network name | The wire network identifier and its display name; no transport ownership. | `NetworkName` |
| storage incident | A raw page storage problem and its evidence, distinct from the screen’s capture condition. | `StorageIncident` |
| card marker | The small mark beside a thread card. Request card indicator. UI only. | `RequestMarker` |
| opened card | A card held by an open route so the field targets the visible card. Opened request. | `OpenedCards` |
| capture condition | The current screen projection of the phone’s Pendant evidence. Its recovery (`CaptureCondition.Recovery`) is what one button can do about it; its phone-side reason (`phoneSideReason`) is the iPhone’s own known cause, said by Siri, Shortcuts and the Watch. | `CaptureCondition` |
| read store | One read kind’s state, flights and bounded keyed pages. App data cache and loading state. | `ReadStore` |
| background budget | Admission limits and measured wall time, process CPU, wake count and work for one run. | `BackgroundBudget` |
| delivery mode | Whether a captured answer must go live or may wait for the captured pairing. Answer delivery policy. | `DeliveryMode` |
| prompt suggestion | Ephemeral predicted next ask from the embedded T3 server for the latest settled Ask Life reply (`AGENT_SERVICE_PROMPT_SUGGESTION`, served on `read_life_conversation`). | `PromptSuggestion` |
