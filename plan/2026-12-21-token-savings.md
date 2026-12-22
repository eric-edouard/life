# Keep Life responsive on a shared subscription [REVIEWING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/audit-agent-token-usage
Base: b83978788a
PRs: [#4436](https://github.com/eric-edouard/life/pull/4436)
Revision: 2, approved for implementation
Work-Outcome: shared-allowance | performance | product | Life | Memory and agents

## Decision in brief

Make direct requests the first claim on available capacity. Keep capturing while expensive processing waits. Spend less on routine work and repeated context so deep work can still go deep. A subscription alone must be usable from the first ask. Recommend optional, separately billed OpenRouter for background memory. Never require it.

One coordinated delivery, with independently useful changes in dependency order. The owner authorized implementation, Flash-only routing, removal of automatic allmodels fallback, one-time conversion of conflicting choices and up to 12 synthetic trial calls on connected providers. Promotion requires a separate decision.

**Two corrections govern every milestone.** OpenRouter always uses the same DeepSeek Flash model. Only subscriptions need cost tiers. T3 owns provider and model behavior, including updates. Add no parallel catalog, quota reader, fallback router or agent loop in Life. Keep only the isolated memory exceptions below.

**Where to start.** Protect the first hour and shrink repeated Matter detail. A cheaper model alone can still spend a shared allowance. Measure the extra retrieval it needs. Keep long, productive investigations intact. A limit report identifies an exhausted window but cannot attribute the cause to a particular job or device.

## Milestones

- [x] Evidence · Prove the T3 boundary and capture a comparable baseline.
- [x] Reserve · Protect interactive capacity from the first background batch.
- [x] Defaults · Resolve cheap, capable models through T3 and preserve explicit choices.
- [x] Observer · Reduce repeated Matter context and unnecessary retries.
- [x] Agents · Reduce cold context and duplicate work without losing continuity.
- [ ] Delivery · Verify settings, accounting, quality and real use on supported hosts.

## 1. Evidence and ownership

Start at the [runtime boundary](../docs/architecture.md#who-runs-an-agent). Check the current pin again before building. The table describes T3 180b54c5.

| Need | What to reuse | What could disprove it |
| --- | --- | --- |
| Accounts, models, capabilities, effort, updates | T3 ModelManifest, ModelCatalog, server.getConfig and Life's [catalog reader](../apps/server/src/agent-service/runtimes/t3/t3-catalog.ts) | Replace one account's catalog during a session. A removed model cannot start new work. |
| Quota and backup | T3 ServerProviderUsageLimits, shared usageLimits, [selection RPC](../scripts/packaging/embedded-t3-patches/0012-resolve-model-selection.patch) and [existing policy](2026-12-21-provider-usage.md) | The RPC currently reports confirmed exhaustion. The provider snapshot can carry percentages. An absent limit leaves remaining capacity unknown. |
| Execution and context | T3 message dispatch, native history, compaction, delegation, usage events, cancellation and handoff | Resume an open thread, deliver a late helper result and stop once. No new Life session manager. |
| Tool-free inference | Keep isolated memory execution. T3 provider-core textGeneration exposes specific operations such as titles, commits and transcription cleanup. | Reconsider when an independent T3 operation passes the isolation and quality checks below, including structured output and images where needed. |

**Before adding plumbing**, demonstrate the missing behavior with the pinned interface and a failing synthetic case. Prefer a supported T3 operation, then an upstream T3 improvement. Only if blocked, consider a minimal pinned T3 change with a contract test, removal condition and packaging checks on both hosts. Document the blocker, quality impact and smallest exception here first. Never edit the user's personal T3 installation.

### The one existing exception for memory

Memory and Attention run even with the agent backend absent. Codex memory has its own instruction-free `CODEX_HOME` and login. Claude uses its configured login directory. Keep these existing pieces until reusable T3 provider code can run independently on the exact login.

* **Quota.** [quota()](../apps/server/src/models/llm.ts) uses [readClaudeQuota](../apps/server/src/models/providers/claude.ts) or [Codex rate limits](../apps/server/src/models/providers/codex.ts). Keep that route through [spareQuota](../apps/server/src/memory/runs/schedule.ts) and [spendGuard](../apps/server/src/host/status/spending.ts). Its engine-keyed `MEMORY_QUOTA_STATE` can outlive a login change. Invalidate on changes and require a current reading for the executing login. Never borrow an agent reading based on provider name, email or apparent default. Retire a reader only when T3 can supply the same evidence with agents off.
* **Selection.** Keep the isolated runners' existing `CLAUDE_MODELS`, `SOL` and `CODEX_EFFORT` mappings as the known baseline. Do not expand them into a catalog. Prefer a shared T3 provider operation for exact-login discovery and resolution, usable without starting the agent service. Retire the corresponding mapping once that operation passes parity tests. Until then use only locally verified choices. If a desired cheaper option cannot be verified, report that gap and keep the last proven eligible choice.
* **Execution.** Recorded content gets no tools, disk instructions, plugins, MCP, search, session history or agent authority. Test hostile text with installed tools and local instruction files. Require account isolation, structured output, cancellation, attribution, latency, context size and retention parity. Never send records through a regular T3 thread or fake a title request. Keep Voice behind REST and preserve local transcription and photo processing.

Stop T3 entirely with a different Codex login for memory. Swap which login is above reserve, then change memory login on the same engine. Only that login's fresh result may govern memory. Repeat with agents disabled, backfill on another engine and an unavailable catalog.

### Baseline

Build the baseline from [existing spends](../apps/server/src/memory/runs/spends.ts), turn records, T3 usage events and Voice spending. Reconcile one parent with native helpers and a delegated child, a cut turn, failed starts, late results and an unpriced route. Distinguish input including cache, cache reads, cache writes where reported, output, actual charges, list-price estimates and account-wide usage. Count each call once. Mark unknown coverage. Never infer subscription percentages from dollars or bytes. No new analytics, raw prompt logging or external reporting.

## 2. Protect the subscription first

**Separate metered and subscription work before looking for a window.** Metered OpenRouter and allmodels stay under credits, monthly budget and applicable spending stops. Missing windows never slow those calls. Preserve permissions, disabled agents, requested-work restrictions and the [nightly reserve](2026-12-12-nightly-provider-reserve.md). The stricter applicable rule wins.

### What reaches the caller

* **Agents.** At the pin, Claude and native Codex drivers can report usage windows through probes and updates. Access can be denied, a probe can fail and a custom route may lack any allowance. [Patch 0012](../scripts/packaging/embedded-t3-patches/0012-resolve-model-selection.patch) and [UsageWindow](../apps/server/src/core/usage-window.ts) expose confirmed exhaustion only. Keep that contract for blocks and backup. A missing decision still permits the original account.
* **Earlier warning.** First test T3's existing provider selection and snapshot interfaces for a trustworthy below-limit signal. If absent, propose an upstream T3 change, or a separately reviewed revision of 0012 if blocked. Return only whether the selected account and model are over the requested reserve, with observation and expiry times. Keep account identity, percentages, window matching and plan versus extra credits in T3. Never persist raw snapshots. If unavailable, use the unknown row below.
* **Freshness belongs to T3.** Require a successful current-login report covering applicable windows or a newer authoritative update for the relevant window. In T3, expire at the earlier of the next expected full usage refresh plus its timeout or the window reset. If neither a refresh cadence nor a documented validity bound exists, return unknown. Invalidate on a conflicting failure, access loss, stale probe, login or route change. A repeated cached token event cannot refresh a reading. A high fresh applicable window suffices to hold. A low result needs coverage of all applicable windows. Test threshold equality, partial data, scoped windows, changed model, failed refresh and reset separately from exhaustion. No backup on a reserve signal.
* **Host reads.** [The poll](../apps/server/src/agent-service/agent-service-cycle.ts) calls [writeRuntimeBlocks](../apps/server/src/agent-service/moves/agent-moves.ts) about every 30 seconds. [refreshAgentChoices](../apps/server/src/agent-service/runtimes/t3/t3-catalog.ts) writes [agent-choices.json](../apps/server/src/agent-service-reads/agent-choices.ts). Reuse this read boundary for host consumers. Check both the file’s `at` and T3 expiry. A per-instance summary cannot represent a model-specific window. Require an exact selection match or use unknown for that scope. A missing file, two missed polls, stale underlying report or [1.5-second RPC timeout](../apps/server/src/agent-service/runtimes/t3/t3-usage.ts) means unknown. Never import agent-service into host or memory, add a polling loop or probe on an ask. Memory keeps the independent check in §1. Share evidence only when T3 proves equivalent allowance and scope.

### One reserve, then the provider limit

Start with the existing 75% threshold, matching today's strict greater-than test. Make it visible and editable in settings. Check the actual selection at dispatch and between bounded units. Reuse readings within their validity. Life decides what can wait from dispatch provenance and due state.

| Subscription state | What starts on that allowance |
| --- | --- |
| At or below 75% | Normal service. Direct asks and current evidence go first. Pace historical work from the first minute. |
| Above 75%, still available | Hold history, imports, evaluations, optional enrichment, speculative helpers and routine sweeps. Preserve asks, replies, necessary continuations and time-sensitive commitments. Keep only the minimum current intake needed to avoid missing obligations. Recheck before another unit. |
| Confirmed exhausted | T3 may select its existing approved backup for eligible agent turns only. Otherwise explain the block, reset if known and next action. Continue local capture and notices. No automatic replay. |
| Unknown, stale, unsupported or access denied | Keep today's unread-quota behavior. No hold or switch on that evidence alone. Apply the same first-run pacing, continue automatic progress and show that the remaining allowance is unknown. |

**Bound bursts even with no readings.** Start one eligible history batch at a time, yield to interactive work and recheck before the next batch. A batch must bound input and calls, including retries. A whole week or an unlimited tool loop cannot count as a batch. Use the existing scheduler, lock and call limits. During setup, try one small resumable batch per existing backfill turn, including with permanently unavailable usage. Confirm that competing imports cannot each start a burst. Preserve the chosen history range. Test oldest pending age, direct latency and completion against normal pacing before tightening further. No manual restart or access grant required. A single call or external use can consume the remaining quota. This is a soft reserve.

**Prove safe suspension.** [Backfill](../apps/server/src/host/night/backfill.ts) checks between weeks and before summaries. A thrown pause inside a week currently risks counting as a failure and eventually skipping it. Use a distinct yielded result at an existing resumable boundary. Test interruption after episodes, before extraction and mid-summary, then restart without charging a retry or redoing completed model work. Prove the checkpoint before enabling finer pacing. If none exists, identify the smallest missing progress record and obtain any required storage approval first. Check the effective engine because today's `spareQuota` skips a workload on a different engine.

Cover typed and spoken asks, Continue and replies, direct messaging requests, foreground helpers, new and resumed workers, retries, timed and event wakes, arrival checks, sweeps, nightly stages, history, imports, Voice model jobs and optional T3 work such as suggestions. Preserve local capture, pairing, wake recognition, safety and delivery independently. Avoid classifying work by keywords. A later autonomous follow-up has its own admission decision.

Hold before claiming work. Reuse durable pending state and deadlines. A pause consumes no retry, marks nothing seen, advances no cursor and creates no failed assignment. Complete or checkpoint work already started safely. Verify backlog survival across restart, midnight, source lookback expiry, reset, account switch and disabled services. Prove catch-up without a burst, lost commitment, duplicate event, card or send. Exercise voice across local midnight and chat beyond its arrival lookback. An unseen item can fall out of the input set. If evidence would age out, preserve the existing intake reference before deferring or keep that intake active until safe. No new persistent queue by default.

## 3. Good defaults without a second catalog

On sign-in, account change and T3 catalog refresh, resolve eligible selections through T3 subject to the isolated memory exception in §1. Never delay first use for a benchmark. Life supplies the workload, allowed recipients and explicit preferences. T3 supplies available choices, supported options and effective selection. Check the actual execution account, including separately authenticated tool-free runners. A model offered to agents alone proves nothing about memory compatibility.

| Work | Proposed automatic choice |
| --- | --- |
| Memory, including episodes, extraction, observer and history | Cheapest verified choice for each task. Keep the evaluation judge fixed. |
| Voice speaker attribution | Cheapest choice that passes attribution cases. Retain the proven model until then. |
| Routine monitoring | Cheap where demonstrated reliable. |
| Ask Life and autonomous project work | Evaluate medium against today's strong default. Preserve current quality until proven. Keep frontier available for difficult work through native T3 options. |
| Any authorized OpenRouter work | One DeepSeek Flash selection across workloads. Effort may vary within supported options. |

**Setup examples to test.** With only ChatGPT or only Claude, a fresh user can ask immediately while history advances in small batches on that subscription. With a subscription and OpenRouter authorized for memory, recommend Flash for memory and leave the chosen agent account alone. With only an OpenRouter memory key, capture and memory work without the agent service. Adding a provider later must never move existing work to a new recipient without permission.

Candidate families to evaluate on Claude are Haiku, Sonnet and Opus. On ChatGPT they are Luna, Sol and Astra. These are examples, never a slug parser or a version list in Life. Check T3's native cost and capability classes and `apps/server/src/usage/usagePricing.ts` first. Compare eligible choices on the same measured mix of input, cache, output, context length and speed. Use the lowest validated cost that meets each task's quality and latency requirements. Keep medium for balanced work and frontier for the strongest demonstrated reasoning. Rates are a ranking aid only. Prefer measured subscription impact when reliable. Allow a tier to be empty. The pinned manifest's chat default alone does not establish price or competence. If missing, propose a small T3-owned selection capability using its existing catalog and update path. Keep task quality evidence in Life's existing evals. Unknown models remain selectable when compatible, with no automatic promotion from name, recency or price alone. If classification is unavailable, retain a verified eligible selection or show what needs choosing. Never silently jump to a costly model.

Preserve manual account, model, effort, scope, role, worker and backfill choices. Make Auto and explicit overrides distinguishable and reversible. Revalidate at the next safe boundary, freeze an active run's choice and show a missing pin instead of silently replacing it. Inventory ambiguous stored defaults before changing anything. Do not rewrite existing settings, sessions or data as a side effect of setup.

**Flash means Flash.** Resolve one approved version through T3 wherever available. The [current memory default](../apps/server/src/models/providers/openrouter-catalog.ts) is `deepseek/deepseek-v4.1-flash-1214`. Check [API routes](../apps/server/src/models/providers/api-engines.ts), Pi, scoped selections, backups, helpers and retries. No automatic move to Pro, a different Flash build or another recipient. Host and speed changes must preserve exact model and retention protections. Retire the model picker across clients in the same change. Keep speed only where compatible. A memory key never authorizes agents. Offer OpenRouter agent work only through an authorized, compatible T3 instance. If absent, explain that setup covers memory only.

**Approved conversion.** The owner approved retiring the automatic allmodels fallback and converting conflicting OpenRouter choices once. Existing evidence showed some recoveries through that fallback. A refusal may now leave work pending. Preserve the evidence and report the failure. Keep allmodels available through a separate explicit selection.

## 4. Reduce repeated memory input

Start with [arrival screening](../apps/server/src/memory/matters/matter-arrival.ts), [candidate ranking](../apps/server/src/memory/matters/matter-subject.ts) and [observer rounds](../apps/server/src/memory/matters/matter-observer.ts). Measure full Matter views, source trails, steps, reads and new items separately. Repeated bytes are an opportunity, never proof of savings.

1. Reuse the compact index and bounded lookups. Keep fresh evidence, exact matches, binding instructions, deadlines, feedback, open commitments and decisive context visible up front. Offer other records by stable reference. Preserve search and access to older, closed and linked Matters. Verify the model can still reach omitted detail within the existing rounds.
2. Keep stable shared material first where provider caching actually benefits. Measure first requests and total reads including added lookups. Avoid a new semantic cache.
3. Distinguish duplicate scheduling from changed evidence, policy, stale writes, busy locks, rejected siblings and legitimate retries. Reuse the existing seen and revision checks. Never suppress solely on identical references. Exercise partial success, deletion, new evidence during a run, restart and appointment handoff.
4. Check sweeps, identity, histories and summaries next by measured cost. Change only paths with material waste. Preserve all source evidence and the existing validation and trust boundaries.

## 5. Reduce agent overhead while keeping intelligence

Separate short asks, follow-ups, long research and unattended work. Measure the first provider call after an idle gap, tool-result sizes, repeated prefix, cache reads and creation, native helpers and compaction. Check the full session before blaming a short answer. Never reset history on a guessed cache lifetime.

Use T3's native continuity, compaction and delegation. Keep current constraints, pending decisions, prior commitments and the user's latest correction immediately available. Reduce repeated Life-supplied payloads and unnecessarily broad tool responses with existing targeted reads and pagination. Keep full evidence retrievable. For deep research, measure overlapping helper reads and outcome quality. Do not cap useful investigation or add a classifier call per ask.

Replay the previously fixed repeated assignment paths against current code before proposing another fix. Exercise the same evidence twice, then a genuinely new reply, changed deadline, retry, owner answer and overdue fallback. A legitimate wake must still run. Preserve read-only work, recipient restrictions, interruption, send authority and once-only effects under handoff and recovery.

## 6. Proof and delivery

Extend existing AI accounts, spending and Ask Life surfaces on Mac, Windows and phone. Show effective model, user override, measured allowance and reset where known, what is waiting, when it can resume and what can be changed. Separate billed usage, estimates and missing readings. No new dashboard or personal identifiers. Update operating docs, settings help, rules and relevant privacy descriptions with behavior.

| Measure | Proposed acceptance test |
| --- | --- |
| Availability | Synthetic first hour with simultaneous history, voice, arrivals and agents. Direct requests bypass queued background work. At each threshold, reset and restart, verify actual launches and eventual completion. Include competing external use, unreadable quota and a small-plan host without OpenRouter. |
| Efficiency | Compare identical completed workloads with a fixed model first, then vary model alone. Target half the observer's uncached input per processed batch and half the cache creation for matched cold short asks. Include retries, added reads, output, child work and deferred catch-up. |
| Quality | Use existing Matter, episode, extraction, voice and agent cases. Require no lost critical obligation, new wrong identity, unauthorized act or send. Compare recall, false positives, grounded answers, follow-up continuity, completion and first useful response p50/p95. Set tolerances against baseline variability before trials. Keep the existing default on regressions outside those bounds or inconclusive evidence. |
| Overall | Stretch goal of 80% lower background subscription use on comparable completed work. Report provider changes only with reliable isolated windows. Otherwise report token counts, elapsed time, backlog age and costs separately. Deferred or missing work earns no savings. |

Land evidence and reserve first, then verified defaults. Observer and agent improvements can proceed independently after baseline. Include controls and user feedback with each behavior. Use one plan, focused reviewed changes and the normal release path. Test each through its actual consumer. Verify real asks, a fresh setup, a due follow-up, a deep task and a reset on the installed build, then compare matched 72-hour windows privately. Report untested platforms and distinguish main, installed builds and pilot verification.

If quality or availability drops, revert the affected change, restore the last proven authorized selection, preserve pending work and verify catch-up. Never replay a possibly completed action. No historical regeneration. Obtain separate approval for new model trials and promotion, prompt versions, data changes, heavy evaluation or new destinations. Keep private examples and measurements outside the repo.

## Review and next step

One independent review requested a reshape of revision 1 (`3f80dcd3`). Revision 2 names the isolated memory exception and its removal tests, specifies the T3 contract and host read boundary, replaces the proposed 50/70/85 bands with one reserve, and drops the ten-minute unknown-quota throttle. It separates metered work and records the existing fallback decision. The focused independent recheck passed revision 2.

At pin 180b54c5 the selection RPC exposes exhaustion only. For the proposed narrow signal, use the driver's successful usage lifetime. Claude supplies a five-minute lifetime. Native Codex has no guaranteed periodic refresh when healthy, so its early signal stays unknown. Remove any patch when upstream selection supplies a trustworthy scoped signal. T3 remains authoritative for backup and exhaustion.

## Implementation evidence

- The original Pi request hook passed an alternate model through unchanged. [Patch 0014](../scripts/packaging/embedded-t3-patches/0014-pi-openrouter-flash.patch) pins the final OpenRouter payload, strips routing aliases and enforces the same zero-retention policy on embedded Pi. The synthetic alternate-model request fails on the original hook and passes on the patched hook. Retire this patch when T3 exposes equivalent provider restrictions. The personal T3 installation stays untouched.
- The pinned T3 catalog does not export a comparative rate or validated task tier. Setup and Settings annotate known Claude and Codex models with the same list-price bands from the existing accounting table. At the pin, `ServerProviderModel` in `packages/contracts/src/server.ts` and `ModelCapabilities` in `packages/contracts/src/model.ts` expose the model and its options. The rate table in `apps/server/src/usage/usagePricing.ts` is internal to T3. It preserves T3 names, model IDs, supported effort options and unpriced choices. This does not select a model. Account availability and updates remain with T3.
- Eight synthetic attempts across two small commitment cases. Luna low missed two open tasks in one case. Sol low and medium each passed both. Haiku returned CLI errors on the initial attempt and retry. No automatic promotion, prompt version change or historical reprocessing. Automatic kept existing task choices.
- 22 Dec 2026: the owner's default (always the cheapest) shipped after a larger made-up check: 6 extraction conversations and 2 full days. Haiku recalled every expected fact and unit across 4 and 3 runs, like Opus, and passed 8 of 8 matter cases. Its one slip was a meal's start 5 to 10 minutes late, shared by Sol at low and high. At list price it cost about 16 times less than Opus and 9 times less than Sonnet for the same work, although it writes 3 to 4 times more output. Luna low lost a tax deadline in 2 of 3 runs, so ChatGPT stays on Sol at low effort. On 7 made-up voice naming parts Haiku gave no wrong name in 3 runs and left three voices unnamed that Sonnet named. The voice server's own summaries still use Sonnet or Sol at medium effort.
- Subscription backfill releases the lock after each model call. Known headroom permits further guarded calls within the 20-minute turn. An unknown reading limits work to one call per eligible half-hourly tick. A hold stops before the next unit. With 60 synthetic 10-second units, the former single-call rule left 59 waiting at the first tick and needed 60 ticks (29.5 hours to start the last unit). With fresh headroom the same work finishes in one turn, at 10 simulated minutes. This excludes real provider, collection and quota probe latency. Manual imports serialize calls and preserve batches, with no autonomous relaunch. Credential file and login directory changes invalidate displayed readings. A Keychain-only account change inside the same directory remains unverified. Admission uses a live quota read.
- Synthetic Matter inputs fell from 31,637 to 21,874 bytes on the first request and from 126,548 to 111,426 bytes across four batches with an additional lookup. Worker rereads fell from 5,126 to 761 characters and interrupted restart input from 6,678 to 4,049 characters. Keep distinct working-document details. Native investigation, compaction, retries and action authority stay available.
- Delivery proof still needs the installed build, real matched usage windows and native Windows verification. Input sizes alone cannot establish quota saved, cache creation, recall parity or the proposed percentage targets.


### PR review fixes

The first Strict review found that an incompatible T3 backup could hide all usage readings and the initial pacing could stretch a healthy subscription's history across weeks. Before launch the existing T3 settings writer converts the stored backup with a recovery copy. Individual rejected selections cannot erase usage windows. Backfill checks between saved calls, releases the memory lock, and stops if a reading disappears, a summary fails, the reserve is reached or time runs out. The glossary rows are separate again.

### Setup verification

The first delivery hid the optional OpenRouter choice on both hosts and omitted list prices from the T3 backup picker. Show DeepSeek Flash with its separate billing and zero-retention terms alongside both subscriptions. A recommendation leaves the selected account unchanged. Keep unpriced catalog entries available without guessing their cost, latency or quality. The Windows setup rendering test, Mac setup data fixture and synthetic T3 provider rows cover these cases. Native Windows and installed-app checks remain open.
