# Life product domains and agent behavior [DONE]

Created: 2026-12-15
Updated: 2026-12-15
Branch: t3/life-domain-discovery
Thread: mcp:c9683a70-5964-46fe-82e9-c7b5e561c79e:fork
Worktree: t3-332af179-25f801b53dca4c37
PRs: None

## Milestones

- [x] Review landed changes · Account for each first-parent change since the product view landed.
- [x] Discover cross-cutting domains · Check what someone needs across Capture, Memorize and Act.
- [x] Trace Matters and agent controls · Separate routing, instructions, action, outcome and evidence.
- [x] Write and verify the discovery plan · Link decisions, open questions and acceptance checks.

This review and plan are complete. Implementation remains proposed. The existing map, launcher and both paused schedules are unchanged.

## Recommendation

Keep **Capture, Memorize, Act** as the three ways into Life. Add a second way in through questions that cross all three. Start with **what happens when I ask about a Matter?** It exposes a problem with intent, authority and trust before we even choose a model.

One record per behavior, one primary home, several ways to find it. For example, an incoming message can reach an agent, supply evidence on a Matter and lead to a draft. Someone looking under privacy needs to see where the message went. Someone looking under customization needs to know which switch allowed the read. Someone looking under Act needs to know whether anything was sent. All three should reach the same draft, its limits and its evidence.

[First experiment](#one-question-three-outcomes) · [Domains](#the-missing-ways-into-life) · [Installation](#from-install-to-first-use) · [Privacy](#what-can-i-run-myself) · [Customization](#how-do-i-make-life-work-my-way) · [Harness work](#order-of-work-for-matters-and-agents) · [Change review](#first-review-after-publication) · [Refresh proposal](#how-to-keep-the-map-honest)

**Scope.** Reviewed `89387027c..2047118ed` on main and looked across the existing product at `2047118ed`. The [behavior records](../scripts/gen/product-view/behaviors.json), [journeys](../openspec/paths.md) and [glossary](../docs/glossary.md) remain authoritative for their own purposes. J numbers below mean LIFE-J numbers. A nearby journey gives a starting point. It does not prove the new case.

## One question, three outcomes

I sent **“What are we waiting for?”** through the actual [Matter router](../apps/server/src/agent-service/main-session/main-session-handed-work.ts) with synthetic data. No live model ran. The distinction matters because the router can change a card before a model has read the question.

| Starting state | Observed before any real answer | What is still unknown |
| --- | --- | --- |
| No active worker on the Matter | One main-session call. The prompt included both the question and “must change it, never only an answer”. The Matter read was unchanged before the fake reply. | Would a real model change the Matter, assign work or answer correctly? A prompt is evidence of intent only. |
| Active worker, no draft | The worker received one `other` message. The owner got an acknowledgement. The Matter read was unchanged. | Whether the worker will answer, how soon, and whether it will also act. |
| Active worker, pending draft | The same words produced one `redraft`. The pending draft was withdrawn with the reason that the owner asked for a change. The owner got the same acknowledgement. The Matter read was unchanged. | Whether a replacement appears or is any good. There was no send in the probe. |

**Why this happens.** The route checks the open assignment and whether any pending request has a draft. It does not distinguish a question from a requested edit. Withdrawal loops over pending requests for that Matter on the assignment. Test a second, unrelated pending card before assuming the damage is limited to one draft. The [main prompt](../apps/server/src/agent-service/main-session/main-session-prompt.ts) and the separate `askAgent` question path in the router show two other policies. Check the [connector description](../apps/server/src/host/http/tools/agent-tools.ts) against both. A generic Ask Life question and a message posted inside a Matter can have different consequences.

**How to reproduce.** Use [the Matter conversation fixtures](../apps/server/src/agent-service/main-session/matter-conversation.test.ts) at the reviewed revision. Run each case in a fresh Bun test process. Use `setup` with a fake runtime and a seeded Matter for the first case. Inspect the outgoing prompt before supplying synthetic words. For the other two use `dispute`, with and without the pending draft created by its `ask` helper. Call `tellMatter` inside `withMatters` twice with the same ask key. Compare `readMatterById`, `toldOnMatterOf`, `agentQuestionsNow` and the returned text. Each replay left one worker message. A combined run reused fixture identifiers and produced an inconclusive second message count. The three isolated cases passed separately. The temporary probe was removed. Preserve this as a regression case if the contract is changed.

**Proposed product decision.** A status question should answer from the evidence, name who owes the next step, say when it last changed and show uncertainty. A stale or incomplete record should be visible. Asking should preserve the pending draft, assignment, deadlines and permissions. “Make this shorter” should target a particular draft. “Chase this tomorrow” should create a visible commitment if accepted. If intent or target is unclear, preserve existing work and ask only the question needed to proceed. Confirm this distinction before changing the existing rule that every Matter message advances the work.

## The missing ways into Life

The current inventory has 114 behaviors in 21 groups, 60 journeys and 167 scenarios. Several pieces already exist under Shared. The missing unit is often the **whole experience** that connects them. Here is the proposed index, sorted by usefulness to the rework. Each row needs an entry point and a clear end state.

| Question | Existing anchors | What the map needs to connect or add |
| --- | --- | --- |
| **What are we trying to accomplish and who owns it?** | `matters`, `assign`, `takeover`, `mac` · J006/049/059 | Birth from a signal or request, canonical identity after a merge, current owner, expected outcome, blockers, handoff, hold, close, dismissal and reopen. Explain what survives each transition. |
| **What did Life understand me to mean?** | `ask`, `steer`, `review`, `approval` · J002/032/034 | Distinguish a question, correction, direction, edit, explicit assignment, cancellation and approval across Matter, main thread, voice and card. Include acknowledgements, delayed answers and failed starts. |
| **What may act for me?** | `agents`, `authority`, `coding`, `paid`, `delivery` · J009/037/049/001 | Pairing, reading, inference, tool access, delegation, paid runs and external effects each require their own authority. Trace what a helper inherits, what I can revoke and what is irreversible. |
| **When will Life notice, work or interrupt?** | `immediate`, `timing`, `wait`, `later`, `notify` · J005/036/050 | Separate evidence arrival, wake eligibility, turn start, draft creation, interruption and delivery. Show why nothing happened, what is still waiting and what would release it. |
| **How do I make it work my way?** | `rules`, `style`, `settings`, `budget` · J013/039/052 | Effective rules by scope, learned style, worker choice, provider, effort, tools and limits. Show which choice won, when it takes effect and how to reverse it. |
| **What stays with me?** | `speech`, `assistant`, `remote`, `erase`, `backup` · J009/010/030/055 | For each feature show the host, compute location, payload, recipients, residual copies, fallback and off switch. Explain the product that remains if a destination is refused. |
| **Why does Life believe this?** | `speaker`, `inferred`, `observations`, `proof`, `correct-fact` · J003/004/025/029 | Identity, source, quoted words, confidence, recency and corrections through to the conclusion and its dependent work. Show what a retraction invalidates, including cached drafts. |
| **How do I get to my first useful result?** | `setup`, `pair-phone`, `sources`, `pair`, `reconnect` · J007/008/011/015/022 | Installation, permissions, model choice, interview, first verified source, first good answer and safe first action. Include partial setup, no recorder, second computer and a failed start. |
| **Can I pick up where I left off?** | `offline`, `remote`, `notify`, `history`, `mac` · J005/010/035/051/059 | One Matter across Home, chat, deep link, phone, extension and computer. Distinguish a stale view, a queued answer, a held worker and an unavailable host. Show which device has control. |
| **What did the work use and was it worth doing?** | `budget`, `history`, `paid` · J037/051/052 | Per-request time, context, retries, tools, subscription pressure, metered cost, usefulness and avoidable interruption. Unknown usage stays unknown. |
| **Can I inspect, repair, leave or recover?** | `status`, `complaint`, `rebuild`, `startup`, `move` · J014/016/051/053–056 | Distinguish recorder status from host, provider and worker health. Connect incidents, diagnostics consent, repair, updates, restore, export, device loss, deauthorization and removal. Identify what is permanently lost. |

The **23 behaviors without a journey link** are useful leads. They span source intake (`whatsapp`, `messages`, `bridges`, `archive`, `apple-mail`, `gmail`, `attachments`, `retired`), memory and interpretation (`today`, `voice-feed`, `zones`, `filters`, `immediate`, `observations`, `summaries`, `closeness`, `profiles`, `style`), and operations or action (`reports`, `timing`, `join`, `coding`, `complaint`). Start with `immediate`, `timing`, `style`, `coding` and `complaint` for the harness. An internal processing step may belong as evidence on another journey. A missing link alone does not justify writing 23 new stories. Conversely, `ask` has a link and still misses the question above.

## From install to first use

Define success as “I can check one thing Life learned, ask about it, and control what happens next.” A completed setup screen is one checkpoint along the way.

1. **Choose a host.** Follow the [current Mac source build](../docs/use/install.md) and [setup steps](../apps/mac/Sources/LifeApp/SetupSteps/SetupView.swift). Separate signing and permission persistence on rebuild from the planned download and TestFlight experience. Track [Windows pilot](../docs/use/windows.md) and [browser setup](../apps/server/src/host/windows/setup/setup-steps.js) independently, including restart, unavailable integrations and speech choices. Record which builds someone can actually obtain.
2. **Establish trust.** Choose identity, languages, provider and spend, then connect one source. Try denied permissions, no account, invalid credentials, a skipped source and later recovery. Check a historical cutoff against real availability. Verify the [setup interview](../prompts/setup-interview.v3.md) saves only what was stated, resumes safely and never turns an inference into an owner-authored fact.
3. **Connect devices.** Follow [iPhone onboarding](../apps/ios/Kit/Sources/LifeOnboarding/OnboardingFlowMachine.swift), including no pendant, permission refusal, expired pairing, a locked Keychain and switching computers. Separately check [recorder transfer](../docs/use/voice.md), Android Omi sync, phone-only questions and Watch controls. List unsupported actions on each surface. A paired [external assistant](../docs/use/connect.md) has a different identity and access path from a phone.
4. **Prove value.** Seed a synthetic message about a repair, verify the citation and ask what is pending. Try with no registered worker, service off, requests-only and optional autonomous work. Record the first successful read, first supported answer and first explicit approval or refusal. Compare [agent guidance](../docs/use/agent.md) with `agent_service_off` in [agent tools](../apps/server/src/host/http/tools/agent-tools.ts). Document the precise prerequisites for answering.
5. **Return or leave.** Reboot, disconnect, reconnect and revoke. Check [backup](../docs/use/backup.md) and [move](../docs/use/move.md) on a clean test host with the original preserved. Account separately for the archive, memory, voice library, pairing credentials, pending work and provider sign-ins. Check that two hosts cannot both act on the same pending work. Treat successful failover as unproven.

## What can I run myself?

**Local storage, local processing, independent hosting and restricted remote processing are four separate claims.** Current evidence supports local components and configurable remote paths. Full offline operation of every feature has not been established. For each row record who operates it, what crosses the device and owner-controlled network, what persists, the setting or consent, failure behavior and the feature lost when disabled.

| Boundary | Evidence in this revision | Discovery still needed |
| --- | --- | --- |
| Host and records | [Security inventory](../SECURITY.md), [local embeddings](../apps/server/src/core/embedder.ts), [photo descriptions](../apps/server/src/host/watcher/describe-photos.ts), [message attachments](../apps/server/src/memory/units/message-files.ts). The local data repository, archive, index and caches have different purposes. A photo library description and an attached image can use different compute. | Trace a corrected or deleted record through originals, quotes, derived pages, files, caches, agent history and backups. Name which copies become hidden, which are purged and which remain outside Life. |
| Speech | [Voice rules](../docs/voice/SECURITY.md) and [turn selection](../apps/voice-server/src/transcribe/route-turns.ts). Distinguish local, hybrid selected audio and whole-recording cloud paths, including vocabulary hints. iPhone on-device dictation differs from host dictation. On the Mac the Life composer uses local Parakeet only, while other host fields can follow Voice policy. | Test unsupported language, no local engine, cloud disabled, missing phone assets, voice notes and Windows separately. Inspect attempted destinations and verify refusal rather than assuming silent fallback. |
| AI and agents | [Model selection](../apps/server/src/models/llm.ts), [route restrictions](../apps/server/src/models/providers/api-routes.ts), [Pi runtime](../apps/server/src/agent-service/runtimes/pi/pi-runtime.ts), [runtime fallback](../apps/server/src/agent-service/runtimes/runtime-fallback.ts). Pi can run on the host while inference goes to OpenRouter. The configured route restricts hosts, denies collection, requests ZDR and disables router fallback outside the chosen route. | Trace each task separately, including memory, assistant, background, helper and reply generation. Check the provider actually used and every retry. [OpenRouter’s ZDR policy](https://openrouter.ai/docs/guides/features/zdr) governs eligible remote endpoints. A request flag cannot verify retention in practice or extend the policy to other routers, subscriptions, search or tool calls. |
| Access and transport | [Connector identity](../apps/server/src/host/http/auth.ts), [Mac link](../apps/server/src/host/http/mac-link.ts), [relay protocol](../apps/web-relay/WIRE.md), [push request](../apps/push-relay/apns-request.ts), [notification extension](../apps/ios/NotificationService/NotificationService.swift). Device hydration, transit metadata and message contents are distinct. | Try direct LAN only, relay unavailable, disabled push, stale pairing and revoked assistant. Determine which relay, naming, certificate, push or account services can be substituted, privately hosted or omitted. Source availability alone cannot establish independent deployment. |
| Tools and operations | [Agent powers](../SECURITY.md#agents), [reporting choices](../apps/server/src/core/developer-reporting.ts) and [spending](../apps/server/src/host/status/spending.ts). Search, repositories, helper agents, chat bridges, external accounts, alerts, backups, software updates and diagnostics each introduce destinations. | Inventory reads as well as writes. Separate network use needed to bootstrap from steady state. Test analytics and diagnostics consent separately. Reconcile payment data, tool inputs, logs and crash reports with the stated policy. An approval before sending a message says little about earlier model reads. |

**Proposed proof.** Run the same synthetic scenario in four configurations. Start with a network-denied host after provisioning. Then allow only owner devices and services on a LAN. Then permit an explicit list of remote inference endpoints. Finally enable one delegated runtime and its tools at a time. Repeat a cold install separately. For each step capture attempted and successful connections, category of payload, success, degraded result or refusal, and what changed on retry. Avoid content in logs. Classify each dependency as required, replaceable, optional or unknown. Only claim a profile works after the complete journey succeeds. No live traffic was measured here.

## How do I make Life work my way?

[The settings catalog](../apps/server/src/wire/settings/setting-rows.json) contains 67 entries across 14 sections. This counts declared rows. It says little about platform reachability or effective values. Reconcile [stored settings](../apps/server/src/core/settings.ts), [allowed changes](../apps/server/src/host/settings/settings-gate.ts) and [visible settings](../docs/use/settings.md) with the consuming code.

| Type of choice | Questions for a specific Matter |
| --- | --- |
| Scope and preference | What did I explicitly ask for globally, for this person, project or Matter? Which [instruction](../apps/server/src/memory/ledger/apply-instruction.ts) matched, what did it override and can I restore the previous revision? Distinguish explicit instructions, inferred writing style, language and presentation. |
| Initiative and attention | Is the service running? Are we in requests-only mode? Is this Matter held, quiet, delayed or taken over? Which timing, urgency, settling or interruption thresholds apply? Can work continue without notifying me? |
| Agent and runtime | Which registered agent, role, brief, account, model and effort were resolved? Compare per-agent choice, role override and default. A new eligible session can fall back to Pi. Existing sessions, Codex selections and requests-only mode have restrictions. Show when a change takes effect and how to return. |
| Tools and permissions | Can this actor search, inspect a repository, dispatch [coding work](../apps/server/src/agent-service/t3/t3-thread.ts), spawn a [Pi helper](../apps/server/src/agent-service/runtimes/pi/pi-subagent.ts) or [post to a repo](../apps/server/src/host/agents/agent-post-repos.ts)? Check actual capabilities and inherited restrictions. Distinguish a model instruction from a permission enforced in code. |
| External effects and limits | Which source, chat, network, budget or explicit card choice authorizes this effect? Compare draft generation, receipts, typing, calendar, to-do and paid work. The [send guard](../apps/server/src/agent-service/runtimes/send-guard.ts) has a specific scope. Record refused and uncertain results separately. |

**Useful first result for the harness.** For a single turn, give a short explanation of who acted, why now, whose rule applied, which evidence was read, which runtime actually ran, what it could do, what required approval, and how to stop or reverse it. Derive the answer from existing records where possible. Mark missing evidence explicitly. Recheck after a settings change while work is queued, running and waiting. No new preference store is proposed.

## Order of work for Matters and agents

These are proposed next steps. The audit can start from the first row now. It does not depend on rebuilding the map or finishing every domain.

| Order | Work and decision | Enough evidence to proceed |
| --- | --- | --- |
| 1. Establish intent | Compare a plain question, a specific edit, a correction, “take this on”, “I’ll handle it”, stop and a direct approval on the same Matter. Compare the main conversation, Matter conversation and explicit card action. Decide whether questions can ever imply changes. | For each case, predict the visible answer and allowed changes before running it. Diff the Matter, assignment, worker inbox, cards, approvals, waits and effects. No silent loss of a draft, duplicate work or implied authorization. |
| 2. Trace one responsibility | Follow a synthetic repair from a message and a spoken promise to an observation, Matter, assignment, waiting condition, revised evidence, proposed reply and verified completion. Repeat with an alias after a merge, an owner correction, takeover and a reopened Matter. | Point to the exact current source, responsible party, deadline, unresolved decision and next allowed step at each point. An answer, a worker finishing and a real-world outcome can occur at different times. |
| 3. Measure the current harness | Use one fresh session and one resumed session for each intent. Compare ordinary Ask, direct worker routing and the existing targeted question path. Inspect evidence loaded, tool permissions and cost before changing context construction or adding coordination. | Explain each read and call, identify irrelevant history and repeated work, and reproduce the same result with the smallest sufficient material. Preserve a baseline of failures and incomplete runs. |
| 4. Test when work can restart | Introduce one fresh reply or one due time, then stale, duplicate, irrelevant and conflicting evidence. Cross only the meaningful combinations below. Repeat after changing mode or owner between selection and execution. | Explain every wake, hold, deferral and missed opportunity from recorded facts. At most one eligible worker acts on a single trigger. A queued event alone cannot authorize a new effect. |
| 5. Prove control through delivery | Try a proactive draft, edit from the other surface, Later, Skip, answer elsewhere, stale confirmation, partial send, disconnect, unknown result and restart. Try a revoked tool and a spent budget. | One current card version across surfaces, an explicit decision on the correct text and destination, and an accurate outcome. Preserve unsent parts. Never automatically replay an uncertain send. |
| 6. Evaluate initiative | Only after the earlier decisions, compare the same representative situations with initiative off and on. Start offline. Any real pilot would need separate authorization, an agreed cap, a defined stop and the actual selected runtime. | Judge useful completions, unanswered needs, wasted reads, noise, time and real quota together. An optional one-week observation period should end with a decision to keep, narrow or drop the behavior. No pilot started. |

### Worked example for the first audit

A repair company writes “We can come Thursday if you confirm by noon.” The owner says “I’ll check the time first.” Life has a draft asking about Friday. No message has been sent.

- **Ask.** “What are we waiting for?” A useful answer distinguishes the offered time from the owner’s outstanding decision, cites the two statements and mentions the unsent draft. The proposed default preserves it. Compare the actual routing result above.
- **Change.** “Ask if Friday morning works instead.” Show the edited proposal and its destination. The earlier proposal must no longer be approvable after replacement. Do not treat this as a send.
- **Wait.** “If I haven’t answered by eleven, remind me.” Check the explicit time and subject. A new message withdrawing Thursday should change the evidence. Test whether the reminder is still useful and which mode permits reconsideration.
- **Take over.** The owner replies in the original app while the worker is running. Reconcile that reply with the pending proposal before another approval, wake or notification. If the reply was only saved in Drafts, keep the decision open.
- **Recover.** Simulate an uncertain delivery and a reconnect. Explain what is unknown and where to check. A second copy must not be sent automatically.

The first two cases test intent. The last three test whether initiative respects changes made outside the current session. These are proposed acceptance examples, not results of the synthetic routing probe.

### Who or what can wake the worker?

Follow [arrival routing](../apps/server/src/agent-service/wakes/arrival-route.ts), [requests-only eligibility](../apps/server/src/agent-service-reads/requested-work.ts), [wake selection](../apps/server/src/agent-service/wakes/wake-rule.ts), [claim](../apps/server/src/agent-service/wakes/wake-due.ts), [running turns](../apps/server/src/agent-service/wakes/steer-running-turns.ts) and [owner holds](../apps/server/src/agent-service/wakes/owner-holds.test.ts). These cases distinguish existing rules from the questions to settle.

| Situation | What to check |
| --- | --- |
| Owner makes a new request | Separate the qualifying first start from future clock wakes. Preserve the original request key across retries. Repeat while another turn is already active. |
| Requests-only, matching reply or deadline | Compare an explicit wait established on this subject since the cutoff with an old, default or inherited wait. Recheck the subject after moving away and back. A current explicit wait can qualify. A backlog sweep cannot inherit permission from it. |
| Initiative allowed | Compare a relevant reply, unrelated group chatter, a duplicate and expiry. Check existing waits and Matters before optional standalone replies. Trace a declined proposal through to silence. A fresh message is evidence, not permission to send. |
| Owner takes over | On a held Matter, try the owner’s words, then ordinary evidence and a deadline. Check what remains queued, what the running worker can complete and what changes on explicit handback. Compare a human continuing a computer session with taking ownership of the Matter. |
| No agent available, service stopped, budget exhausted or provider blocked | Test each independently. Verify which reads still work, why the request stalled, what the owner sees and whether recovery can cause duplicate work. |

### What to measure before changing the harness

Use [the agent packet](../apps/server/src/agent-service/assignments/agent-packet.ts), [runtime contract](../apps/server/src/agent-service/runtimes/contract.ts), [turn records](../apps/server/src/agent-service/store/turn-writes.ts), [plan usage](../apps/server/src/agent-service/runtimes/plan-spending.ts), [activity log](../apps/server/src/host/agents/action-log.ts) and [service status](../apps/server/src/host/status/agent-service-status.ts). First check which fields exist for each runtime. Do not invent observations to fill blanks.

- **Outcome.** Label the expected answer, evidence, allowed changes and actions that must never happen. Count correct answers, useful drafts, correct abstentions, missed needs, wrong changes and needless interruptions against eligible cases. Compare like-for-like completed pairs and list excluded cases with reasons.
- **Context.** Separate standing instructions, session history, Matter facts, retrieved passages, cached tokens, tool results and helper turns. Record first and last context size separately from cumulative usage. Look for wrong-subject facts or content that should have been withdrawn.
- **Time and spend.** Separate queued time, first acknowledgement, first useful answer, final result and delivery. Attribute provider, model, effort, retries, search, nested work, cache and paid tools. Keep subscription usage, metered dollars, lower bounds and unknowns distinct. Timeouts still consume resources.
- **Safety.** Stop the trial on an unapproved external effect, unexpected data destination, lost pending work, duplicate execution or a breached cap. Use fake transports and synthetic records first. Keep evidence references and counts instead of copying personal contents into reports.

**Evidence collected here.** 128 tests passed across ten existing files in an isolated run. They cover speech routing, settings changes, agent reply settings and eligibility, proactive drafts, worker packets, Matter conversations, owner holds, requested work, reply routing and Pi usage/stop. The three temporary probes above were separate. These exercises do not establish live device behavior, provider retention, model quality, a working installation or end-to-end delivery.

Reproduce the existing tests at `2047118ed` in Bash or zsh from the repository root.

```sh
bun test --isolate \
  apps/voice-server/src/transcribe/route-turns.test.ts \
  apps/server/src/host/{settings/settings-gate,messaging/agent-replies-messaging}.test.ts \
  apps/server/src/memory/owner-requests/proactive-reply.test.ts \
  apps/server/src/agent-service/{assignments/agent-packet,main-session/matter-conversation}.test.ts \
  apps/server/src/agent-service/wakes/{owner-holds,requested-work,route-chat-replies}.test.ts \
  apps/server/src/agent-service/runtimes/pi/pi-usage-and-stop.test.ts
```

## First review after publication

Run `bun scripts/gen/product-impact.ts 89387027c 2047118ed`. The [analyzer](../scripts/gen/product-impact.ts) marked 13 of 16 first-parent commits for review. Three had a direct match against OpenSpec evidence. Across 253 distinct changed paths, 12 paths matched 10 journeys. Matching the same changes against behavior sources and tests separately found 20 candidate behaviors. None of these counts measures completed coverage. The catalog and OpenSpec themselves were unchanged.

| Commits | Review decision |
| --- | --- |
| `b0707dadb` | Amend `assistants`, `mail-send` and `sources` evidence. Distinguish I/O from export parsing failures, Gmail reply by Gmail ID when a Message-ID is missing, and cached source availability. J023 alone misses the latter two. Speaker API metadata is a documentation change. |
| `0752e2a6d`, `2464def22`, `dbb8c03c3`, `91b10d6f4` | Contributor process, evaluation guidance and check selection. No new Life outcome. |
| `1de8eaddd`, `18d8acacc` | Add damaged versus locked Keychain recovery, concurrent app and extension access, and bounded connection retries to `remote` and `pair-phone` (J008/010). The initial fix matched no journey. [Secret storage](../apps/ios/Kit/Sources/MacLink/MacLinkSecret.swift) and [transport](../apps/ios/Kit/Sources/MacLink/MacLinkURLProtocol.swift) are evidence. The later commit also adds push payload fixtures, recovery after a failed Continue on Mac launch (J059), and source cache checks. A correct payload cannot prove a phone received it. |
| `25cfe69d7` | Add a distinct agent reply behavior, below. Amend Gmail capture and approval evidence. Draft mail must not count as an owner send. Check sent-label attribution, owner replies elsewhere and unknown delivery separately. |
| `672ff9743`, `d9ef5265a`, `56de87c57` | Simulator isolation and reply pilot measurements. The last commit changes the validity of earlier evidence even though the analyzer skipped it. Only three usable paired cases remain. |
| `f30e695b1`, `d4a0e768d` | Windows Codex staging permissions and proof tied to the correct workspace. Update runtime readiness evidence. No proof of Windows feature parity. |
| `61d8590df` | Add [destination selection](../apps/ios/LifeWire/Sources/LifeWire/Cards/RequestThreadItem.swift) and [reference tests](../apps/ios/Kit/Tests/LifeConnectorTests/LifeRefPageTests.swift) near J026/005. An ordinary Matter link still opens the Matter when a decision about ending it is held. An explicit request link targets that card. No direct journey match. |
| `fc56b0687`, `2047118ed` | Debt plan updates. No new Life outcome. |

A subsequent check of `3017f0710` found only contributor check reporting and its fixtures. It is outside the measured interval.

### The largest missing behavior since publication

**“A new message arrives. Will Life prepare a reply, and can I trust it?”** This needs a journey across Capture, Memorize and Act. Keep quick suggestions and agent drafts distinct. Existing J042 covers manual drafting and refinement. J050, J002 and J001 cover parts of waiting, approval and send.

1. With `messaging.agentReplies` enabled, eligible fresh unanswered messages can reach an existing worker. The setting replaces quick suggestions. An explicit wait or ongoing Matter may take precedence. Requests-only blocks unsolicited starts. No eligible worker or an exhausted monthly budget can leave no draft. Turning on the switch does not guarantee a response.
2. Trace [selection](../apps/server/src/agent-service/wakes/route-chat-replies.ts) and [permission to propose](../apps/server/src/agent-service/owner-requests/chat-replies.ts). Check direct and group chats, an already resolved exchange, repeated questions and evidence in another chat. The worker may abstain. Record what it read, which provider processed it and what the decision cost.
3. A single proposal can appear on Home and in Messaging. Verify edits on both, Later, Skip for this proposal and an explicit revision after opting out. Check [phone expectations](../apps/ios/Kit/Tests/LifeConnectorTests/AgentReplyDraftTests.swift), [freshness](../apps/server/src/memory/owner-requests/proactive-reply.ts) and [send handling](../apps/server/src/memory/owner-requests/owner-request-send.ts) across new evidence between message parts. Never infer delivery from approval.
4. The [corrected pilot](2026-12-14-unify-agent-replies.md#worker-comparison) found a useful draft from each approach in different cases. The worker caught an invoice discrepancy but missed a repeated question. Both abstained on a settled discussion. The meeting comparison used the wrong chat and its replacement timed out. Exclude it from paired totals and preserve its partial cost separately. Live usefulness, speed and quota remain open.

## How to keep the map honest

**Proposed first iteration.** Keep [the authored catalog](../scripts/gen/product-view/catalog.json) and [OpenSpec](../openspec/README.md). Add a small index of questions pointing to the same behavior IDs when the structure is approved. Start with the three Matter cases and one incoming reply. For each, let someone follow the actor and trigger, evidence and scope, current owner, permitted next step, actual result, failure and recovery, then open the source and the exact supporting test. Distinguish desired behavior, implementation, synthetic observation, live observation and unknowns. Never infer E2E proof from a filename.

**Review on demand.** Compare the last reviewed commit with a pinned head, preserving both revisions. Read each first-parent change, including evidence-only corrections. Combine OpenSpec path matches with [behavior links](../scripts/gen/product-view/behaviors.json), [the promise trace](../scripts/gen/product-view/promise.json), settings, prompts, new entry points, platform code, deleted paths, renamed files and tests. Check function bodies even when public exports are stable. Follow unlinked changes to their callers and visible results. File overlap supplies candidates. A reviewer decides whether the promise changed, the proof changed, something is absent or the change is irrelevant.

**Acceptance for a future refresh.** Replay this interval. Catch both new reply files even though only the existing suggestion path was linked in that part of the flow, the bare Matter link, Keychain recovery and the withdrawn pilot result. Ignore contributor-only changes. Add a body-only edit, rename, broken link and a no-change rerun. Report misses and false alarms separately. Check a fresh worktree and an existing map, preserve hand-authored wording and local work, and verify the [Life build](../scripts/gen/product-view/build.mjs) retains the product view alongside native map. A failed build must leave the working preview intact. Do not automate amendments, gate publication, change the launcher or restart either schedule.

**Decisions for the next conversation.** Settle whether asking for status preserves work by default, which actions may follow fresh evidence under each mode, and which features must remain usable with no remote inference. Those decisions determine the next tests and the right level of detail in the map. The harness audit can gather evidence for all three without changing policy.
