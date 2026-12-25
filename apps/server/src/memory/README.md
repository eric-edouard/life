# memory/

Reference: Life's memory, and where to start.

It holds what came in, what it means, and what needs the owner. A folder uses only the folders above it, with no
exceptions.

| Folder | What it does |
| --- | --- |
| `store/` | Paths, the one lock, appended reads and the commit. |
| `corrections/` | The owner's corrections and deletions, applied at read. |
| `time/` | Day math and the time zones the owner was in. |
| `identity/` | The people and places the owner wrote down, and the names they give. |
| `asks/` | What an ask to the owner is made of. |
| `refs/` | References into the memory. |
| `runs/` | Run logs and spending. |
| `units/` | Sources, turned into units. |
| `index/` | The memory index. |
| `people/` | Who someone is, naming, closeness. |
| `episodes/` | Units grouped into episodes. |
| `observations/` | What an episode says. |
| `ledger/` | The ledger. |
| `pages/` | Person, area and project pages, and situations. |
| `intake/` | Arrivals and imports. |
| `communication-styles/` | How the owner writes to someone. |
| `appointments/` | Appointments found in what came in. |
| `search/` | Search over the memory. |
| `replies/` | The rules for a matter that owes a reply. Pure: no storage. |
| `matters/` | The matter record: its log, index, steps and rules. |
| `owner-requests/` | The request record: its log, state, drafts and send. |
| `lookups/` | Finds one thing by its reference. |
| `needs-owner/` | What needs the owner now: their moves, asking, showing it, taking the answer. |
| `reads/` | Pages and feeds for the app and the agents. |
| `observer/` | Learns situational skills from recurring owner feedback. Reads what arrives and changes matters. |

The files at the root cross every folder: `day-records.ts` writes closed-day records at night, `delete-from-memory.ts` and `deletion-targets.ts` delete, `derived-stores.ts`
lists what can be rebuilt, `historical-collection.ts` reads older months when the owner asks for them.

## Where to start

- What a request to the owner is, and how it is stored: `owner-requests/requests-for-owner.ts`.
- What needs the owner right now: `needs-owner/owner-request-model.ts`.
- How a message becomes a matter: `observer/matter-arrival.ts`.
- Who may write which file: the table in `.claude/rules/memory.md`.
