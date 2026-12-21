# Show provider limits and use a chosen backup through T3 [BUILDING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/provider-usage-1221

People need to know why a signed-in account cannot answer, when to try again, and which account can take over. A five-hour window can stop every ask, including Continue. The owner wants automatic provider fallback through T3. The earlier single-provider rule remains for anyone who has not chosen a backup.

## Milestones

- [x] Evidence · Check embedded T3 and Life's dispatch, usage and account paths.
- [x] Limits · Show the provider, applicable window, local reset when known and concrete next step wherever the agent account blocks work.
- [x] Backup · Offer a confirmed, optional backup selection and use T3's own decision at the start of work, including on an existing conversation.
- [ ] Verify · Exercise the provider contract and affected views with synthetic cases, then independently review and land.

## Decisions and checks

T3 at 180b54c5 owns provider status, usage windows, model applicability, routing and context handoff. Its shared exhaustedUsageWindow and resolveNewThreadModelSelection already make this decision for new default threads. Life passes a selection even for inherited defaults and sends subsequent messages on the same thread. Expose T3's two functions on the embedded T3 interface using the existing packaging patch pattern. Keep a single read-only operation over T3's provider snapshot, no new provider call, credential access, copied quota math, custom retry engine or polling. Test patched code against the pin and include package verification.

On the phone offer one optional backup in agent settings using the existing confirmed model picker. Explain that this account can receive conversation context and use its allowance, allow removal. No implicit consent from sign-in. Limit automatic choice to default-routed T3 agent turns (typed and spoken main session, Continue and workers). Preserve explicit agent, role, area/project overrides, any setup refusal and the memory engine's separate policy. Validate both selections against T3, including Life's hook, read-only and model option restrictions. Only a fresh successful provider snapshot with a currently exhausted applicable window can trigger T3's choice. Fail closed on missing usage permission, stale, unavailable, malformed or conflicting evidence. Preserve the primary when the backup is absent, invalid, signed out, lacks required protections or is also exhausted. Never depend on backup availability for normal primary use. Use the actual selection for dispatch, cost, recorded model and visible feedback without rewriting preferences. Keep thread identity for native T3 handoff. Re-evaluate the primary on the next turn. No automatic replay of a dispatched request, sends, failed turns or steering. T3 auto-resume stays off.

Use existing T3 account/config and failure reads. Show actionable status next to the relevant account in Mac and Windows AI accounts and in phone agent settings. Show the effective provider or a limit at the point of work in Ask Life, including voice, push, history and worker failures. Keep sign-in separate. Give a clear local reset day/time for a verified window (five-hour, weekly, other supported duration) or valid structured resetAt. A failed usage_limit alone may be a throttle. Name the provider without claiming plan exhaustion or a duration there. Ignore running and recovered retry notices. Use stable failure identity for receipts, Continue and reporting, independent of presentation. Avoid inviting immediate Continue during a known block with no alternative. Recheck on refresh, expiry and account changes, never promise success. No raw messages, account identifiers or new external targets. Document permission and routing in SECURITY.md and relevant rules.

Exercise the defaults, override and refusal cases above, multiple accounts including same driver, scoped vs unrelated windows, both accounts limited, reset crossing midnight, disabled access, stale provider, unavailable T3, retry recovered then another failure, first launch and later turn, worker and spoken paths, manual Continue after a partial effect, no duplicated acts, native handoff and return, model attribution, removal and fresh install. Check actual presentation consumers on both hosts and phone. No private accounts or live prompts. Split delivery along evidence, visibility and routing if needed. No routing change ships without the permission and accounting checks.

## Revision 2 after independent review

T3 stores the only backup choice in fallbackModelSelection. Use its server.updateSettings and server.getConfig from the existing desktop-only AI accounts controls on Mac and Windows with explicit confirmation and removal. Show the choice on the phone with the limit and where to change it. This supersedes storing a phone preference. Describe disclosure of thread context and possible use of paid allowance before saving. Keep memory separate.

Use one read-only T3 call with primary model selection, project and eligibility. Inside T3 call resolveNewThreadModelSelection with defaultSelection (explicitSelection for a pinned choice), server settings and provider registry. Return the decision and only safe window facts from exhaustedUsageWindow. A failed or inaccessible usage snapshot must never trigger a switch. Handle freshness inside T3, including probeFailed and retained data, without any Life timers, local quota logic or competing probes. T3 refreshes after a usage_limit. A missing or malformed response leaves the primary unchanged. No backup check can override a primary refusal. Check the actual backup on its own merits through requireT3Selection, never passing it the primary setup identity. For subscription setup, require the backup's own subscription check for its own driver. Enforce scope recipients, hooks and restrictions on the actual destination. Only default turns with unambiguous provenance may switch. If an explicit worker cannot be distinguished from an inherited selection, retain its choice and surface the limit. No implicit backup on an unchosen account.

Exercise a Codex setup default at 95 percent that fails, T3 reporting its five-hour window full after refresh, manual Continue on the same thread switching to an approved Claude account via message.dispatch, then a single native handoff back after reset. Check actual recorded model and costs, no switch on explicit or constrained work, failed probe with retained old data, no tool replay and refusal of a backup failing its own setup check. Separate the existing failure and account display work from fallback where useful.

## Revision 3, evidence in T3 only

A confirmed full window comes from a successful full usage report or an adapter update for that exact window after any failed probe. Inside provider-core beside updateTimes, mark retained windows with the failed probe time in resolveUsageLimitsAfterProbe. A retained window cannot prove a limit until a later report confirms it. Account changes already discard the previous snapshot. Only consider updates with permission and valid timestamps, a currently active future reset and no conflicting failure at or after the report. An unavailable snapshot is not confirmation except for probeFailed with a later, specifically updated window. Never infer a limit from a sibling window's changed timestamp. T3 alone applies this rule before selection and for display. Keep the unfiltered backup's own exhaustion check. No local Life freshness checks.

Test failed probe retaining 100% (no switch), later unrelated update (no switch), a later push of the affected window at 100% (switch), no preceding probe plus a fresh push (switch), expired or absent reset (no switch), no permission (no switch). Exercise both adapter pushes and refresh where provided. The pin's ProviderEventIngestor.ts lines 1012 to 1021 also forks instance.snapshot.refreshUsage when present on terminal usage_limit. Never assume that call succeeds or completes before Continue.

Final resolution of the same-value case, per the independent review. Track adapter confirmation separately from updateTimes in a private WeakMap keyed by the actual window object. Stamp only windows named in the partial push, including existing equal objects, without publishing an unchanged snapshot. Test a repeated identical 100% reading after failure (switch) and the repeated sibling only (no switch). This adopts the reviewer's exact remedy and tests, with no other decisions changed.


## Owner approval for fixed error categories and native phone choices

Under Share error reports only, encode Codex, Claude or other with the failure category. Separate verified plan limits from unclassified limit responses, including on a backup. Report terminal sign-in, update and backup failures. No success reporting, raw error, user content, account or model identifier, reset time, sign-in link or flow information. Test a stale flow, repeated polls, revoked consent and invalid payloads.

On iPhone choose an account, then one of its models, then a supported effort with native controls. Preserve the existing confirmation on a complete choice. Keep memory and agent providers distinct in the labels.
