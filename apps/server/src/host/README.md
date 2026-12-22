# host/

What runs on his computer. A file imports only from its own folder and the folders above it in this list. There are no
exceptions: `scripts/gen/folder-order.ts` holds the order, and the check fails on a wrong-way import.

| Folder | What it does |
| --- | --- |
| `platform/` | The one place that knows which computer it is on: the Mac's and the Windows PC's operations, chosen once. |
| `health/` | Job, watcher and spending health, the networks he must sign in, and the record of what he changed. |
| `inbox/` | The open requests, as host code reads them. |
| `connector/` | What every connector call needs: its address, its keys, its paired apps. |
| `updates/` | Updating and starting the host safely. |
| `processes/` | The long-running jobs Life supervises: the voice server, the archive copier, the search model. |
| `outputs/` | What Life writes for him: the report, the Past calendar, the appointments. |
| `artifacts/` | Web pages he asked to publish. |
| `bridges/` | Installs, configures, runs and signs in the chat bridges. |
| `integrations/` | What is connected, how it is doing, and what a backfill would cost. |
| `messaging/` | His chats: lists, pages, marks, sends in flight, translation. |
| `acts/` | The few things Life changes for him: a to-do item, a directory entry, a deletion. |
| `settings/` | The one writer of a setting, and the values as they stand. |
| `setup/` | Setting Life up, step by step, and the settings screen's read. |
| `matters/` | His matters, as the host shows and changes them. |
| `search/` | The search worker. |
| `site-sign-in/` | Signs him in to a website, 1Password included. |
| `agents/` | His registered agents and their health. |
| `owner-requests/` | What follows his answer to a request: its effects, its push, its undo. |
| `life-thread/` | His conversation with Life. |
| `watcher/` | What runs as things arrive: watching, hearing, the watcher's jobs. |
| `design/` | The design catalog. |
| `backups/` | Backup, restore and export. |
| `status/` | Life's answer to "how are you?": the snapshot, the job cards, readiness. |
| `night/` | The nightly run and the backfill. |
| `commands/` | The `bun life` commands. |
| `http/` | The connector's routes, tools and event streams, the issuer, the brand. |
| `windows/` | The Windows app: its supervisor, tray, setup page and updates. It runs none of `commands/`. |

The two files at the root start everything: `cli.ts` is the `bun life` command, `gateway.ts` the connector's process.

## Where to start

- What the app and the agents can call: `http/tools/`, one file per subject.
- What a change of a setting does: `settings/settings-gate.ts`. What the screen reads: `setup/settings-view.ts`.
- What runs every night, and in which order: `night/processing-steps.ts`.
- Anything that differs between the Mac and Windows: `platform/host-platform.ts`.
- What may act or send for him: `.claude/rules/acts-and-sends.md`.
