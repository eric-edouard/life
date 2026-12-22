# memory/

Life's memory: what came in, what it means, and what needs the owner. A file imports only from its own folder and the
folders above it in this list. There are no exceptions: `scripts/gen/folder-order.ts` holds the order, and the check
fails on a wrong-way import.

| Folder | What it does |
| --- | --- |
| `store/` | Paths, the one lock, appended reads and the commit. |
| `corrections/` | His corrections and deletions, applied at read. |
| `time/` | Day math and the zones he was in. |
| `identity/` | `truth/` and the names it gives. |
| `asks/` | What an ask to him is made of. |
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
| `communication-styles/` | How he writes to someone. |
| `appointments/` | Appointments found in what came in. |
| `search/` | Search over the memory. |
| `replies/` | The rules for a matter that owes a reply. Pure: no storage. |
| `matters/` | The matter record: its log, index, steps and rules. |
| `owner-requests/` | The request record: its log, state, drafts and send. |
| `lookups/` | Finds one thing by its reference. |
| `needs-owner/` | What needs him now: his moves, asking him, showing it, taking his answer. |
| `reads/` | Pages and feeds for the app and the agents. |
| `observer/` | Reads what arrives and changes matters. |

The files at the root cross every folder: deleting from the memory, the derived stores and collecting history.

## Where to start

- What a request to him is, and how it is stored: `owner-requests/requests-for-owner.ts`.
- What needs him right now: `needs-owner/owner-request-model.ts`.
- How a message becomes a matter: `observer/matter-arrival.ts`.
- Who may write which file: the table in `.claude/rules/memory.md`.
