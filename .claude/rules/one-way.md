---
paths:
  - "apps/server/src/**"
  - "scripts/**"
---

# Server conventions

Before adding a helper, use the one that exists: search `docs/helpers.md` (the helper for each job) for the need. Layer boundaries block (`.fallowrc.json`, `scripts/gates/imports.test.ts`); the 800-line cap is listed (`LIFE_LISTED=1`, `scripts/gates/finding-classes.ts`).

- **Setup UIs only call helper verbs; defaults live in the verb.** Never duplicate post-connect `settings.json` defaults in Mac SwiftUI or Windows setup JS.

- **Dependencies point one way** between `apps/server/src`'s layers: nothing imports the agent service. Order and enforcement (`.fallowrc.json`, `scripts/gates/imports.test.ts`): `docs/architecture.md`, "The code" and "The locks"; each folder's place: `apps/server/src/README.md`.

- **Stored instants compare as numbers** (`Date.parse`), never as strings: `isoDateTime` takes an offset (`+07:00`).

- **A sort compares one key per item** (a tuple of numbers or strings), never a pairwise rule that ties mixed pairs: that is no consistent sort (#2124).

- Service switches preserve configuration on pause and reset. Follow [service defaults and conversion guidance](../../docs/operations.md#settings). Dropping an explicit off choice would re-enable the connector.

- **Settings are one strict file, cached per process and read again when the file changes** (`apps/server/src/core/settings.ts`). A new key lands
  in code first. Core steps have no switch; the only feature switches are the personal add-ons (`core/add-ons.ts`), beside the outputs (`core/outputs.ts`), the voice naming's two flags, his choice of Draft my replies (`messaging.agentReplies`, standing ask for reply-owed matters), his Messaging signals (`messaging.readReceipts`, `messaging.typing`, per network, off by default: they send a signal, so they are his), and the sources he hides from memory (`memory.hiddenSources`, his data choice like `sources`: read doors only, `memory/corrections/hidden-sources.ts`); owner values are never defaults in code. Likewise **a new key in `truth/` lands in code first**: the
  schemas are `.strict()`, and a key the running code doesn't know stops the watcher, the nightly and the connector.

- **A new configurable is a `SETTING_DEFINITIONS` entry in the same PR** (`wire/settings/setting-definitions.ts`: label,
  section, info, the words written by Gemini); it then reaches the screen, Ask Life and `bun life settings` with no
  other code, through the one writer `changeSetting` (`host/settings/settings-gate.ts`). `scripts/gates/settings-complete.test.ts`
  fails on a stored key with no definition. The gate re-reads settings.json under its lock and the next read picks up the change.

Only `schedule.ts`'s schedules and the status snapshot's waking hours (`waking`, `host/integrations/integration-health.ts`, given `systemZone()`) follow the Mac's clock.
Where he is (`zones.jsonl`) is the phone's latest zone, whatever its age (`readZoneHere`, his decision): the
phone is the source of truth and the Life server may run anywhere. The Mac's zone only when no phone ever named one;
the voice server unreadable changes nothing. Life reads the newest heartbeat's zone (the phone app always sends one); the voice server's
own owner zone (`ownerTimeZone`) takes the newest heartbeat that names one.
