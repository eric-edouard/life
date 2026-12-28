# Make plugin changes take effect while Life runs [REVIEWED]

Created: 2026-12-28
Updated: 2026-12-28
Branch: plan/plugin-gaps
PRs: Money first, then Life

Keep bank reads working. After a change, every running host and search worker must use only the currently approved plugin and inputs. No manual restart after rollout. Evidence at `8a98ef3ad8`, paths relative to `apps/server/src` unless noted. Checks below are planned.

## Milestones

- [ ] Money · Prove the subprocess on the current host before removing entry.
- [ ] Life · Switch to one runtime, reconcile changes and retire unused contracts.

### 1. Money (`~/Work/personal/money/life-plugin`)

Replace `life-plugin/plugin.json:2` and `life-plugin/index.mjs:6-40` with a stdio JSON-RPC command declaring `payments`, same id, name and integration terms. Return those from initialize, then serve `payments.between` and `payments.readSync` with the same local tx and status reads (`src/cli.ts:407-430`). Prefer reusing the read functions directly to avoid orphan CLI children. Verify executable lookup, data location and minimal environment under the packaged supervisor (`plugins/plugin-process.ts:70-118,199-206`).

Life already enforces each timeout, but sends no deadline in params. A timeout kills the shared process and rejects **all** concurrent calls (`plugins/plugin-process.ts:397-430,625-645`). Preserve the 10s default and allow the full 20s booking read (`events/event-channels.ts:95,194`). Test concurrent failure, cleanup and recovery after backoff, empty and populated ranges, exact amounts, dates and sync errors against the old adapter on a copy.

With owner approval, back up the installed folder and state, replace via the approved installer, restart once through normal supervision and verify real reads, day placement and health on today's Life. Force install removes the prior folder first (`plugins/plugin-state.ts:367-383`). On any mismatch restore the prior folder and approval state on that host, restart and recheck. Keep Life PR blocked until proven. Never roll Money back to entry on command-only Life.

Also compare the `payment.booked` events of both adapters by transaction id: a changed id would wake twice (`events/event-channels.ts:137-150`).

### 2. Life repository

1. Require command, reject entry even alongside command, delete import/configure and mode branches. Entry imports directly, bypassing subprocess host RPC and secret injection (`plugins/contract.ts:132-155`, `plugins/loader.ts:558-601`, `plugins/plugin-process.ts:98-118,239-256`). Use “this computer” in `host/commands/plugin-command.ts:103`. Retire only plugin `todoList` (accepted but no binding, `plugins/contract.ts:14-21`, `plugins/loader.ts:493-548`) and annotation kind `day` (`wire/plugin-annotation.ts:5-12`). Readers cover chat, message, draft, person and matter (`host/messaging/chat-page.ts:563,722`, `chat-page-drafts.ts:38`, `host/http/tools/memory-read-tools.ts:405`, `matter-tools.ts:217`). Preserve stored keys, day reads and day.closed (`plugins/plugin-annotations.ts:92-99`, `plugins/contract.ts:25-44`).
2. One install, one id. `install` writes a random install id for the plugin in `state.json`, next to its disabled and pending entries. With `--force` it first writes disabled plus the new id, drops that plugin's open action cards as `remove` does, then replaces the folder; a failed copy leaves it disabled. The install id is captured before the approval card is submitted (`host/commands/plugin-command.ts:111-120`), and recording or settling that approval applies only while the plugin still has that id. Proposals and pending actions carry the id too, through both submission paths (`owner-request-tools.ts:145-156`, `host/cli.ts:765-778`), and execute only on it. State changes from several processes go one at a time, through a lock helper the server already has. No file digest: `state.json` is as writable as the code, so a digest protects nothing more. A folder dropped by hand has no id and loads only at a start, as documented today.
3. Off means off at the next call. `PluginProcess` is the one path to every plugin once entry is gone. Before each request and each spawn or respawn it reads `state.json` and refuses unless the plugin is enabled, not pending, and has the install id it was loaded with. The same one function runs before a queued write, before a late reply is accepted, before a call from the child to Life is served, and before a source answers from its cache. A refusal closes the child. An effect already done outside Life cannot be undone. Unreadable state refuses.
4. Reload without a restart. `reconcilePlugins()` in `loader.ts` compares enabled, install id, and the plugin's own settings and secrets with what is loaded, then closes and loads only what differs. Startup is the same call with nothing loaded. It repeats on one unref'd timer of a few seconds, one run at a time, attached where the CLI and the search workers load plugins today, so every long-lived process has it. `life plugin …` itself loads no plugin. Close runs one undo list per plugin, filled at registration (tools, actions, proposals, listener, source, payments, child); today payments and sources are missed (`plugins/loader.ts:181-191`).
5. Payments source. Delete `payments.backend` and its row on server, iOS and Android. `payments()` returns the provider only when exactly one is registered; with two, none, in every process whatever the load order, and Integrations says why. Clear the one-minute sync cache when the provider changes (`host/integrations/integrations.ts:489-503`). His control is the plugin's own switch, which reaches both phones (`host/setup/settings-view.ts:711-720`). Keep `payWith`. The stored key: one idempotent drop in `convertSettings` (`core/settings.ts:244`), which backs the file up first. The schema accepts any plugin id (only the phone switch writes one fixed id), so on an install where an enabled payments plugin differs from the stored id, or none is stored, that plugin becomes the source. Live host, read 28 Dec 2026: one plugin installed, enabled, and equal to the stored id, so nothing changes there. Elsewhere it is accepted, not converted: the owner of that install approved the plugin, its reads stay on the computer, and its switch turns it off. The release note says so. Repeat the live inventory just before landing; a mismatch stops the landing.

**Regression** From a separate process, against a running host and a search worker: after disable, the very next event, action, tool and payment read is refused, before any tick; a crash after disable or reinstall never respawns the old child; within two ticks its registrations are gone. Enable, approve, a setting, a secret and a same-id reinstall each load the new version; an unrelated plugin keeps its child. Reinstall while approval is pending, and while another process is loading. An old action card never runs on a new install, nor an approval on another install: tests pause each submission and reinstall meanwhile, on both paths. A failed start is logged once per change. Zero, one and two payments providers, both start orders, and recovery after disabling either. An old settings file with `payments.backend` still starts Life. Same tests on Windows through hosted CI.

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

**Next** Build the Life half on a branch. Landing it waits for the live Money swap and the owner's yes to the settings conversion. Money conversion proven equal to the old adapter on a copy, 28 Dec 2026. The owner asked for all gaps to be filled on 28 Dec 2026. No working payment feature or phone control is removed.
