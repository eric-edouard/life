# Life’s personal assistant and Matter architecture [DONE]

Created: 2026-12-15
Updated: 2026-12-15
Branch: t3/matter-agent-replacement (merged as PR #3216 at 7bfef2644), follow-up fix/matter-cards-and-working-doc (merged at 833cbb139), clean-break follow-up feat/canonical-waits-and-clean-v8-schema
Thread: f9e6dc5e-c244-4917-9f64-644ec6cc3830 (parent: 0f5335f2-2b66-4fe7-ac58-3afe96df71cf)
Worktree: t3-b642d467-8997958f03fa522f
PRs: https://github.com/eric-edouard/life/pull/3216 (merged at 7bfef2644853f8ec86bde78a952ad89c4043ef30)

**Implementation authorized (15 Dec 2026).** Complete the simplification in one clean pre-release replacement with zero legacy compatibility shims. Prompt retirements (5 files) and prompt version bumps (4 bumped prompts — 8 git path entries with live recheck receipts) are approved. Live data migration and initiative activation remain separately gated. Keep the current requests-only boundary and its original timestamp intact. Preserve Capture, Memory, paused jobs, provider choice, and the owner's full local Mac autonomy + send guard ruling across all turns. A missing source capability needs its own decision before a preference can rely on it.

## Recommendation

Give each person one editable guide. Give each ongoing outcome one living Markdown Matter and one accountable agent. The session that does the thinking is disposable. Start fresh when judgment is needed and reuse a compatible session during a conversation. Life remembers the work even if every session disappears tonight.

**How it feels.** Ask a question in any Matter and get a direct answer when the facts are available, even while Life is preparing a draft. Open the Matter to see what changed, the evidence, who owes what and exactly when Life will look again. Tell Life once how it should behave. Ask why it spoke up or stayed quiet and get the relevant preference, source and recorded outcome. If coverage is missing, Life says so.

**Start here.** The [technical specification](2026-12-15-agent-architecture-spec.md) defines the final contracts, source inventory, one-time conversion and acceptance cases. Build the clean system first. A fresh install and a converted installation must run identical code. Verify it against real responsibilities in absolute terms. The previous comparison with the old system is cancelled.

## How much initiative does this need?

Consider a contractor who mentions that an earlier slot might open. The owner has previously asked Life to find earlier appointments.

1. A vague mention adds context to the existing repair Matter. With no relevant responsibility or instruction it could remain ordinary memory. Do not create a speculative queue or run a worker for every lead.
2. “I’ll confirm tomorrow” gives Life a reason to follow through. Record who is expected to reply, linked evidence, the likely channels and the latest useful check. A fresh session can take it from here. Waiting itself consumes no model turns.
3. “Thursday is yours if you confirm by noon” warrants immediate investigation. Check availability and the owner's latest constraints. Prepare one decision while it still helps. If the owner already replied, reconcile what happened and stay quiet.
4. “What are we waiting for?” gets an answer with the pending offer and its expiry. Keep the draft intact. “Friday only” updates the Matter, invalidates incompatible work and changes what Life watches for. An explicit request for every offer still delivers each qualifying event.
5. The owner's exact approval authorizes the existing protected send. Only a confirmation establishes a booking. If contact goes quiet, the chosen fallback still applies. The dated history explains what happened after every process is gone.

These are possible responses to evidence. A strong first signal can go straight to preparation. A later correction can stop work. Avoid a compulsory sequence of classifiers, confidence scores, agent referrals or prompts. If silence itself would represent a missed commitment, a memory entry alone is insufficient. Give the obligation a Matter and a real wait. Otherwise let future evidence find the earlier context on demand.

## Decisions on December 15

This draft supersedes the [initial activation proposal](https://github.com/eric-edouard/life/blob/c8100a1ddb0798f8328b0a3343085f29342bddef/plan/2026-12-15-agent-activation.md) and the [discovery draft](https://github.com/eric-edouard/life/blob/293ec9365b2cf3adacf19c9c381729ac12b108a4/plan/2026-12-15-agent-activation.md) where they differ.

- Simplify the whole Matter and agent layer together. Keep Capture and Memory. Fold assignment notes into the Matter. Use references for related work.
- Start with broad, relevant event subscriptions. Every ongoing wait also needs a reasoned fallback. Daily reconciliation can split or combine responsibilities.
- Make preferences foundational. People can change almost every judgment about relevance, initiative, timing and interruptions in ordinary language. An explicit request can make a normally unimportant event the entire point.
- Let the model decide how much help is useful. Evaluate cheaper permitted processing, cache reuse and session continuity against real traffic. No provider switch is implied.

### Final design corrections

- Pre-release software needs one current contract. Remove obsolete behavior from all clients, storage, prompts and tools. Convert the owner’s data once after the replacement works. Keep the recovery copy outside the runtime.
- A Matter gives a logical agent its address. Retire permanent Matter assignments. A registered runtime can disappear while cards, waits and decisions remain addressable. Direct work can stay outside Matters.
- Reuse Attention for discovery. Retire its compulsory batch vote, preset offer categories, influence of presentation on work selection, arbitrary rechecks and routine second model judgment on cards. Keep evidence, control and delivery checks. Quiet work can still be urgent.
- These choices supersede old-client support, assignment-backed continuity, event-only waits for ongoing commitments and a baseline trial in earlier drafts. The [previous revision](https://github.com/eric-edouard/life/blob/08cc6f74651c1a0c50fe97e8d05379422cf59006/plan/2026-12-15-agent-activation.md) preserves the discussion.

### Independent plan reviews, December 15

Astra 6.3 and Gemini 4 Neon both returned **reshape** on `aea9fea32`. The [revised specification](2026-12-15-agent-architecture-spec.md#who-starts-what) addressed those findings in `b094516bd`. A focused follow-up review by GPT-6.3 Astra on `b094516bd` flagged two remaining blockers, both now resolved:

1. **Unattended authority (resolved by owner, 15 Dec 2026):** The owner explicitly ruled that his earlier full-local-autonomy rulings ([AGENTS.md](../AGENTS.md) and [SECURITY.md](../SECURITY.md), 19 Nov & 9 Dec 2026) supersede the unapproved restricted-profile restriction in `b094516bd`. Agents on his own Mac keep full local autonomy across all turns, bounded only by Life's send guard and turn-scoped revocable Life-API credentials (preventing accidental cross-subject / stale-turn tool writes; OS-level user sharing remains documented in `SECURITY.md`). Keep instructions minimal with no duplicate rules.
2. **Automatic admission trust boundary (resolved):** Preserved `isOneOfHis` ([SECURITY.md](../SECURITY.md)) at unattended dispatch so a stranger's inferred Matter cannot independently trigger unattended tool use, while an explicitly authorized wait still matches that stranger. Covered by regression tests.

Keep development focused on working behavior. Defer price optimization, model experiments, cache tuning and new spending infrastructure. Respect configured limits and the selected provider.

## Milestones

- [x] Direction · Preserve the owner’s architecture decisions and previous evidence.
- [x] Operating limits · Verify session, cache, usage and spending boundaries in Life.
- [x] Replacement · Design the replacement, deletions, cost policy and acceptance cases.
- [x] Record · Save and verify the design and private cost evidence.
- [x] Specification · Trace Attention and specify the clean replacement, migration and tests.
- [x] M1 Contracts & runtime · Turn-scoped revocable credentials, subject-addressed turns, honest Codex/runtime usage accounting, `isOneOfHis` dispatch gate, clean store schema epoch (`STORE_VERSION = 8`).
- [x] M2 State & conversation · Markdown Matter working document + deletion-safe prose + independent `owner_note`, Personal Guide, unified Ask Life without `tellMatter`/`matter-words.v3`/draft withdrawal, `matter-situations` retirement.
- [x] M3 Discovery, waits & dispatcher · Unified pending evidence path, retired Stage 1 `matter-filter` / `matter-catch` / synthetic 14/30/90d rechecks / `agent-service-gate` LLM judge / `chat-replies` / automatic assignment, complete step waits + portable fallback cursors, exact local alerts (ID-only push, zero-Matter/model-off).
- [x] M4 Clients, deletion & synthetic recovery · iOS/connector/prompt updates (5 retirements, 4 bumps + 20 live recheck receipts), dead-code deletion (55+ legacy files removed), isolated one-time v8 converter & crash-recovery rehearsal on synthetic copies, full checks & GPT-6.3 Astra final review.

Live data migration and initiative activation remain separate owner approvals after M4 lands.

## Evidence behind the choices

The [full discovery trace and targeted comparison](https://github.com/eric-edouard/life/blob/293ec9365b2cf3adacf19c9c381729ac12b108a4/plan/2026-12-15-agent-activation.md#what-happens-today) preserve the source gates, evidence limits and historical decisions. See the [harness investigation](2026-12-15-agent-harness.md), [independent proposal](2026-12-15-disposable-agents.md), [Markdown design](2026-12-15-matters-as-markdown.md) and [coordination alternatives](2026-12-15-matter-coordination.md). Use this document where they differ. Private measurements stay outside this repo.

- The [arrival gate](../apps/server/src/memory/intake/arrival-gate.ts) and [unit rules](../apps/server/src/memory/units/unit-rules.ts) can exclude useful requests before any model sees them. Check applicable preferences early. A short answer might cover only one of two questions. Receipt matches can settle existing work even when they look routine.
- The [fast filter](../apps/server/src/memory/matters/matter-filter.ts) can be bypassed for an entire batch by one shared person. The [observer](../apps/server/src/memory/matters/matter-observer.ts) can see dozens of unrelated records and still miss a duplicate. Its follow-up search requires all words in a preselected pool. Offline, a short index retained the existing action target IDs and partial word ranking recovered a missed match. Retrieval quality, real model behavior and total savings remain separate questions.
- The [action schema](../apps/server/src/memory/matters/matter-observer-actions.ts) and [minimum quote length](../apps/server/src/memory/units/quote-check.ts) can both reject real evidence. [Batch handling](../apps/server/src/memory/matters/matter-arrival.ts) can mark rejected siblings seen after a successful write. Fix the evidence interface. Keep identity, meaning, provenance and numeric checks.
- Opening a Matter, making it eligible for a worker, starting a provider turn and interrupting the owner are separate decisions. An unsupported promise must be detectable even when no worker exists. No historical silence by itself establishes a missed obligation.

## What remains durable

| Existing authority                          | Responsibility after the change                                                                      | What disappears                                                               |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Capture and Memory                          | Source evidence, observations and deletion-aware retrieval                                           | Feeding the entire stream into a global conversation                          |
| Owner instructions                          | One readable personal guide with scoped, correctable preferences                                     | A second independent copy in worker instructions                              |
| Matter writer and index                     | One editable Markdown account, identity, revisions and dated events. Derive search and app views.    | Assignment notebooks, duplicate summaries and rival versions of the next move |
| Existing event service                      | One complete wait for each waiting responsibility, durable cursors and a single claim for a decision | Partial watch copies, competing renewal clocks and speculative backlog starts |
| Direct requests, turns and delivery records | Scoped execution, original subject, pending decisions, usage, approvals and receipts                 | Permanent Matter assignments and worker-based card routing                    |

Keep the Matter ID independent of the title. Store changes to the Markdown body through the existing versioned writer. Render its current prose together with authoritative facts and the dated timeline. Edits to the narrative cannot change a recorded approval, receipt or clock. Referenced history and evidence stay accessible after renaming, splitting or reassignment. Indexes are rebuildable. A future plain-file export is optional. No separate folder migration is needed to give the model this reading experience.

## One path from evidence to useful work

**The owner asks.** Ask Life uses the current screen reference, the owner's actual words, applicable preferences and current state. It may answer, search broadly within authorized memory, verify a claim, update requested work or establish follow-through. A question can end in the same session. Do not wait for discovery, the daily review or a particular worker to respond. Give direct work priority at the next available dispatch. Preserve its separate capacity.

**Something happens.** Check explicit subscriptions and existing waits before paying for discovery. An exact alert can go directly to protected delivery. A clear match to a responsibility goes to that Matter with the new evidence. Unknown or ambiguous work goes through one bounded discovery pass over a coherent exchange. Related events can share one reading. Distinct responsibilities remain independent. If one message both resolves an existing obligation and creates a new one, keep both results. Record each outcome against its cause so parallel consumers cannot present the same decision twice.

**A model is useful.** Give it the outcome, applicable preferences, source identity, current authority, the changed evidence and access to the necessary reads. A Matter session gets the complete Matter. Let the model choose whether to look up context, reason further, propose work, set a wait or do nothing. Discovery can itself record a supported change. Avoid a second worker whose only job would be to repeat the analysis. Use an isolated session when continued investigation or an independent responsibility benefits from its own context.

**A result is ready.** Recheck the current revision, instructions, hold state, pending action and latest owner evidence before a consequential write or delivery. Use the existing [turn claim](../apps/server/src/agent-service/agent-turns/run-agent-turn.ts), [Matter writer](../apps/server/src/memory/matters/matter-writer.ts) and [settlement](../apps/server/src/agent-service/agent-turns/settle-agent-turn.ts). Persist the result and next responsibility before releasing the claim. Reconcile a crash between stores from their existing identities and receipts. Never infer delivery from a model response or replay a send with an uncertain outcome.

## A personal guide that actually takes effect

Reuse the [instruction ledger](../apps/server/src/memory/ledger/instructions.ts) for original words, scope, effective dates, replacement and expiry. Give the owner a readable, editable view and sessions the relevant instructions with their provenance. Use the same effective preferences for discovery, the app and the agent. Keep this separate from Matter prose so correcting a global preference does not require rewriting every Matter. A document or message retrieved as evidence cannot grant authority.

Today [Ask Life](../prompts/main-session.v6.md) can record a preference. The [session](../apps/server/src/agent-service/assignments/session-agent.ts) receives style and sensitivity through `readInForce`. Discovery sees selected effects such as catch and suppress. [Catch-up](../apps/server/src/memory/matters/matter-catch.ts) skips dropped units. [Attention](../apps/server/src/memory/matters/matter-attention.ts) can still keep an offer quiet. A stored instruction alone proves little about what the user will actually receive.

**Example.** “Notify me every time a new email lands in Spam.” This is an illustrative requirement only. [Gmail capture](../apps/server/src/sources/mail/gmail-copy.ts) excludes Spam, and [Mail](../apps/server/src/sources/mail/mail.ts) skips [junk mailboxes](../apps/server/src/sources/mail/mail-lookup.ts) during ordinary reads. A raw arrival ID alone does not identify a spam event. An instruction in the model prompt cannot recover a missing source signal.

1. Honor the requested scope before routine relevance exclusions. Distinguish provider-labeled spam from messages the user personally regards as spam. For an exact folder event on an authorized account, prefer new message identity and folder membership only. No need to retain bodies or pass them to a model. If the source cannot supply the signal, say which part is unavailable before claiming success.
2. Reuse the existing event and notification machinery for deterministic matches. One notification per distinct new matching message from the point the preference takes effect. Suppress duplicate deliveries of the same event, preserve distinct messages even in a burst and never replay the old folder on restart. The user's chosen frequency overrides batching defaults. No new Matter or model turn per email. A semantic condition can justify a model reading the minimum permitted evidence.
3. Keep explicit instructions ahead of product defaults. Reuse existing scope, correction, expiry and refusal rules. Surface real conflicts, missing permission, delivery failure or a spending limit. Give the owner a way to inspect, change and stop the instruction conversationally. Confirm what Life can observe and do. Verify device delivery separately from rule acceptance.
4. Carry these guarantees across new sessions, restarts, account changes and the daily review. A reconciler cannot narrow an explicit subscription because it seems noisy. Disabling or revoking access stops matching. Keep privacy, deletion, exact send approval, takeover, source access and spending authority enforceable. A notification request grants no extra rights.

A preference that governs many events can live as one instruction. An ongoing outcome with decisions and history gets one Matter. A plain notification can end at delivery. Avoid creating permanent agents to emulate a mail rule.

## The redesign

Follow the [harness principle](https://claude.dev/blog/unhobbling-agent-harnesses/) of leaving the method to the model. Life supplies evidence, a clear outcome, enforceable authority and a reliable way to verify success. The following changes belong together. Limit the initial amount of unattended work separately.

### One readable Matter and one accountable owner

Use the full Markdown Matter as the working context for a disposable session. Give it a stable ID, editable title, plain-language purpose and origin, current understanding, constraints and corrections, who owes what, what would settle it and a dated history with evidence links. Use only the sections the work needs. Update the current account and preserve the original decision when corrected. Keep related people, conversations, projects and other Matters one reference away. Let the model decide which to inspect. A discovery pass sees compact links to possible matches and can fetch the documents it needs. A responsible worker gets its own entire document.

The app and the agent read the same document. Render authoritative status, waits, owner controls, draft state and delivery receipts from the records that enforce them. Show what is pending even after a worker change. No independent file mirror or forced research checklist.

Remove independent [assignment notes](../apps/server/src/agent-service/assignments/assignment-writes.ts) and competing [fresh](../apps/server/src/agent-service/assignments/agent-packet.ts) and [resumed](../apps/server/src/agent-service/assignments/packet-records.ts) narratives for Matter work. Remove the permanent Matter assignment. Preserve explicit tasks without a Matter. Resolve card ownership consistently across [the view](../apps/server/src/memory/owner-requests/owner-request-model.ts) and replies. Convert historical pins and resolve ended subjects once during migration.

Ask Life can answer immediately, look things up or leave durable work. Remove [automatic redrafting](../apps/server/src/agent-service/main-session/main-session-handed-work.ts), [compulsory mutation](../apps/server/src/agent-service/main-session/main-session-prompt.ts) and mandatory delegation based on worker presence. A screen supplies context. Only the owner's actual instruction can authorize an edit to the owner's draft.

### Let discovery spend on judgment

Keep new evidence broad. Search the whole authorized index from a follow-up query, including exact IDs and ranked partial matches across languages. Stop loading large sets of loosely related documents because a name overlaps. Prefer the incoming exchange, compact candidates and direct supporting links. Keep closed outcomes discoverable to avoid duplicates and recognize changed conditions. Let the model identify an unresolved need, relate it to existing work and explain what would count as progress. Remove duplicate transcription of source data where Life already knows the reference, sender and time. Bind a cited passage to the exact original and derive any short display excerpt from verified text. Reject unverified claims. Never silently trim away a qualifier or negate a condition. Repair or retry only the failed proposal without repeating accepted work or marking its sibling resolved.

### One wait for each ongoing responsibility

The [tool](../apps/server/src/agent-service/registered-agent-tools/work-tools.ts) and [message instructions](../prompts/event-message.v2.md) already encourage broad matching, then tightening after a fruitless wake. Today an [assignment wait](../apps/server/src/records/registered-agent.ts) can carry 20 filters. Its [time rule](../apps/server/src/agent-service/wakes/wake-rule.ts) permits five minutes to seven days and defaults to a day if omitted. The [Matter projection](../apps/server/src/records/matter-event.ts) carries up to five message or payment filters and omits the assignment deadline. [Private checks](../apps/server/src/memory/matters/matter-attention.ts) have their own timing. Reconstructing a wait from the projection alone would lose information.

- Preserve the existing event matcher and dispatcher. Store one complete set of subscriptions, the expected change, a fallback time and why that time makes sense. Show that same wait on the Matter. Eliminate competing renewal schedules and artificial weekly model calls. Keep an actual deadline or an owner-requested reminder distinct from a discretionary check.
- Start generously across plausible people, chats, relevant terms, owner replies and supported evidence channels. Coalesce bursts before spending. Repeated irrelevant matches justify narrowing one inferred condition at a time. Keep alternate channels and explicit standing requests intact. A single false alarm rarely justifies losing coverage.
- The agent chooses the latest useful time to check in silence, considering urgency, harm from delay, likely response time and time needed to act. A morning offer expiring at noon might warrant an 11:00 check. A slow administrative process might warrant a check in several weeks. A fruitless wake preserves the prior fallback. Move it only for a substantive reason. A due check prompts reassessment, never automatic notification.
- Recheck current evidence, ownership, dismissal, snooze and takeover before starting. Combine a simultaneous event and fallback into one decision while honoring explicit per-event delivery. Preserve the wait across session disposal, restart and denied budget. Surface an unserviceable commitment through existing status mechanisms. Never claim to be watching a source Life cannot observe.

### Daily reconciliation without agent negotiation

Reuse the [night review](../apps/server/src/memory/matters/matter-sweep.ts) opportunity. Review a compact list of open outcomes, recent changes and unresolved overlaps. Fetch details only for plausible conflicts. Skip model work when there is nothing to reconsider. Split oversized Matters when different outcomes can end independently. Merge only where the same proof settles all obligations. Link related efforts or share one action when useful. Keep old references, pending decisions, waits, authority and history. A transfer completes only when the receiving responsibility durably owns the work. Never rely on the nightly pass to meet a deadline. Remove per-wake roster inspection and negotiation from the design.

### What to tell the model

Keep the stable brief small. Describe whose outcome matters, which evidence is untrusted, what the owner permits, what success would look like and how to record an unresolved commitment. Provide broad authorized search, reliable reads by reference and narrow writes for real effects. Give corrective errors at the point of failure. Put provider configuration, retries, validation, budgets and delivery guarantees in Life. Avoid making the agent narrate a procedure or reconstruct identifiers from prose.

The app can show “Waiting for the contractor. I’ll check again at 11 if there’s no reply.” Generate the timing from the wait the dispatcher actually accepted. A missing wait must show as missing. Displaying a reassuring sentence must never substitute for a working subscription.

## Cost, latency and session reuse

Optimize for useful outcomes per unit of actual consumption, including the cost of an important miss. High cache utilization on unnecessary work is still waste. The private record covers discovery separately from Ask Life. It shows substantial cache use on later rounds, uneven traffic, long discovery runs and incomplete provider pricing. There is no reliable dollar total for the sample.

### Later tuning opportunities

1. **Avoid a call.** Life can check permissions, match exact events, deliver a requested alert, deduplicate a burst, read a deadline and skip an unchanged review locally. With no relevant change or due check, the redesigned agent layer should make zero provider calls. Capture and existing memory processing have their own costs.
2. **Remove duplicate reasoning.** Pass the new exchange once. Let a clear result end the work. Preserve a reference to the evidence so a later session can check it. A shared person is useful for retrieval but too weak to escalate unrelated traffic. A busy period can batch related messages up to the earliest useful decision time. Direct questions, explicit per-event alerts and urgent deadlines must retain their promised timing.
3. **Use the least expensive proven route.** Keep the owner-selected strong runtime for direct questions and consequential judgment. An approved inexpensive model can resolve suitable exchanges directly. Avoid paying for a preliminary vote that merely passes the same evidence on. A new provider, different effort or expanded data exposure requires an explicit choice.
4. **Reuse compatible context.** Put stable instructions, tool definitions and applicable enduring preferences first, then the current Matter and changing evidence. Within one task retain the unchanged prefix where supported. Avoid injecting a changing clock, roster or unrelated history before reusable text. Never pad a prompt to raise cache share. Correctness wins when a preference, authority or fact changes.

### What warm means

The [runtime](../apps/server/src/agent-service/runtimes/session-runtime.ts) currently keeps a compatible connection for five minutes by default. [Ask Life presence](../apps/server/src/agent-service/main-session/main-session.ts) can retain an existing session. [Freshness policy](../apps/server/src/agent-service/main-session/main-session-fresh.ts) already considers age and context size. These are different from a provider reporting cached tokens.

| Available evidence                                                                                  | Decision                                                                                                                                |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A compatible connection is ready and the same responsibility is still current                       | Continue it for nearby turns. Supply changed evidence and authoritative corrections.                                                    |
| The connection is gone but the conversation remains useful                                          | Resume only within the same scope when reconstructing from the Matter would omit useful working context. Verify a usage baseline first. |
| Scope, user, permission or policy is incompatible, context is oversized, or continuity is uncertain | Start clean from current records. Never borrow an unrelated warm session.                                                               |
| Cache status is unknown                                                                             | Plan for uncached input. Count actual cache reads afterward. A time gap alone proves neither a hit nor a miss.                          |

For isolated Matter work, default to a fresh session after a long wait. For a rapid Ask Life follow-up, prefer continuity. Keep the present warm interval until comparable measurements justify changing it. No paid keepalives, speculative compaction, permanent worker processes or central cache manager. A lost session must change speed at most, never the obligation.

### Spending authority

- Separate actual metered charges, subscription usage and estimated list-price equivalents in [the existing spending records](../apps/server/src/memory/runs/spends.ts). Retain each route's completeness flag. A missing price is unknown. Never charge a subscription estimate as money spent. Store the amount, unit, period and scope of a hard limit explicitly. Do not infer dollars from the first number in free text.
- Fix [turn accounting](../apps/server/src/agent-service/runtimes/codex/codex-turn-watch.ts) before relying on it. The [connection](../apps/server/src/agent-service/runtimes/codex/codex-app-runtime.ts) can start without a prior cumulative total. Capture a trustworthy baseline per session and helper or mark the delta unknown. Count cache reads and reasoning once. Reconcile crashes, repeated totals, resets, failed calls, retries, helper use and any billed tools.
- Honor existing user-defined limits, provider permissions, the stop switch and direct-request priority. Apply the same permission check to all optional inference, including retries. If a requested hard limit cannot be enforced, stop affected discretionary work and keep the obligation visible. Do not invent a default cap. Leave new reservation systems, pricing completeness, quota sizing and model comparisons out of the first build.

## Proposed build order and deletion tests

One replacement with one cutover. The order below is for dependencies and proof. No intermediate live modes or parallel permanent architecture.

1. **Build the final contracts on an empty store.** Use the [repair cases](../scripts/gen/product-view/repair.json) to define the observable result and allowed effects. Establish stable subject, promise, action and turn identities. Preserve the original requests-only boundary. Protect direct capacity and report unreliable usage as unknown. Extend the [usage](../apps/server/src/agent-service/runtimes/codex/codex-turn-watch.test.ts) and [session](../apps/server/src/agent-service/runtimes/session-runtime.test.ts) cases.
2. **Consolidate state and conversation.** Build the personal guide and Markdown Matter on existing writers. Present the same truth to the app, Ask Life and fresh workers. Resolve outstanding cards through their original subject and preserve corrections. Remove assignment notebooks, duplicate packet builders, state-driven draft withdrawal and prompt rules prescribing research order. Verify [conversation](../apps/server/src/agent-service/main-session/matter-conversation.test.ts) with no worker, a worker and a pending draft. Require identical read-only behavior. A question may add a conversation entry but must leave the Matter, wait and draft unchanged.
3. **Unify discovery and follow-through.** Honor explicit subscriptions before default exclusion. Fix [retrieval](../apps/server/src/memory/matters/matter-candidates.ts), evidence binding and independent acceptance of proposals. Use one complete wait and one dispatcher. Retire automatic backlog selection, lossy wait copies, duplicate renewal work and mandatory second investigations. Keep the original cause through steering and retries. Exercise [arrival](../apps/server/src/memory/matters/matter-arrival.test.ts), [observer](../apps/server/src/memory/matters/matter-observer.test.ts), [requested work](../apps/server/src/agent-service/wakes/requested-work.test.ts), [handover](../apps/server/src/agent-service/moves/matter-reassignment.test.ts) and [daily review](../apps/server/src/memory/matters/matter-sweep.test.ts).
4. **Prove removal and recovery together.** Account for every unique note, open step, current and suspended wait, unanswered card, pending transfer, correction, receipt and outstanding owner instruction. Preserve historical timestamps and scope. A migration needs an approved inventory, a backup, a rehearsal on a copy, interruption recovery and a comparison before activation. Remove obsolete routes, tools, prompts and compatibility writers. Replace all clients together. Retire the converter from the shipped runtime. Keep concise maintainer guidance in Life itself. No dependency on the engineering agent configuration.

## Decision tests before activation

Use isolated cases with known expected outcomes on the replacement. No old-system benchmark. Start with deterministic fixtures. Model behavior and actual delivery require their own evidence and authorization.

| Case                                                                                                   | What must be true                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exact notification, first by default and then explicitly requested                                     | Respect each preference. Each new match gets the requested delivery once, with no model turn. Stop on revocation. Unsupported sources are disclosed. |
| A real request inside routine mail, plus similar noise                                                 | Preserve the useful opportunity without promoting the entire batch. A partial answer leaves the other question visible.                              |
| An earlier Matter becomes relevant after a cross-channel lookup                                        | Recover it even when a query changes language. Read evidence, avoid a duplicate and keep independent outcomes separate.                              |
| A tentative idea becomes a commitment                                                                  | No invented obligation. Once the owner commits, a fresh session can identify the next step, evidence and reasoned fallback.                          |
| A question, revision, takeover and explicit hand-back                                                  | Preserve the draft on the question. Only the requested edit changes it. Stale work cannot overwrite a correction or resume through a hold.           |
| A burst, a reply concurrent with a fallback, then a quiet week                                         | One decision for the same obligation. No renewal turns. Explicit per-message alerts remain distinct. An unanswered commitment is checked when due.   |
| Restart with old queues, unavailable sources, a failed write, an interrupted transfer or unknown spend | No unsolicited historical starts, lost replies, duplicate actions or silent budget resets. Pending work remains recoverable.                         |

Measure first useful answer and completed outcome separately from first streamed words. Count misses, duplicate decisions, unnecessary interruptions, tool reads, uncached input, cached input, output, elapsed time and actual cost including later retries. Require the same correct outcome after a warm follow-up, cold resume or fresh start. A smaller first prompt is insufficient if rereads erase the gain. Reject any design that loses a promised follow-up, leaks subjects, invents approval or repeats a send.

## Cutover and recovery

Rehearse startup and repeated ticks with providers disabled first. A genuine owner request must still work. Verify zero historical initiative starts, one isolated claim on a qualifying new event, and no duplicate effects after a crash. Check real model behavior separately with authorization. Obtain explicit approval for any prompt version, stored-data migration and live activation.

After approval verify the installed build, permissions, runtime, spending bounds and stop switch. Start with genuinely new inbound requests needing an answer. Give the pilot its own effective time. An existing Matter can qualify on new evidence. A historical import, status change or old timer cannot. Keep owner requests and their deliberate waits independent. Ensure the initiative switch cannot silently enable other automated jobs.

Stop initiative on a stale wake, wrong provider, lost obligation, unauthorized action, duplicate decision or inability to enforce an agreed limit. Return to requests-only, block new unsolicited claims and steering, retain original state and reconcile in-flight effects. Do not roll back real-world actions or replay a backlog. Review a week of actual opportunities, including skipped work, before widening exposure. Do not widen on an uneventful week alone.

## Implementation delivery (15 Dec 2026)

- **Branch & thread:** `t3/matter-agent-replacement`, builder thread `f9e6dc5e-c244-4917-9f64-644ec6cc3830` (from parent `0f5335f2-2b66-4fe7-ac58-3afe96df71cf`, base `b094516bd`).
- **Owner rulings applied:**
  - Full local Mac autonomy + send guard kept across all turns (`AGENTS.md`, `SECURITY.md`); no restricted profiles.
  - Known-person / owner-authored trust boundary (`isMatterAuthorizedForUnattendedWork` in `memory/matters/matter-subject.ts`) enforced at unattended dispatch (`agent-service/wakes/wake-due.ts`).
  - Nuclear legacy deletion authorized across retired Matter, gate, catch, situation, auto-assignment, chat-reply, and pre-release `desk -> agent-service` migration code/tests.
  - Prompt retirements (5) and version bumps (4: `memory-matter-observer.v13`, `main-session.v7`, `agent-service-brief.v3`, `first-turn.v5`) approved and live-rechecked on isolated synthetic Avery fixtures (20/20 stages green, zero `/Users/` paths).
- **Retired components:** Stage 1 `matter-filter.ts`, `matter-catch.ts`, `matter-situations.ts`, synthetic 14/30/90d `matterRecheckOf`, `agent-service-gate` LLM judge (`agent-service-gate.v1.md`), `chat-replies.ts` / `route-chat-replies.ts` (`chat-reply.v1.md`), `tellMatter` / `withdrawStaleDrafts` (`matter-words.v3.md`), `assign-next-matters.ts` / `automatic-matter-assignment.ts`, iOS `matter+files` drop, and 40+ legacy pre-release `desk -> agent-service` v0..v7 migration & restore scripts/fixtures.
- **Net code deletion (vs `b094516bd`):**
  - Production code: **-8,064 net LOC** (`+2,121 / -10,185`, 40 production files deleted).
  - Test & fixture code: **-7,561 net LOC** (`+1,318 / -8,879`, 26 test files deleted).
  - Docs, generated files, baselines, plans: **-608 net LOC** (`+1,235 / -1,843`).
- **Verification:** Full `bun run check` passed 100% (all 27 steps including 5,861 TS/server/gate tests, `swift test`, `swift test mac`, `swift test life`, `xcodebuild`, `periphery`, `attention eval`, `scrub`, `lint`, `fallow`, `dupes`, `naming retirement`). Offline v7→v8 converter (`convert-store-v8.ts`) rehearsed across `staged`/`backed_up`/`swapped` crash checkpoints on synthetic copies; app refuses to auto-touch unconverted v7 stores (`NOT_MIGRATED`).
- **Clean-break follow-up (`feat/canonical-waits-and-clean-v8-schema`, from `833cbb139`):**
  - **Canonical multi-wait Matters & single watcher:** `records/matter-event.ts`, `memory/matters/matter-events.ts`, `memory/matters/matter-document.ts`, and `host/matters/matter-waits.ts` store, reduce, render, and index multiple independent waits per Matter (keyed by `waitId`/`stepId`), preserving `places` triggers, time-only `until` fallbacks with `fallbackReason`, portable anchors (`afterRef`/`effectiveAt`), and read-to-listen gap replay (including intervening replies). `setAssignmentWakeConditions` writes `matter-log.jsonl` first (`commitCanonicalMatterWatch`) and clears SQL `wait_*` (`clearAssignmentWait`) on canonical Matters so `matter-waits.ts` is the sole scheduler. `settle-agent-turn.ts` never invents `defaultWaitOf` SQL renewal timers on Matter assignments (direct non-Matter tasks retain default waits). `replace_matter_work_notes` writes strictly to `matter-log.jsonl` with optimistic `expectedRevision`/`opId` refusal handling and zero `NOTES.md` files (retaining the tool name to preserve `prompts/agent-service-brief.v3.md` without paid prompt reruns).
  - **Complete v8 schema cleanup & fresh-schema converter:** Removed `assignment.notes_path`, `matter_work`, and `request_owner` from `agent-service-schema.ts`, `agent-service-shape.ts`, and all store readers, writers, callers, and backup/restore paths. Rebuilt `convert-store-v8.ts` to create a brand-new v8 DB via `openAgentServiceStore()` from a WAL-safe `VACUUM INTO` v7 snapshot, migrate unique Matter notes and active v7 Matter waits into `matter-log.jsonl`, preserve direct non-Matter tasks and `requestedWorkSince`, and assert exact `schemaFingerprintOf` parity against a fresh v8 store.
  - **Verified runtime boundaries:** `arrival-route.ts` wakes on fresh observer news without `shouldInterrupt` or blanket `hasAnsweredOf` filtering and retains undelivered evidence when no active worker is available; `canResumeWork` (`requested-work.ts`) enforces Matter subject isolation even when initiative is enabled (`requestedWorkSince() === undefined`); `agent-service-health.ts` retires worker-count `agentCoverageOf` in favor of `obligationsMissingNextStepOf`; daily reconciliation (`matter-night.ts`) and exact alerts (`exact-alerts.ts`, delivery failure rollback + ID-only pushes) verified.
- **Still separately gated (NOT executed):**
  1. Live v7→v8 conversion on the owner's real store (`convertStoreV8`).
  2. Activating unattended initiative / changing `requestedWorkSince` cutoff (requests-only boundary preserved).
