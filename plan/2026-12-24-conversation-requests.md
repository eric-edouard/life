# Requests in conversation

24 Dec 2026 · Design and implementation plan · [Master plan D1–D6](2026-12-24-life-improvements-v2.md#one-draft-three-levels-of-detail--approved-24-dec) · [Everyday actions and Rich UI](../docs/design/2026-12-24-conversation-core.html)

**A person should be able to finish the decision where Life raises it.** Keep the full request for evidence, complexity and consequences. Let people jump directly to the real conversation, file or private control. Life owns the follow-through.

## Zero inbox is Life’s responsibility

The success case is a day when Life quietly kept commitments moving and the owner only needed to make the decisions nobody else could make. The count is diagnostic. Never drive it down by discarding unresolved obligations. A request is one temporary way to advance work. Its retirement can leave the underlying Matter open.

### Three ways Life can act

| Judgment | Experience | What changes the decision |
| --- | --- | --- |
| Work quietly | Investigate, check evidence, prepare or resolve within current authority. No interruption and no filler in the transcript. | Is anyone already taking care of it? Can Life finish it? Is waiting likely to produce a better answer? |
| Speak | Start a distinct conversational turn in Life’s normal voice. Say what happened, why it matters now and what is ready. Make the smallest useful decision possible right there. | Does the owner have information, taste or authority that would move this forward? A useful finding can also stand alone with no ask. |
| Interrupt | Bring the same decision to the phone with the consequence of waiting. Open at the relevant action. | Will waiting for the next natural conversation materially reduce the value? Respect explicit settings, visibility and interruption rules. |

These choices are independent of how much UI the answer needs. A full travel comparison can wait quietly. A one-line question can be urgent. A request becoming open does not itself justify speaking. A request appearing in the thread does not itself justify sending a push.

Build on the existing selective Attention work (#4745), interruption preferences (#4752), first-message awareness (#4918), distributed requests (#5013) and push levels (#5022). Preserve the removal of the forced briefing (#4025). Reuse the reason the agent already has. Check what survives projection before changing authoring. Do not commission a second writer to paraphrase a request.

### Three end-to-end stories to prove first

1. **Someone else may have it covered.** An unrelated answer ends. A group is arranging dinner. Life checks the actual question, later clarification and who has taken responsibility. While an organizer is gathering replies, wait. If the owner alone knows the guest count, surface a reply with the complete draft. The owner adds a high chair conversationally. The organizer then confirms the guest count. Withdraw that wording and alert. Ask about the chair only if still needed. If both are covered, settle quietly and keep the history. See the timeline in the earlier study, example 31.
2. **The owner redirects the work.** Recommend a route with its decisive trade-off. “Plane” changes the choice. “Shorter and cheaper” revises the comparison in place. Keep the full artifact available for inspection. After private payment entry return to the exact terms for any required authorization. If a challenge becomes unnecessary, clear the interrupt and invalidate the challenge. Never treat navigating back as proof.
3. **Stopping and remembering are different.** “Drop it” stops the attempted purchase. A later receipt can merit a factual update because it suggests money moved. Check first. Never restart the purchase, repeat the challenge or imply an unverified outcome. A consequential correction should be visible even when the owner dismissed an earlier appearance.

### What gets built in parallel

- **Conversation and design.** Start with the independent arrival and one real actionable draft. Follow with compact choices, then catch-up. The same component expands into more context. Keep the earlier scenarios as regression cases.
- **Judgment and follow-through.** Start at the same time. Trace a resolved, partially resolved and still-actionable request from evidence through Attention, the responsible worker, the current request, thread and notification. For each failure identify whether evidence was missing, judgment was wrong, an action was unavailable or the client showed an obsolete projection. Fix the earliest faulty step. Use existing worker lifecycle and wake events. Never add polling in the main conversation.

Before changing behavior, privately classify the pending set by actual responsibility, evidence, remaining decision and consequence of delay. Compare the next projection against that audit. Include quiet and overdue work. Never publish personal samples or close the live backlog as a side effect of testing.

## Intelligence first · next implementation priority

Pause new component exploration. Start with D5 before extending the inline surfaces. Use the existing Attention observer, Matter worker and delivery decisions. Evaluate what each actually received before changing prompts. Keep the model free to infer relevance and responsibility. Code owns identity, freshness, privacy, permissions and exact effects.

### Follow one decision from evidence to outcome

1. **Who owns the next move?** Start with the triggering exchange. In a group, recover the original ask, the named addressee, reply target, nearby responses and clarifications when needed. Separate someone else's task, an opportunity to help and a commitment the owner actually made. A useful fact can be found quietly. Creating a personal obligation demands evidence. Check existing work and any standing direction before taking responsibility.
   Test the scope of a standing instruction with the sender held constant. “Handle requests this person makes of me” depends on who was asked. Compare a direct ask, a named third party, an ambiguous follow-up and a later explicit handoff. Verify that useful quiet research remains possible without assigning the owner a reply. Include the same evidence supporting both a reply and a substantive task.
2. **What is still missing?** Compare each part of the ask with what others actually answered. Reconsider the inferred goal when stronger evidence arrives, even if a worker has already started. Inspect overlapping reply and substantive Matters together. One decision can advance several goals. Preserve independently meaningful outcomes. No blanket merging by message, person or time.
3. **Is the decision ready?** Bring the smallest complete decision when the owner can change the outcome. Include the relevant work product and uncertainty. Verify that the owner can access it in the target surface. A private worker result cannot stand in for delivery. If the handoff fails, repair it or explain the missing piece before asking for dependent approval.
4. **Why now?** Use consequences, time left, whether someone is already acting, the owner's current activity and preferences. Decide independently whether to work quietly, raise this in conversation or interrupt. Give one reason for resurfacing. A new poll, worker retry, open state or elapsed interval alone adds no value. Reuse an existing turn when answering the owner's question. Keep unprompted updates distinct.
5. **What happens next?** On relevant evidence, a promised check, a return from Later or a deadline, re-evaluate the remaining need. Withdraw stale proposals through their authorized owner, preserving open obligations and manual edits. Keep genuinely useful late choices reachable. Silence cannot authorize action. Respect Stop even when a queued event exists. Keep historical work without a current worker visible for deliberate review through the existing conversation. No invented worker ownership, automatic resurrection or bulk cleanup.

### Engineering evidence and first tests

- Trace the original source through Matter discovery, packet, decision, delivery and later evidence. Compare available evidence with what the observer actually received. Check whether each failure needs better context, judgment, a missing tool or a corrected display. Avoid adding a second model pass to grade every decision.
- Check **submitted-request-state** and **submitted-request-windows** together. A deadline can lapse for the asker while the owner can still answer. **what-waits** counts eligible open questions outside Later. Test eligibility separately from what deserves attention. Protect later answers and surviving obligations.
- Trace **owner-request-assignment-reads**, **wake-rule**, **packet-records** and **owner-request-asks**. Distinguish unassigned history, stopped work, unconsumed events, failed attempts, deliberate waits and completed checks. Verify actual event consumption and outcomes before blaming a prompt. Reuse existing recovery for active work. Historical cleanup requires a separate decision.
- Compare **owner-request-push** and **life-thread** with the iOS projection. A silent delivery, an unknown push level and a decision genuinely worth mentioning have different meanings. Avoid deriving relevance from notification volume. Verify the same decision remains addressable in context without recurring alerts.
- Run paired synthetic cases through the real observer and worker paths. Vary only the addressee, who volunteered, whether a follow-up clarified or reassigned, whether a later answer covered all or part, and whether waiting has a real cost. Include an explicit request to help someone else, an unanswered high-stakes deadline, a stopped worker, and a revised document with an unavailable preview. Check helpful interventions missed as well as unnecessary ones. Repeat after subsequent evidence and a second read. Expect no duplicate outward action, unsupported obligation, stale approval or repeated unchanged interruption. Record the earliest divergence, not just the final wording.

### How we know judgment improved

1. **Establish the baseline before changing behavior.** Sample open and settled requests, successful quiet work and conversations that never produced a request. Include missed opportunities the owner later handled manually. Keep private examples local. Record what was knowable at each point, the useful outcome, who had authority and when help would still have mattered. Keep ambiguous cases separate. A manual action alone does not prove a missed opportunity.
2. **Replay a sequence, one event at a time.** Extend the existing Matter evaluation and replay scoring. The current group fixtures distinguish two single messages. Start with a standing instruction, an ask addressed to a third party, a partial answer and a clarification in a later batch. Branch to explicit reassignment and full resolution. Hide later evidence until it arrives. Trace the same decision through observer, worker, visible request and notification. Allow multiple good actions. Score the outcome independently of wording.
3. **Isolate the cause.** Compare current behavior with the same model given the missing context or tool result alone. Where it already had both, test the smallest change to the decision guidance. Where it chose correctly, fix execution or delivery. Record the model, cost, elapsed time and number of calls. Repeat uncertain cases and reserve different unseen examples for verification.
4. **Report both kinds of error.** Show counts and denominators for useful help before the opportunity closed, missed opportunities, unnecessary interruptions, decisions missing required evidence, stale requests after decisive evidence and duplicate approaches. Separately report incorrect closures, unauthorized actions and stale approvals. Require zero of those safety failures. Reject a quieter result that loses useful help. Inspect disagreements individually and never optimize for a smaller badge.
5. **Verify on real outcomes.** Test writes and outward actions only in isolation. After landing, inspect live decisions read-only, including a different domain from the motivating example. Reuse corrections and confirmed outcomes as evidence. Silence, a dismissed notification or time spent reading cannot establish a preference. Feed repeatable failures back as synthetic cases. No new review queue for the owner.

## Keep the native set small

Start with ordinary language. Use the existing native control when a familiar action benefits from consistent behavior. Let agents design the explanation with Rich UI when the best presentation depends on the subject. Combine these freely within one turn. These six examples guide implementation and do not limit the agent’s vocabulary.

| Everyday interaction | Reuse | Keep out of the native catalog |
| --- | --- | --- |
| Draft | The same message or mail draft, edit, revise, exact approval and status across surfaces | Separate templates by network, purpose or reply type |
| Choice | Existing question for conversational selections, including several picks. Bound request options for consequential decisions | New controls for every kind of booking, preference or comparison |
| Link | Ordinary inline link, existing preview for a destination worth highlighting | A custom tile per website or service |
| Place | Preserve the complete existing PlaceAnswer and PlaceBlock preview, installed Maps app choices and Copy address. Add a useful arrival detail in surrounding prose only | Venue, restaurant and pickup variants |
| Payment | Existing need rows, round glass copy buttons and bank shortcut in one compact group | Bank-specific layouts or a simulated banking flow |
| Files | Inline images and document thumbnails with the shared full-screen viewer and native Share | Custom approval pages per file type or industry |

Payment example. Keep the payee visible for verification. Copy the normalized account number, numeric amount and permitted reference independently. Reuse NeedRows, CopyButton and BankAppCard. Today Thai accounts and PromptPay route to K PLUS, IBAN and SWIFT to Revolut. Omit unsupported shortcuts. Opening an app neither prefills a transfer nor proves payment. Preserve warnings, QR checks and mismatches.

### Inspect the work before deciding

When the decision depends on a deliverable, show the current work next to the question. Lead with what changed. Label the changed side, page or version. Keep unchanged files within reach. If options have different artwork, show which preview belongs to each. Open the tapped file in FilePage at the right index, then return to the same decision. Never force a full-screen visit. Rich UI can explain differences. Only the actual file or a preview derived from it represents the work.

1. Fix the handoff first. A worker can keep a picture and include it in a work result while request validation looks for an archived file. Give the worker a supported way to attach kept images and PDFs directly when submitting or revising. Return a clear result identifying attached files and any failures. A worker reply alone cannot establish that the owner saw a file.
2. Reuse private storage and the existing viewer. Bind authorized files to the request revision at submission, including the selected variant where relevant. Check ownership, type, availability and deletion before display or sharing. Keep live references through cleanup. A pasted hash or arbitrary path grants no access. Preserve the unheld-picture refusal. Keep review files separate from outbound attachments.
3. Replace the previous decision when the work changes. Reject stale taps against a different version or changed bytes. If a required proof fails, offer retry or a correction and keep the affected approval unavailable. Let agents judge what needs showing. Ordinary choices need no files. Never infer consent from opening, sharing or discussing a file.
4. Test an amended two-sided design and a revised multi-page agreement on an isolated host. Verify both arrive without asking again, including after a worker finishes and storage cleanup runs. Check cross-device stale actions, deleted or unauthorized files, offline retry, variants and an unrelated file-free choice. Mock every external action.

**Prune by responsibility.** Leave bespoke comparisons, itineraries, timelines, plans, progress illustrations and other one-off explanations to prose, the existing visual block or an artifact. Put real actions outside generated content. Reuse the existing native file viewer, contacts, settings, identity picker, private sign-in, device checks and permission flows when needed. Those are capabilities the app already owns. They need no separate proactive template.

Before adding a component, show the recurring action or platform behavior that prose, Rich UI and current controls cannot provide. Audit overlapping renderers using real frequency and actual consumers. Consolidate pure presentation duplicates first. Preserve action semantics, fallback text, accessibility, privacy and approval checks. Retire a wire block only after proving replacements for every consumer. No new agent routing taxonomy or prompt rules.

## Decisions and open design work

Approved direction from the [original study](../docs/design/2026-12-24-one-draft.html) — one shared draft, three depths, a subtle independent arrival, quick decisions in place, denser groups on demand. No inbox tab, scheduled catch-up turn, mandatory detour or bulk approval. The new layouts and labels are proposals. Review the new elements before building them.

The old experience made sense for a queue. In the thread a bare link can read as a source for the previous answer. Keep links for references inside an answer. Give an independent approach its own accessible heading, a hairline on either side of **From Life**, the time and one sentence explaining what changed. A response to an explicit question stays in its turn. Show each request once per appearance, even if it is also linked from evidence.

### How far to go

1. **Say it.** Give the recommendation or outcome first. A useful update with nothing to decide needs no request. Quietly reconcile routine changes. Every decision names the remaining uncertainty or consequence.
2. **Decide here.** Show the useful options and keep normal typing and dictation available for steering. “Cheaper and a day shorter” refines a comparison. “The train” chooses an option. A bare “yes” with two plausible targets needs clarification. An ordinary reply never grants a new capability.
3. **Inspect here.** Expand the complete draft, a plan, evidence, recent messages or a compact comparison in place. Use established semantic blocks and native components. If an option requires a note, person or person or name, collect it through the existing input or picker and preserve the option identity.
4. **Open the relevant surface.** Details opens the full request. The recipient opens the real chat when available. Media opens the shared viewer at the tapped index. A complex deliverable opens its private artifact. Preserve the thread anchor, unsent input and selected item on return. No chain of obligatory pages.
5. **Hand off privately.** Sign-in, administrator approval, private credentials and bank challenges use their dedicated controls. Never collect sensitive input in chat. Return with verified status. A successful sign-in proves access only.

### How much to show

- **One** short answer or exact draft is actionable immediately. A long draft expands in place before approval. Show the real destination, channel, all outgoing parts, quoted target, files, changes, warnings and required checks. A preview, unresolved recipient or partial payload cannot authorize a send.
- **Two** short independent decisions may both fit. Give each its own question and actions. One long decision can take priority while the other folds. Avoid a combined Yes.
- **Several** related decisions share a concise introduction. Promote what changes an outcome now. Each remaining row names the decision and decisive fact, expands to the same component, and settles in place. Offer “What needs me?” through ordinary conversation. Make every open item reachable on request, including deferred work if asked. Preserve position as counts change. Counts follow reconciliation.
- Life judges importance, relevance and timing from evidence. Density depends on length, available space, urgency and relatedness. No count threshold, timer or extra agent call per render. Keep visual order stable while someone reads. At the bottom follow new content, otherwise use the existing jump affordance.

## Lifecycle and delivery

Before approaching, reconcile the latest conversation, work by others, owner edits, competing versions, timing, standing preferences and actual evidence of completion. If another participant answered, check what the answer covered. Withdraw a redundant draft, retain unresolved steps and avoid celebrating a routine withdrawal. A passed date or silence alone proves nothing. Respect the existing onSilence policy. A stopped action stays stopped. A changed price, destination or terms invalidates the old decision.

| Owner intent | Result | Return condition |
| --- | --- | --- |
| Dismiss appearance | Quiet it with Undo, leave work open | Meaningful new evidence or requested review |
| Later | Preserve the stated return time | Recheck then, quietly retire if resolved |
| No reply needed | Decline this reply | Separate remaining obligations survive |
| Done or Drop | Show exactly which step or matter will close | Only the bound option can settle it |
| Stop | Stop the addressed work, preserve confirmed results | No automatic retry |
| Edit or redirect | Keep the owner's changes and invalidate obsolete controls | Present the current revision for review |

A standing direction to start work immediately leaves notification timing to Life. Preserve explicit requests to interrupt (#5490). Use existing delivery levels and user quiet settings. Update a visible destination inline, use at most one foreground notice elsewhere, and send a background notification only when the interruption is warranted. Open the decision itself when tapped. Refresh before accepting any action. Suppress stale, hidden and duplicate previews, clear delivered notices on withdrawal or resolution and recompute badges from the same visible work. Swiping away a system notification alone never closes a task. Preserve notification privacy, pairing and device authorization.

### Dismiss one appearance

Dismiss quiets an independent “From Life” arrival on this phone. Offer Undo for five seconds. Keep the decision accessible when the owner asks for it, follows a link or opens the conversation. Leave the underlying work, notification preferences and approval state untouched.

The same draft can acquire new evidence without changing its approval version. Compare the decision and the evidence shown to the owner, including context, quoted statements, subsequent events and required details. A changed destination or new evidence can bring the decision back. Refreshes, relative times and cosmetic changes cannot. Keep the approval version separate and use it unchanged when acting. Keep dismissal state local to the pairing and store no evidence text on disk.

Verify with a dismissed draft, an unchanged refresh, a context-only update, a replacement draft and an explicit review. Undo must never revive superseded controls. Switching pairings must never carry a dismissal across.

## Implementation and exit tests

Begin with step 5 and the intelligence cases above. Continue steps 1–2 against the resulting decisions. Step 6 depends on reconciled work and reusable controls. Apply step 7 throughout.

1. **Stabilize the destination (D1, D6).** Keep the shared outgoing layout, bubble sizing and controls. Verify the shallower PageShell on a physical Release build with a visual, waiting draft and repeated pushes. Original crash lacks attributed frames. Track recurrence separately. Baseline screenshots of the same synthetic draft on compact request and chat show matching bubbles. Full thread parity is still open.
2. **Ship one vertical slice (D2, D3).** In ThreadView replace the standalone request ItemRow with an independent arrival using existing request identity. Reuse DraftCard, DraftView, DraftAnswerBar, existing edit state and actual action handlers. Factor shared pieces out of CardFullScreenView only as needed. Preserve normal inline links. Test one draft, two revisions, a grouped reference and a notification for the same ref. Assert one active decision, no detour for a complete draft, optional evidence and direct chat navigation.
3. **Reuse existing actions (D2, D3).** Implement the six interactions above through composition. Keep rare workflows in their existing destinations. Reuse RequestCard, AskLook, AskActionsSection, existing needs, pickers and private routes. Derive controls from current group, options, roles, takes, closure scope, checks and cardVersion. No new request store or parallel action protocol. Exercise all ten groups and twelve needs through the existing ask coverage gate and synthetic wire fixtures. Include single, multi-select, note, nested confirm, voice, file, plan, repair, payment and unknown inputs. Test the same responses via accessible controls.
4. **Connect conversational replies.** Trace existing main-session context and answer handling before adding fields. Keep ref, version and selected option with each answer. Interpret natural language only where the current contract permits it. Clarify ambiguity. Reject stale taps even across devices. Preserve every existing send guard, permission, check and authenticated surface. Verify refusals, changes during approval, repeated taps, partial sends, pending delivery, offline return and retry of reads. Mock every outgoing action. Require at most one submission and no silent retries.
5. **Reconcile delivery (D5).** Reuse existing Attention, Matter and worker decisions, open-request projection, owner-request push, notification extension and foreground router. Test fully and partially answered conversations, a past deadline with real work left, replacement, stop, deferred return, hidden subjects and stale notifications. Audit existing backlog read-only before any cleanup. No migration or blanket dismissal in this plan.
6. **Compose catch-up (D4).** #5489 uses the same views in a catch-up and in consecutive independent arrivals. Verify the layout on both screen widths after reconciliation. Test zero, one, two, many, mixed urgency and related drafts, including grouping a large backlog with no invisible items or duplicate approvals. Record taps to decision, duplicate interruptions and resurfacing without new evidence on synthetic replays. Target zero mandatory navigation for a complete simple decision.
7. **Verify and land each slice (D6).** Compare light and dark, compact and Duo, Dynamic Type, VoiceOver, Reduce Motion, keyboard, native soft edges and zoom, scroll restoration and deep links. Confirm host semantics on macOS and Windows and cover other consuming clients if any wire shape changes. Use real reads for relevance and a mocked instance for outgoing actions. Keep personal proof local. Record review, landing and physical evidence separately in the master plan.

No prompt change, new scheduler, persistence change or expanded send authority is assumed. If the measured gap needs a prompt version or migration, follow its approval process separately.

## Regression coverage only

The [earlier study](../docs/design/2026-12-24-request-interactions.html) documents combinations to exercise, not a component backlog. Use the existing ask coverage gate for all ten groups and twelve need types. Keep tests for blocked sends, partial results, replacements, guessed identities, mismatched payment evidence, private handoffs and unknown inputs.
