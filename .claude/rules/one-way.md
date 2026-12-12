---
paths:
  - "apps/server/src/**"
  - "scripts/**"
---

# Server conventions

Before adding a helper, use the one that exists: search `docs/helpers.md` (the helper for each job) for the need. The layers and the 800-line cap are checked by `.fallowrc.json` and `scripts/gates/imports.test.ts`.

- **Setup UIs only call helper verbs; defaults live in the verb.** Never duplicate post-connect `settings.json` defaults in Mac SwiftUI or Windows setup JS.

- **Dependencies point one way** between `apps/server/src`'s layers: nothing imports the agent service. Order and enforcement (`.fallowrc.json`, `scripts/gates/imports.test.ts`): `docs/architecture.md`, "The code".

- **Stored instants compare as numbers** (`Date.parse`), never as strings: `isoDateTime` takes an offset (`+07:00`).

- **A sort compares one key per item** (a tuple of numbers or strings), never a pairwise rule that ties mixed pairs: that is no consistent sort (#2124).

- Service switches `desk`, `backup` and `connector` preserve their configuration on off and reset; `off: true` pauses them. Legacy `connector: false` normalizes on read for backward compatibility without rewriting stored data.

- **Settings are one strict file, cached per process and read again when the file changes** (`apps/server/src/core/settings.ts`). A part left out is off (one exception: `desk.webSearch` left out takes Life's chain, `WEB_SEARCH_CHAIN`, his word); a new key lands
  in code first. Core steps have no switch; the only feature switches are the personal add-ons (`core/add-ons.ts`), beside the outputs (`core/outputs.ts`), the voice naming's two flags, and his Messaging signals (`messaging.readReceipts`, `messaging.typing`, per network, off by default: they send a signal, so they are his); owner values are never defaults in code. Likewise **a new key in `truth/` lands in code first**: the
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
