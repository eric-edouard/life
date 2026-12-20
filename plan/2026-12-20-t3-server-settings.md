# Embedded T3 Server Settings Integration [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/t3-composer-suggestions
Thread: e9cb3a81-9093-408f-b5c8-77f43f0d3c53
PRs: pending

## Outcome (incorporating Fable's review)

### Batched into `t3/t3-composer-suggestions` (`T3_SETTINGS_LIFE_HOLDS` in `t3-server.ts`)
1. **`keepAwakeWhileAgentsWork: true`** — Explicitly held `true` (matches upstream default; runs `caffeinate -i -w <pid>` only while a run is active; no network, no extra turn).
2. **`idleCompaction: "off"`** — Prevents Claude's `resume_return` `AskUserQuestion` runtime request (which Life's agent service does not answer, risking a hang on resumed large threads) while leaving native auto-compaction untouched and keeping `"beforeCacheExpires"` background runs off.

### Explicitly kept out of this batch (per Fable's trace)
3. **`backgroundCompactionEnabled`** — Safe for Codex (`features.async_compaction`), but on Claude it forks an untracked post-turn `/compact` process whose `compactCopy` strips `hooks` (Life's send guard) and whose summary is discarded by `provider-session.detach`. Needs a Codex-only gate in a separate follow-up.
4. **`autoUpdateProviders`** — Left alone (conflicts with 19 Dec direction that Life writes no provider setting and updates the owner's own `claude`/`codex` installs unattended). Surface as a decision for the owner.
5. **`fallbackModelSelection`** — Left `null` (would substitute another model in place of an agent's pick).
6. **`mcpGatewayEnabled`** — Kept held `false` (external HTTP MCP egress / `SECURITY.md`).

## Milestones

- [x] Plan review via Fable · T01
- [x] Apply approved T3 settings and tests · T02
