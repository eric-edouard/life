# Final health map synchronization

2026-12-11. Proposal for the orchestrator after the production landings and final predecessor rebase. This builder does not edit `docs/health/map.json`.

At 641d7efdb, the voice app/package globs and tooling `scripts/**` already follow W1-MOVE. The latter covers the new release entry and headless gate; no additional script glob is needed. Memory still names only root `*.ts` files. Apply this exact JSON Patch against that map, preserving the separate matters and decisions areas:

```json
[
  {
    "op": "replace",
    "path": "/areas/4/scope",
    "value": [
      "apps/server/src/memory/*.ts",
      "apps/server/src/memory/appointments/**",
      "apps/server/src/memory/asks/**",
      "apps/server/src/memory/communication-styles/**",
      "apps/server/src/memory/corrections/**",
      "apps/server/src/memory/episodes/**",
      "apps/server/src/memory/identity/**",
      "apps/server/src/memory/index/**",
      "apps/server/src/memory/intake/**",
      "apps/server/src/memory/ledger/**",
      "apps/server/src/memory/observations/**",
      "apps/server/src/memory/pages/**",
      "apps/server/src/memory/people/**",
      "apps/server/src/memory/reads/**",
      "apps/server/src/memory/refs/**",
      "apps/server/src/memory/runs/**",
      "apps/server/src/memory/search/**",
      "apps/server/src/memory/store/**",
      "apps/server/src/memory/time/**",
      "apps/server/src/memory/units/**"
    ]
  }
]
```

After B-HOST/B-DESK and the parallel voice-helper rename land, compare the final stage list and app names, sync the current docs, then run `python3 -I ~/.agents/skills/codebase-health-audit/health.py check <final-worktree>` and retain its `map ok` output. Do not replace the memory stages with a broad `memory/**` glob.

The expanded instruction test intentionally still rejects protected `apps/mac-quiet/AGENTS.md` naming `dictation.ts` on the builder base; its owner’s rename/doc change must resolve that path before the final push. The final command test remains B-HOST’s `documented-commands-exist` gate.
