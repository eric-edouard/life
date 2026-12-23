# Let agents prepare message edits [REVIEWING]

Created: 2026-12-23
Updated: 2026-12-23
Branch: t3/agent-app-parity

The owner should be able to ask Life to correct a sent message in place, see what will change, and know whether the network confirmed it. The owner chose explicit approval for every proposed edit, including direct requests. The current [send rule](../.claude/rules/acts-and-sends.md) explicitly reserves it for the phone composer. Allow proposals only, never automatic approval. Leave ordinary direct sends alone.

## Milestones

- [x] Trace the composer, draft and network path
- [x] Compare app operations with agent tools
- [x] Review the approved edit authority and plan
- [x] Implement and prove the approved path

## What the app can do

At 20328610fc the [connector definitions](../apps/server/src/host/http/tools/) contain 60 named operations. Comparing their surfaces and [shared writes](../apps/server/src/host/http/tools/shared-writes.ts) with the [registered agent server](../apps/server/src/agent-service/registered-agent-tools/agent-tool-mcp.ts) gives 24 shared read declarations, 16 shared writes and 20 connector-only declarations. These are source counts, before role, token, platform, source and setup checks. An owner's paired client, a paired agent, Ask Life and an assigned worker have different powers. The inventory covers connector operations and the relevant phone controls, not every local gesture or platform implementation.

### Useful gaps

1. **Edits and forwards hide inside a shared tool.** Both fail in [draftPartsRefusalOf](../apps/server/src/memory/owner-requests/request-submission.ts). The app can edit its owner's message within the room limits. Even the [capability text](../apps/server/src/sources/shared/chat-takes.ts) given to agents omits edits. Forwarding has a separate privacy cost. Preserve source preview, digest, deletion checks, attachments and destination approval before considering it.
2. **Six messaging tools** are reserved for the owner's clients. Agents have search and chronological history. They lack the same inbox, merged chat page, message versions, chat search filters, voice-note transcript and language adaptation operations. First expose edit eligibility and expiry on the existing history read. Avoid handing out page file tokens, opening a watch lease or triggering a model call just to inspect a message.
3. **Five diagnostic tools** cover integrations, Hey Life readiness, the outcome of a specific wake, resource samples and model spending. Agents have general status, processing runs, memory changes and the action log. The most useful additions would be scoped readiness and spending answers for Ask Life. Keep the specific phone wake result phone-bound.
4. **Two private reads** cover the Life conversation and people's pictures. Agents have current context and scoped work history. Broader transcript and image access needs a separate privacy decision.

### Deliberate authority boundaries

The remaining seven connector-only operations are answering the owner's cards, speaking as the owner through Ask Life, chat acts, reconnecting networks, minting pairing codes, sleeping the host and changing AI account state. An agent can request verification or unlock. The device supplies proof. Unsend, removing reactions, receipts and typing stay tied to the owner's phone actions. Remote input, pairing, OS access and device-local file selection also rely on device authority.

The main session already shares tools for cards, tasks, appointments, directory changes, instructions, memory corrections and deletion, agent management, local chat marks, design, settings, opening setup and revoking a pairing. Workers share card submission, verification and unlock requests and limited settings changes. A reader can submit a request. None of those grants an owner tap.

The default model has the [leaves rule](../apps/server/src/wire/settings/setting-rows.json). [changeRulesOf](../apps/server/src/wire/settings/setting-definitions.ts) requires typed words even for a narrowing change and adds confirmation for widening or a live reset. [The gate](../apps/server/src/host/settings/settings-gate.ts) rejects speech and worker assignments. Registered agents cannot supply confirmed. A useful improvement is a handoff to the exact setting with the proposed value and reason.

## Proposed edit path and checks

Use the existing draft and send path. Keep typed and forward privileges separate. Bind the original message, chat and replacement to the reviewed card. Derive the original from the source. Show the original and new text with an explicit edit action. Today the quote comes from onMessage, and the [notification](../apps/ios/LifeWire/Sources/LifeWire/Models/DraftReadyNotification.swift) can treat unquoted text as an ordinary send. Exclude ambiguous quick actions. Guard [sendNow](../apps/server/src/host/owner-requests/send-on-his-ask.ts) explicitly according to the decision. Update tool help, rules and clients together.

Prove proposal alone does nothing. Test wrong author, other chat, changed or deleted original, unsupported or expired target, stale approval, revisions, phone-only fields and direct-send authority. Verify approval edits exactly once with no new bubble, retry or fallback on missing confirmation. Preserve normal sends and typed edits. Use synthetic paths for bridge and native messaging. A live external edit requires a specific approved target and text.

## Revision 2 after independent review

- Only an outgoing answer from the paired phone with explicit edit support and the current card version may apply an edit. Reject non-phone owner tokens and older clients. Refuse automatic answers both at sendNow (keep the card) and at the answer writer. Preserve the phone composer's own Send. No quick approval for edits.
- Store the full visible original in quoted, without truncation. Refuse agent proposals when redaction would change it. Include that original in the edit draft digest. Re-read from the same chat immediately before handoff and require identical content and continued eligibility. Check own, live, nonempty text without files or calls and window at both points. Use counts where the source exposes them. Raw SourceEvent lacks counts, so the existing network check remains authoritative. Advertise room limits and return actionable target refusals.
- Compare edit proposals by channel, chat and message, separate from ordinary drafts. Same-target proposals follow existing contest rules. Ignore unrelated chat activity for edits including owner replies. Retain all ordinary send checks.
- Mark edits on the card, quote, action, list, server previews and full notification. Skip new-bubble optimism and quick send. Require a supported phone approval payload, so an unsupported client cannot send even if it displays a generic draft. Check Android rendering and prevent misleading actions. Cover old payload, non-phone, stale target, caption, unrelated chat activity and direct-send cases. Update policy and help with the change.

## Outcome

Revision 2 passed independent review. The paired phone names the approved message alongside the existing card version. Both clients label the action and suppress quick sending. The host checks the original again after asking the archive to catch up. The network remains authoritative and a remote change during handoff is still possible. Synthetic connector and send tests passed locally, including repeat approval, stale text beyond 300 characters, deleted targets and unrelated drafts. No external edit was attempted.
