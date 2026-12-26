# host/

Reference: what runs on the owner's computer, and where to start.

A folder uses only the folders above it, with no exceptions.

| Folder | What it does |
| --- | --- |
| `platform/` | The one place that knows which computer it is on: the Mac's and the Windows PC's operations, chosen once. |
| `health/` | Job, watcher and spending health, the networks the owner must sign in, and the record of what the owner changed. |
| `open-requests/` | The open requests, as host code reads them. |
| `connector/` | What every connector call needs: its address, keys, paired apps, OAuth issuer, Mac link, computer screen and remote unlock sessions. |
| `updates/` | Updating and starting the host safely. |
| `processes/` | The long-running jobs Life supervises: the voice server, the archive copier, the search model. |
| `outputs/` | What Life writes for the owner: the report, the Past calendar, the appointments. |
| `artifacts/` | Web pages the owner asked to publish. |
| `bridges/` | Installs, configures, runs and signs in the chat bridges. |
| `integrations/` | What is connected, how it is doing, and what a backfill would cost. |
| `messaging/` | The owner's chats: lists, pages, marks, sends in flight, translation. |
| `acts/` | The few things Life does for the owner: a to-do item, a directory entry, a deletion, one admin command he approved. |
| `settings/` | The one writer of a setting, and the values as they stand. |
| `setup/` | Setting Life up, step by step, and the settings screen's read. |
| `matters/` | The owner's matters, as the host shows and changes them. |
| `search/` | The search worker. |
| `site-sign-in/` | Signs the owner in to a website, 1Password included. |
| `agents/` | The owner's registered agents and their health. |
| `owner-requests/` | What follows the owner's answer to a request: its effects, its push, its undo. |
| `life-thread/` | The owner's conversation with Life. |
| `watcher/` | What runs as things arrive: watching, hearing, the watcher's jobs. |
| `design/` | The design catalog. |
| `backups/` | Backup, restore and export. |
| `status/` | Life's answer to "how are you?": the snapshot, the job cards, readiness. |
| `overview/` | The shared computer overview page, its actions and assistant export uploads, served on Mac and Windows. |
| `night/` | The nightly run and the backfill. |
| `commands/` | The `bun life` commands. |
| `http/` | The connector's routes, tools and event streams, the web address and the brand. It runs none of `commands/`. |
| `windows/` | The Windows app: its supervisor, tray, setup page and updates. It runs none of `commands/`. |

The two files at the root start everything: `cli.ts` is the `bun life` command, `gateway.ts` the connector's process.

## Where to start

- What the app and the agents can call: `http/tools/`, one file per subject.
- What a change of a setting does: `settings/settings-gate.ts`. What the screen reads: `setup/settings-view.ts`.
- What runs every night, and in which order: `night/processing-steps.ts`.
- Anything that differs between the Mac and Windows: `platform/host-platform.ts`.
- What may act or send for the owner: `.claude/rules/acts-and-sends.md`.
