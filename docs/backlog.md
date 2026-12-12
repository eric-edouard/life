# Backlog

Ideas, parked features, long-term research, and deferred cleanups moved out of GitHub Issues so open issues stay focused on active, shippable work. Each line links to its original closed issue for full context.

## Snoozed plans (ready to promote when prioritized)

- **Zero-secret credential handoff / vault** — Agents use user secrets without seeing them, filled from iOS Passwords on a card (`#1601`, `#981`).
- **Procedural skill memory** — Agents save a working procedure for a website as a reusable skill (`#1380`).
- **Faithful benchmark & eval rigor** — Sourced facts, tolerant grading, a measured judge, unified rated-statement grader, and eval accuracy (`#252`, `#33`, `#11`).

## Parked features & architecture

- **Multi-harness 1:1 assignment threads & clean native pickup** — "Continue on your Mac" across native runtimes (`#1912`).
- **Mini projects** — Artifact system (previews, done page, live results), public pages through the relay's Mac side, phone access card (`need` kind `access`), and live trials (`#1664`, `#1665`, `#1666`, `#1558`).
- **Semantic waits on-device** — Judge semantic waits with Apple's on-device model (`#983`).
- **Instinct-style closed loop** — First end-to-end loop: book a flight talked about (`#982`).
- **Fresh wakes & agent gating** — Check the owner isn't already on it, delay wakes on own promises, and revisit agent tool server gating (`#785`, `#784`).
- **One-tool retrieval** — Single tool that answers a question with Life doing retrieval inside (`#468`).
- **Act on person readings** — Predicted reactions and goal-serving reply drafts (`#397`).
- **Person months & group mentions** — A person's months from all evidence in two sizes; read group chats/recordings for who mentions whom (`#1013`, `#995`).
- **Apple Notes tags write-back** — Write inferred tags back to Apple Notes (`#452`).
- **Old photos & day prompt measurements** — Backfill old photo descriptions before Sep 2026; measure day prompt health/photo lines (`#451`, `#455`).
- **iOS wake words & hands-free routing** — Feasibility and battery benchmark (`#304`).
- **Rename `truth/`** — Directory name misleads; holds the owner's directory (`#1379`).

## Future product & agent vision

- **Agent capabilities** — Direct vs. smart mode for incoming messages (`#1376`), browser and Mac control (`#1381`), backup/cheaper helper models (`#1382`), AI phone calls in any language on confirmation (`#1274`).
- **Memory & organization** — Continuous people/org reconciliation (`#727`), suggestions as asks for projects/agents/pace (`#713`), projects taking shape from memory (`#243`), answering feelings/attention/periods/track record/ties (`#390`).
- **Payments & diagnostics** — Bank-agnostic payments beyond Revolut/Kasikorn (`#1271`), scoped anonymous diagnostics (`#1599`).
- **App footprint** — Stop bundling Codex in `Life.app` (pi built-in, Codex on demand) (`#869`).

## Voice, transcription & eval research

- **Weekly reference review** — Re-read the week with a frontier model to find what production missed (`#251`).
- **Transcription & diarization** — Measure local-first routing vs. Scribe (`#241`), overlapping-speech recovery benchmark (`#233`), Desert Ant Labs on-device models (`#232`), split a Scribe speaker holding two voices (`#220`).
- **Old days without timezone** — 38 historical days still have no zone (`#453`).

## Deferred internal cleanups & renames

- **Naming** — Rename agent service to dispatcher (`#655`), finish `identity` → `speech` rename (`#218`), readable voice conversation IDs (`#1378`), owner-by-name labels under digest/hash (`#558`).
- **Voice internals** — Single `/status` source for phone zone (`#257`), shared Mac socket wire fixture (`#226`), `events` table used as state (`#227`), single shown-turn renderer in `feed.ts` (`#230`), `read_model_spending` agents `reported` flag (`#927`).
