# Make plugin changes take effect while Life runs [DRAFTING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: plan/plugin-gaps
PRs: Money first, then Life

Keep bank reads working. After a change, every running host and search worker must use only the currently approved plugin and inputs. No manual restart after rollout. Evidence at `8a98ef3ad8`, paths relative to `apps/server/src` unless noted. Checks below are planned.

## Milestones

- [ ] Money · Prove the subprocess on the current host before removing entry.
- [ ] Life · Switch to one runtime, reconcile changes and retire unused contracts.

### 1. Money repository

Replace `life-plugin/plugin.json:2` and `life-plugin/index.mjs:6-40` with a stdio JSON-RPC command declaring `payments`, same id, name and integration terms. Return those from initialize, then serve `payments.between` and `payments.readSync` with the same local tx and status reads (`src/cli.ts:407-430`). Prefer reusing the read functions directly to avoid orphan CLI children. Verify executable lookup, data location and minimal environment under the packaged supervisor (`plugins/plugin-process.ts:70-118,199-206`).

Life already enforces each timeout, but sends no deadline in params. A timeout kills the shared process and rejects **all** concurrent calls (`plugins/plugin-process.ts:397-430,625-645`). Preserve the 10s default and allow the full 20s booking read (`events/event-channels.ts:95,194`). Test concurrent failure, cleanup and recovery after backoff, empty and populated ranges, exact amounts, dates and sync errors against the old adapter on a copy.

With owner approval, back up the installed folder and state, replace via the approved installer, restart once through normal supervision and verify real reads, day placement and health on today's Life. Force install removes the prior folder first (`plugins/plugin-state.ts:367-383`). On any mismatch restore the prior folder and approval state on that host, restart and recheck. Keep Life PR blocked until proven. Never roll Money back to entry on command-only Life.

### 2. Life repository

1. Require command, reject entry even alongside command, delete import/configure and mode branches. Entry imports directly, bypassing subprocess host RPC and secret injection (`plugins/contract.ts:132-155`, `plugins/loader.ts:558-601`, `plugins/plugin-process.ts:98-118,239-256`). Use “this computer” in `host/commands/plugin-command.ts:103`. Retire only plugin `todoList` (accepted but no binding, `plugins/contract.ts:14-21`, `plugins/loader.ts:493-548`) and annotation kind `day` (`wire/plugin-annotation.ts:5-12`). Readers cover chat, message, draft, person and matter (`host/messaging/chat-page.ts:563,722`, `chat-page-drafts.ts:38`, `host/http/tools/memory-read-tools.ts:405`, `matter-tools.ts:217`). Preserve stored keys, day reads and day.closed (`plugins/plugin-annotations.ts:92-99`, `plugins/contract.ts:25-44`).
2. Two load sites. Every ordinary CLI/helper invocation including agent service and Windows host loads before dispatch, except installer hooks and satellite (`agent-service/life-entry.ts:14-25`, `host/cli.ts:906-923`). Each pooled search worker boots its own registry (`host/search/search-in-worker.ts:40-50`, `search-worker.ts:160-178`). Skip execution entirely for plugin management commands. Keep one-shot reads at startup. In every long-lived invocation and worker, poll a shared per-plugin revision on an unref'd timer and check it before dispatch, including reverse RPC. No process-local broadcast.
3. Serialize writers. Mark the id unavailable **before** mutation, publish a fresh revision atomically after success, recover interrupted changes closed. Cover install/force, enable/disable, pending/answer, remove, settings including allowed chats and secret set/unset (`plugins/plugin-state.ts:160-222,371-383,418-437`, `host/owner-requests/answer-result.ts:639`, `plugins/plugin-settings.ts:102-138,201-223`, `plugins/plugin-secrets.ts:65-98`). Never execute staging folders or newly dropped files on a poll. Bind approval to the installed code and permissions. A late approval or initialize cannot revive replaced code.
4. Reconcile only changed ids. Revoke stale calls, stop the child, unregister all contributions, then publish a fully validated replacement only if still approved. Global close misses payments and sources and clears unrelated proposals and limits (`plugins/loader.ts:181-191,517-553`). Remove from all source indexes, guard historical lookups, unregister payments and invalidate cached sync and annotation views (`memory/units/sources.ts:116-135`, `payments/backend.ts:45-48`, `host/integrations/integrations.ts:489-495`, `plugins/plugin-annotations.ts:45-74,174-190`). Reject stale tool handles and pending actions without retry (`host/http/mcp.ts:118-150`, `plugins/plugin-actions.ts:190-226`).
5. Replace the Money-only selector with the sole approved enabled payments provider. Require explicit payment capability and approval before reading. Reject a second provider at enable, fail closed with a conflict if two are already enabled. Never choose by load order or silently switch on crash. Keep a phone control via plugin state with the same owner approval for re-enable, unless the owner accepts CLI-only control. Preserve payWith. Remove backend from strict schema, rows, names, maps and generated fixtures (inventory below). Before conversion inventory all installed manifests and stored selections. Back up and run an approved idempotent forward conversion before strict parsing. Preserve off, missing and unselected states without activating reads. Resolve mixed-capability plugins with the owner before disabling unrelated features. Follow `.claude/rules/memory.md:197`.

**Regression** Run a separate writer against warm host and pooled workers on macOS and Windows. Exercise every mutation above, denial, same-id replacement, stale answers, broken init, missed ticks and rapid toggles. Assert no post-revocation dispatch, no duplicate registrations, unaffected plugin continuity and fresh settings/secrets. Test zero, one and conflicting providers, fresh/upgrade parity, restore, both phone controls, approval wording, rejected retired fields and preserved annotations.

**Docs** Update install-a-plugin and how-its-built/agents/plugins (both line 8), regenerate plugin-api from `docs-site/scripts/generate-reference.ts:149-191,266-382,394`. Update `/SECURITY.md:56,277`, `apps/server/src/plugins/README.md:23-41` and `docs/glossary.md:332,435-437`. Distinguish local plugins from the Claude plugin. Keep the warning that subprocesses run with user permissions.

## Payments inventory

Keep the shared features. Money supplies transactions. Deleting Life's consumers would lose the following.

| Consumer | Without a provider and cost of removal | Evidence |
| --- | --- | --- |
| read_payments | Hidden. Removal loses transaction and spending queries. | host/http/tools/money-tools.ts:23-24, memory/reads/payments-read.ts:21 |
| payment.booked | Blocked. Removal loses booking wakes including late statements. | events/event-channels.ts:96-99,174-196 |
| Day | Works without spending. Removal loses episode costs and payment placement. | memory/reads/payments.ts:114-129, read-day.ts:75,454-463 |
| Matter observer | Payment evidence unavailable. Removal loses transaction matching. | memory/observer/matter-observer-readers.ts:155-176 |
| I've paid | Plain tap. Removal loses bank verification and automatic closure. | memory/owner-requests/submitted-request-events.ts:537-550, host/owner-requests/done-seen.ts:176-211 |
| Payment cards | Manual needs and app shortcuts work. Removal loses those too. | memory/asks/needs.ts:301-324, host/life-thread/life-thread-items.ts:62 |
| Settings | Tracker can select absent Money, payWith works independently. Retire only the duplicate selector. | core/settings-schema.ts:315-325, wire/settings/setting-rows.json:408-420, payments/backend.ts:50-60 |
| Integrations | Row absent. Removal loses sync health and terms. Replace hardcoded Money failure attribution for other providers. | host/integrations/integrations.ts:465-468,489-503,1068-1085, host/status/read-overview.ts:1238-1256 |

Phone references in apps/ios: SettingNames.swift:39, SettingsMap.swift:154, NamedPlaceTiles.swift:97, CatalogMetadata.swift:40. Android: SettingNames.kt:55, SettingsMap.kt:146. Fixtures: fixtures/design/read_settings.json:472 and fixtures/wire/life/read_settings.json:1284.

## Leaves room for

Command-only keeps a future Gemini Live or GPT-Live voice plugin possible. Today's contract cannot provide a continuous duplex audio session with speech and events. It uses timed request/reply calls in both directions, kills the child on timeout and backs off after crashes (`plugins/plugin-process.ts:174-199,239-256,410-430,472-486`). Keep these limits specific to ordinary calls. Revocation must still end a session.

**Next** Independent plan review, then owner approval for live replacement, breaking contracts and stored conversion. No removal of working payment features or phone control assumed.
