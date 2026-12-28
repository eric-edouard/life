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
2. Reload while running. Every plugin is a child process, so off is: stop the child, unregister what it added. One function in `loader.ts`, `reconcilePlugins()`, compares each plugin's input fingerprint (approved and enabled in `state.json`, `plugin.json` and code file times, `settings.json`, secrets file time) with what is loaded, closes the changed and removed ones, and loads the changed ones through today's `loadOnePlugin`. Startup is the same call with nothing loaded. Only long-lived processes repeat it: the host's served commands and each search worker, on one unref'd timer of a few seconds, one run at a time, compared before any work. One-shot commands load once, as now. No revision file, no broadcast, no writer protocol: `writeJson` is already atomic, and a missed tick is caught by the next.
3. A tick must not run what he never approved. A folder that appears in `plugins/` while Life runs loads only when `state.json` or an install names it; today's behavior at a start stays as documented. `install --force` writes pending or disabled state **before** it replaces the folder, and a failed copy leaves the plugin disabled.
4. Unregister completely. `closePlugins` misses payments and sources today (`plugins/loader.ts:181-191,517-553`). Give each loaded plugin one list of undo steps, filled at registration (tools, actions, event listener, source, payments, child), and run it on close. A call that arrives for a closed plugin fails as "not loaded", as it does now, and is never retried. Its open action cards stay, and execute only if the plugin is loaded again.
5. Payments source. Delete `payments.backend` and its row on server, iOS and Android. The plugin that is on and provides payments is the source. His phone control is the plugin's own switch in Settings, Plugins (`plugins/plugin-settings.ts`, `_enabled`), which exists already. A second payments provider is refused when it loads, with its reason in the log and `plugin status`; the first by id order keeps working only if it was already loaded, else neither loads. Keep `payWith`. The stored key: first check how settings read an unknown or retired key today (#6308); drop it by the existing route, and add a conversion only if none covers it.

**Regression** From a separate process, against a running host and a search worker: disable stops the child and removes its tools, actions, source, payments and events within two ticks; enable, approve, a setting, a secret and a same-id reinstall each load the new version; an unrelated plugin keeps its child. A denied, pending or newly dropped folder never runs on a tick. A plugin whose start fails is logged once per change, not every tick. Zero, one and two payments providers. An old settings file with `payments.backend` still starts Life. Same tests on Windows through hosted CI.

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
| Settings | payWith works independently. Retire only the duplicate selector: the plugin's own switch remains. | core/settings-schema.ts:315-325, wire/settings/setting-rows.json:408-420, payments/backend.ts:50-60 |
| Integrations | Row absent. Removal loses sync health and terms. Replace hardcoded Money failure attribution for other providers. | host/integrations/integrations.ts:465-468,489-503,1068-1085, host/status/read-overview.ts:1238-1256 |

Phone references in apps/ios: SettingNames.swift:39, SettingsMap.swift:154, NamedPlaceTiles.swift:97, CatalogMetadata.swift:40. Android: SettingNames.kt:55, SettingsMap.kt:146. Fixtures: fixtures/design/read_settings.json:472 and fixtures/wire/life/read_settings.json:1284.

## Leaves room for

Command-only keeps a future Gemini Live or GPT-Live voice plugin possible. Today's contract cannot provide a continuous duplex audio session with speech and events. It uses timed request/reply calls in both directions, kills the child on timeout and backs off after crashes (`plugins/plugin-process.ts:174-199,239-256,410-430,472-486`). Keep these limits specific to ordinary calls. Revocation must still end a session.

**Next** Independent plan review. The owner asked for all gaps to be filled on 28 Dec 2026. No working payment feature or phone control is removed.
