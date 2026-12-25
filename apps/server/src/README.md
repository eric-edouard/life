# The server

Reference: the parts of Life's server, and where to start.

Everything Life hears about the owner's day comes in at the top of this list and works its way down: it is read,
remembered, shown, and at the very end an agent may act on it. A folder uses only the folders above it.

| Folder | What it does |
| --- | --- |
| `core/` | The toolbox: the clock, files, locks, settings, secrets, which computer it is on. [Its parts](core/README.md). |
| `wire/` | The shapes Life sends to the phone and the agents and never stores, and the settings' list. |
| `records/` | The shape of every record Life stores. [Its parts](records/README.md). |
| `models/` | Asking an AI model a question. [Its parts](models/README.md). |
| `voice-server/` | Asking the voice server for what was said, and by whom. [Its parts](voice-server/README.md). |
| `phone-push/` | Reaching the owner's phone. [Its parts](phone-push/README.md). |
| `sources/` | Reading each app and service the owner uses, and how to add one. [Its parts](sources/README.md). |
| `todo-list/` | The owner's to-do list, in Apple Reminders or Google Tasks. [Its parts](todo-list/README.md). |
| `payments/` | The owner's payments, read from their money tool. |
| `plugins/` | Owner-installed local plugins (`$LIFE_STATE_DIR/plugins/`). [Its parts](plugins/README.md). |
| `memory/` | What Life remembers and what needs the owner. [Its parts](memory/README.md). |
| `personal/` | The add-ons on top of the memory: personas and histories. |
| `events/` | What can wake an agent: a message, a payment, an arrival, an ended call. |
| `agent-service-reads/` | Looking at the agents' work without changing it. [Its parts](agent-service-reads/README.md). |
| `host/` | What runs on the owner's computer. [Its parts](host/README.md). |
| `agent-service/` | Starts and wakes the owner's agents. [Its parts](agent-service/README.md). |
| `test-data/` | Made-up data for the tests. Nothing that ships uses it. |

## Where to start

Follow one message and you have seen most of it:

1. It is copied as it arrives: `sources/archive/archive-store.ts`.
2. It becomes part of the memory: `memory/units/build-units.ts`.
3. Life notices something in it: `memory/observer/matter-arrival.ts`.
4. The phone reads it: `host/http/tools/`, one file per subject.
5. An agent wakes for it: `agent-service/wakes/wake-due.ts`.

[What is locked](../../../docs/architecture.md#the-locks) says what the checks refuse, and how to change it on purpose.
