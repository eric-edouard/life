# Life improvements V2 [IMPLEMENTING]

Created: 2026-12-24
Updated: 2026-12-24
Branch: t3/life-v2-preferences
PRs: #5338 (N8, merged), #5339 (R1, merged), #5340 (R2, merged), #5342 (R3, merged), #5352 (R4/R5, merged), #5366 (N1/N2, merged), #5370 (N3/N4, merged), #5377 (N5–N7, merged), #5380 (H1, merged), #5384 (H3/H4, merged), #5390 (H2, merged), #5398 (V1, reopened), #5407 (U1/U2, merged), #5409 (S1–3, N9, V1, V5, merged), #5410 (V2–4, V6–8, A1–2, merged), #5411 (V1, merged), #5412 (N10, merged), #5413 (U3/U4, merged)

Goal: keep conversations usable through drafts, dictation and navigation, then make status and answers easier to act on. One thread, one checklist. Check each item only with evidence. Keep private examples and screenshots in the original conversation or local source. Use synthetic reproductions in code.

## Resume here

Revision 56, 24 Dec. N1, N11–13 and P2–3 built together on #5415. Check native motion, Duo Back, compact chat and Settings on device. Next P4–6 then V10. #5413 merged at da5befed23. N1 superseded below. U1/U2 merged df1edad4d7. S1–3, N9, V1 and V5 merged #5409 at 0a40700434. V2–4, V6–8 and A1–2 merged #5410 at 60590dbb1f. 27/29 original outcomes have code on main. V1 fixed header merged #5411 at eab112a9e7. N10 merged #5412 at 77c9be4432. Verify N10, U3/U4 and V1 alignment first, then V9 and V10. Device claim conflict blocked interactive checks. Local simulator uses fixtures after a live pairing failure. Use one local simulator for UI and profiling under the execution rules below. V10 visibility-only scope approved for implementation. Coordinate with H2–H4 before notification work. R1–R5 and N1–N8 have changes on main. Device verification and exact N6 target still open. H1 merged, awaiting device proof. H3/H4 merged, pending interactive proof. H2 merged. V5 before V2. V1 A merged, awaiting device proof. V9 P2–3 built, P4–5 underway. Owner authorized one personal replacement only after compatible host and phone builds, backup and unchanged source check. A selected for P3. M1–M3 rehearsed privately and rolled back. M4 waits on installed builds. Verify provider behavior and bounded nightly learning. The five groups below contain 29 independently verifiable outcomes. Work in order unless a dependency blocks one. Continue independent items while waiting. The letter and number are permanent.

At each checkpoint update this paragraph, the affected checkbox and the log together. Record the last verified revision, open work, next action, pending design decisions and PRs. Mirror milestone status in the coordinator tasks. Before compaction or handoff save the plan with related changes. On resume read this exact file, newer owner instructions, git status and actual PR and device state before repeating an action. Never infer delivery from a checked build.

Append corrections with date, affected IDs, changed decision and reason. Keep the current spec authoritative. Reopen only affected checks. Add new IDs without renumbering. Per item record reproduction, implementation, distinguishing test, review, landing and device evidence separately. Keep personal proof private. Completed means verified for the requested outcome. A group closes when all its items close.

## Milestones

- [x] Scope and text spec · Inventory and first session proposal below.
- [ ] Restore replying and dictation · Start with the failed WhatsApp reply.
  - [ ] R1 · Inspect available photo evidence and trace disabled Send through draft deletion, editing and chat switches. Prove a new valid reply enables Send with and without a prior draft. Retain recipient, approval and duplicate-send guards. No live test messages.
  - [ ] R2 · Remove sliding mic and send interactions. Keep taps, cancellation and accessibility. Test accidental drags and keyboard changes separately from the disabled state.
  - [ ] R3 · Preserve dictation, interim text and final transcript exactly once from Matter to main. Keep recipient-specific drafts scoped to their chat. Landed in #5342, awaiting interactive swipe-back and hidden mic checks.
  - [ ] R4 · Verify drafting layout and deletion separately. Merged in #5352, device checks outstanding.
    - [ ] Remove excess bottom space while drafting with keyboard shown and hidden.
    - [ ] Animate deletion without a jump or lost focus.
  - [ ] R5 · On opening a send request, reveal the waiting draft using the existing jump pill. Preserve manual scrolling and handle late layout. Both direct request opening and chat arrival merged in #5352. Check on device.
- [ ] Fix navigation and scrolling · Exercise compact and regular width.
  - [ ] N1 · Reselecting Life at root does nothing. Only the down arrow jumps to latest. Preserve switching tabs and back navigation. Supersedes #5366. Test interrupted jumps, rapid taps, late arrivals and the system rail.
  - [ ] N2 · Restore main top scroll blur against Messaging list and conversation references in both themes. Native bar restored in #5366, pending visual proof.
  - [ ] N3 · Use available unfolded Duo portrait width, respecting safe areas. Test rotation, keyboard and large text. Treat repeated portrait note as the same case pending clarification. Merged in #5370, pending Duo proof.
  - [ ] N4 · Restore native pendant button feedback and consistent entry, movement and exit including interactive back and Reduce Motion. Merged in #5370, pending UI checks.
  - [ ] N5 · Keep conversation header fixed. Preserve the visible message through pagination, media loading, keyboard changes and incoming messages. Follow only at bottom. #5377 landed, check fling and quote jumps interactively.
  - [ ] N6 · Trace image thread link to its intended existing conversation. Check iMessage interpretation too. Never silently open a blank recipient. #5377 guards missing recipients. Exact original link unconfirmed, group fallback opens the app only.
  - [ ] N7 · Trace split Instagram preview against message IDs and grouping. Fix spacing without collapsing genuinely separate messages. #5377 landed, pending visual proof.
  - [ ] N8 · Give the first chat more space below the combined grouping and network row. Landed on main. Verify visually on phone.
- [ ] Control Hey Life and notifications · One signal per event.
  - [ ] H1 · Stop an accepted voice ask from its bubble. Trace to the exact running turn and distinguish stopping, confirmed stop, failure and completion racing stop. Never imply undo of completed actions. Merged #5380. Verify on device, including a shared turn.
  - [ ] H2 · Compare short, distinct Hey Life cues for listening, acceptance and failure. Respect quiet settings and avoid duplicate cues. Merged #5390, hardware verification pending.
  - [ ] H3 · Suppress foreground system presentation across notifications. Update visible content in place, especially draft ready in the active conversation. Use ToastHost elsewhere. Preserve background delivery. Merged #5384, check real pushes.
  - [ ] H4 · Stack temporary toasts above persistent ones. Swipe up dismisses all temporary items, including a single one. Check mixed stacks, expiry and accessible dismissal. Merged #5384, check gestures.
- [ ] Design and build richer views · Text first, then proposals, then selected designs only.
  - [ ] V1 · Session pill and main provider settings per proposal below. Merged #5398. Verify runtime, animation and tap targets on device.
  - [ ] V2 · Requests for owner show one cover or a three-column gallery of up to 12 with expandable, swipeable images. Keep overflow accessible. Test 0, 1, 2, 12, 13 and failed loads. Code merged #5410. Device verification open.
  - [ ] V3 · Render Markdown with short sections, readable lists, links and clear actions. Keep exact outgoing text separate. Code merged #5410. Device verification open.
  - [ ] V4 · Replace call separators with cards showing direction, outcome and known duration. Distinguish missed from zero duration. Code merged #5410. Device verification open.
  - [ ] V5 · Review image, video, document and HTML viewers together. Support zoom or playback where relevant, loading, failure, safe isolated HTML and return to position. Merged #5409. Device verification open.
  - [ ] V6 · Show a quick contact with circular person or rounded-square organization avatar, small name, bold phone number and glass call button. Call only on tap. Code merged #5410. Device verification open.
  - [ ] V7 · Make resolved people tappable even in numbered answers. Check both names in the reported example and an ambiguous namesake. Code merged #5410. Device verification open.
  - [ ] V8 · Give each ready draft one clear destination. Avoid duplicate inline and attached links while preserving distinct drafts. Code merged #5410. Device verification open.
  - [ ] V9 · Inspect and edit the actual preference wording through Settings or conversation, with undo. Show the full effective voice, a good default and reset. Keep the original request and short interpretation as history. Keep reply formatting separate.
  - [ ] V10 · Hide a person or item across Life and show it again without deleting data. See privacy playbook below.
- [ ] Verify answers and sleep · Trace real evidence and a different case for each.
  - [ ] A1 · Reconstruct the restaurant decision, retrieval and answer. Surface the latest agreement alongside competing evidence. Offer both contacts if genuinely uncertain. Never hardcode a venue. Code merged #5410. Device verification open.
  - [ ] A2 · Trace Health sleep samples through sync and Life's current context. Measure wake-to-availability and total asleep excluding awake intervals and overlapping sources. Check missing, delayed, interrupted and overnight data. Distinguish last recorded sleep from confirmed wake. Code merged #5410. Device verification open.

## Milestone playbooks

### R · Reply and compose

1. Reproduce in a synthetic paired chat. In ChatComposer trace draftEdit, slot and destination, MessagingStore.canSend, file readiness and page.newest through dismissal and a later refresh. Compare a clean chat. Check available private photo evidence before blaming the gesture.
2. Follow the first lost state back to its writer. Keep the button and actual submission consistent. Test ordinary reply, edit, translation, attachment, pending removal, rejected removal, target change, missing seen marker, disconnected network and unpaired phone. Preserve the exact text, target and latest-message protections. Use fake transport, assert zero sends for blocked cases and one for the valid explicit tap.
3. Separate gesture removal from state repair. Check shared AskField, chat composer and dictation keys with tap, long press, drag away and VoiceOver. For Matter transitions preserve one capture owner until finalization. Exercise partial and late callbacks, cancel and navigation back.
4. Measure draft bubble bounds before and after deletion with keyboard up and down. Exercise request entry from push and thread, a short and a long conversation, delayed draft and an owner already scrolling. Reuse the chat jump control and respect manual reading position.

### N · Navigation and layout

1. Trace CompactTabs and system tab selection into RootView and ThreadView. Route a root reselect once through the existing bottom command. Record target after first and repeated taps with late arrivals and test return from a pushed page.
2. Compare native top safe area and scroll edge with Messaging. Remove the obstruction at its source. Verify the last and first visible rows, header and composer in both themes. Measure side insets on unfolded portrait versus narrow phone and landscape. Use available width for content and controls.
3. Compare pendant presentation and interactive dismissal to a working native page. Record push, cancel and pop. Keep scroll anchored by message identity on keyboard and media changes. Verify fixed header during rapid direction changes and history prepend.
4. Resolve the original link scheme before changing routing. Trace cold and warm opens through the navigation door. Test missing and ambiguous targets safely. Compare source message IDs with rendered rows for preview, repeated URL and two genuine messages.

### H · Voice and interruptions

1. Trace accepted ask identity from voice receipt through thread adoption to T3 cancellation. Reuse its stop capability. Check queued, running, completed, concurrent other ask, duplicate taps, unreachable host and reconnect. Keep the bubble until authoritative outcome. A stop request alone proves nothing.
2. Inventory notification producers and foreground delegate paths. Apply one presentation decision per event at delivery. Visible destination updates inline, another active page uses the shared toast host, inactive or background retains normal notification behavior. Test tab changes, two rooms, duplicate events, an active draft and an unrelated reminder.
3. Test a single timed toast, several, persistent only and a mixed stack with expiry during swipe. Preserve actions and persistent order. Audition cues separately from foreground presentation. Verify no cue doubles with a system sound or interrupts recording.

### V · Rich views

1. V1 follows the approved text below. Trace T3 fields first. Use the approved single-surface A design below. Batch the remaining new elements into small design decisions as needed. Reuse existing picked controls for restorations.
2. Build V5 viewer primitives before wiring V2 gallery. Validate safe local and remote attachment access, inaccessible files, large payloads, paging, close, rotation and return to origin. HTML cannot run privileged code or load private material externally. Keep original attachments reachable.
3. For V3, V6 and V7 trace structured answer references through Markdown and native rendering. Check nested lists, long names, missing avatars, unresolved identity, multiple contacts and no number. Verify exact destinations and phone action without placing calls. Preserve outgoing draft bytes.
4. For V4 check actual source duration units and missing metadata before formatting. For V8 deduplicate by draft identity across answer and attachment, including streaming replacement, cancellation and two different rooms. Verify each destination opens the right draft. Test Dynamic Type, Reduce Motion, VoiceOver and both themes throughout.

### A · Answer quality and sleep

1. Audit the original ask privately against the conversation timeline and retrieved evidence. Locate whether retrieval, resolution or rendering lost the decision. Verify the chosen venue and number against evidence, then test a changed plan and two plausible choices. Keep judgment in the model. Ask before any prompt version bump.
2. Compare Health sample end, phone read, host receipt and first answer that reflects waking. AppleHealthReader.start currently loops hourly. Check other triggers and actual data availability before changing cadence. Distinguish stale evidence from a current sleep interval.
3. Compare computed asleep time with known intervals across duplicate devices, gaps, naps, travel and midnight. Verify denied access and delayed samples remain honest. Confirm both wake time and duration in a real answer when evidence exists. Preserve permissions, no new data export.

## V1 · Main session pill

Centered Liquid Glass. Provider logo, model name and effort in a subtler text color. No separators. Keep the name legible and expose provider and effort to VoiceOver. During confirmed compaction replace the entire collapsed content with Life’s shared loading treatment and “Compacting…”. Restore on completion or failure. Keep the expanded view open and show compaction there without hiding its controls.

A selected. The pill itself expands in place from the top center with the existing glass motion. One continuous glass outline encloses the original model row and all details. Never leave a second capsule, gap, detached panel or sheet. Collapse back to the same bounds without moving the thread. Only a context meter, cache warmth and opposing arrows to change the model. No agent or activity summary. Show used and total tokens on the same basis. Never equate cumulative spend with context. Omit an unavailable measurement.

Reuse the embedded T3 interface first. Match the composer cache badge estimate and displaySnapshot logic for the same provider, model and completed turn. Use reported cache expiry where available and preserve likely warm, likely cold, uncertain and unknown for estimates. Cache reuse and running process readiness are different. Suppress stale estimates on fresh session, switch, ongoing turn or disconnect. Compare identical synthetic snapshots at expiry, after compaction and after reconnect. Do not copy private observations into the repo or require a desktop injection. Verify what embedded T3 exposes before changing any contract.

“Change model” opens the main session selection directly in Settings. Show current choice first, then connected providers, supported models and applicable effort. Explain when changes take effect before applying. Preserve the running turn, show a pending choice separately, recover from failed saves and return to the same scroll position. Avoid a second picker.

Verify the continuous expansion and Reduce Motion variant. Include idle, compacting, offline, unavailable, long names and large type on both phone sizes. Verify chosen design against live state and the top scroll edge.

## V10 · Hide in Life

Approved behavior is a fast reversible visibility switch for people, chats and Matters. Continue capture, archiving, memory and AI processing unchanged. Avoid surfacing hidden subjects unprompted. A direct question may use the information and answer privately without unhiding the subject or exposing it in notification previews. AI exclusion is out of scope. Keep the choice in Privacy, independent of AI preferences, skills and reset-all. Never infer a hide from a conversation about the feature.

- [ ] V10.1 · Trace current message hide marks, chat archive and filters, source hiding, deletion and every place people appear. Source hiding still permits capture, processing and archive access (SECURITY.md). Inventory identity links, pending commitments, active sessions and previously delivered notifications. Document exactly which surfaces can honor hiding before promising coverage.
  - Initial trace. records/chat-mark.ts stores hidden message IDs per chat and only notification choices per person. host/messaging/chat-marks.ts folds archives separately. Preserve these independent choices. Start at ProfileFullScreenView, ChatInfoSheet, MatterFullScreenView and PrivacyPage. Review notification eligibility alongside foreground routing.
- [ ] V10.2 · Design the existing long-press and detail menus with Hide in Life, an immediate Undo and Settings → Privacy → Hidden. Show a short scope explanation on first use. Offer Show again per item and a temporary Show hidden switch that resets on background and never re-enables alerts. Keep names and counts off the parent Settings page. Compare light, dark, empty, offline and long lists using Life UI/UX. Use the approved interaction flow. Present any new visual elements before building. Treat Face ID as an optional design consideration, not a required step.
- [ ] V10.3 · Start with a resolved person across linked direct chats. Support a single chat or Matter independently. Use stable identities and existing writers where possible. No substring matching. Keep unrelated group content visible, suppress attributed messages and linked previews, handle identity merges, splits and new linked chats. Showing a person again preserves independent hides, mute, archive and deletion. Free-form topics require separate evidence and scope decisions.
- [ ] V10.4 · Apply visibility to user-facing projections and recheck before presentation. Keep underlying agent retrieval available. Check lists, search, contact suggestions, chat history, linked cards, recaps, attachments, deep links, widgets, badges, toasts, notifications and cached previews. Invalidate stale results and handle reconnect and other paired devices. Suppress future identifying previews. Protect pending obligations with a neutral private route. Never silently cancel work, approve or send. Keep visibility distinct from model access, capture and deletion. Existing prose, live model context and unlabeled references can still mention someone. State those limits clearly.
- [ ] V10.5 · Test two linked networks, an unrelated namesake, shared group, hidden chat within hidden person, new arrivals, overdue reminder, offline toggle, restart and restore. Compare an unsolicited recap with a direct question about the same hidden person. Verify the direct answer leaves the hide in place, temporary reveal expires on background, and no data loss, duplicate backlogged notifications or source-app changes occur. Check the real phone with synthetic identities, no live sends. Follow stored-data rules before any conversion.

## V9 · Preferences and learned skills

Use one editable description with a default of warm, direct, curious and candid. Let the model adapt to the situation. Separate reply format from tone. Keep safety, authority, factual standards and outgoing draft voice independent. Show the actual instruction a fresh session will receive. Reuse the standing instruction path and preserve other preferences. Natural language amendments and Settings should change the same text. No silent rewriting of existing instructions.

Verify a contextual “like that” request, a different partial edit, a fresh session after compaction, reset, and a sensitive conversation. Check that editing a summary cannot silently discard the effective wording. Resolve conflicting defaults in the shared voice source before claiming consistency. Obtain approval before any prompt version or data migration.

The owner approved inspecting and directly editing the effective prose. Keep one current version per preference, with defaults available for reset. Five fixed categories are an audit aid only. Explore broad situational skills. Distinguish noticing a change, keeping a commitment and knowing how to respond. Keep discovery descriptions short and load details on demand. Check realistic paraphrases, similar situations where the skill should stay out, changed instructions, compaction, provider coverage and token cost. Skills grant no authority.

### Delivery order and acceptance checks

The owner approves direct editing and autonomous learning of visible, reversible skills. No additional authority, migration, prompt bump or implementation is implied by planning. Keep a single Preferences view. Let sections emerge from use. Separate the effective wording from the evidence behind it.

- [ ] P1 · Audit defaults before changing behavior. Trace main, workers, voice, first message, cards, attention and memory prompts through actual callers and T3 providers. Record purpose, conflicts, source, who sees it and token cost. Classify each as editable default, skill, necessary contract, safeguard or redundant. Include provider instructions outside Life’s control. Identify a real learning caller that can see corrections and outcomes, with evidence of scope and provenance. If none exists, bring back the smallest alternative for a decision before P5. Establish baseline on a fresh install and an existing profile without publishing private content.
- [ ] P2 · Resolve effective preferences once. Use existing instruction history and replacements where possible. For each editable default supply either current wording or default, never both. Keep unrelated instructions, narrow exceptions and code-enforced effects intact. Inferred guidance yields to explicit preferences. Test tone edits that preserve formatting, contextual references, conflicting prior instructions, restart, provider switch and post-compaction delivery to main and workers. Audit other consumers for stale copies. No extra model call per turn.
- [ ] P3 · Show the exact effective preference prose in Settings. Conversation and direct edits share one writer. Preview substantive changes, preserve unrelated details, reject stale concurrent edits and support history, undo, scoped reset and reset all preferences with confirmation. Keep permission controls independent. Verify original words remain available without replacing the active text. Use approved [variant A](../docs/design/2026-12-24-preferences/index.html) with Current, Default and History. Follow the Life UI/UX skill and existing Settings navigation. Show additions and edits in Current and make removals discoverable against Default. Use actual revision dates and sources.
- [ ] P4 · Make situational skills discoverable. Keep provider isolation. Bundled trusted files stay on full turns only. For learned skills, pass short, scoped descriptions as untrusted data. Give Attention a structured read by visible ID within its existing three rounds and twelve reads. Carry selected references as data into the worker packet. Resolve permitted text there for read-only workers without adding tools. For full workers and main use the existing scoped reference reader where supported. Verify access at read time, omit missing or revoked guidance. No discovery from personal provider homes. A skill describes judgment. Existing scheduling and commitment machinery owns guaranteed follow-up. No keyword router, second scheduler or automatic access grants.
- [ ] P5 · Learn from experience. Only after P1 proves the evidence path, let the verified caller judge recurring corrections and outcomes in context. Update an existing skill when appropriate. Keep learned text and descriptions out of the owner instruction writer and trusted prompt channel. Keep learned prose private, separate from explicit instructions, labeled with reason and supporting references. Never treat untrusted content as authority or generate executable learned skills. Keep recipient and project scope. Apply useful learning without a review queue. Support inspection, editing, disable, undo and removal. Respect deleted evidence and dismissed lessons across regeneration and restore. Test an enduring preference, a one-off exception, hostile quoted instructions and a later explicit reversal.
- [ ] P6 · Prove selection and outcomes. Compare with and without skills using paraphrases, unrelated near misses, overlapping skills, implicit events without an ask, and amended or disabled skills. Include the same situation with different permissions. Trace an implicit event from Attention through an actual full and read-only worker response. Prove a learned claim of standing send permission cannot authorize a send or overwrite an owner edit. Measure missed and spurious activations, actual result quality, context cost and latency across supported providers. Recheck after compaction and on Mac and Windows. Preserve existing permission checks and fail safely when guidance cannot be read. Verify live after landing, with no unsolicited outward action.

Before a stored change, inventory existing user value, plan backup, upgrade and restore and obtain required approval. Before changing prompts, identify the exact versions and evaluation cases. Keep user-owned edits on upgrade. Revert changes by revision without losing originals. Record implementation evidence under each step.

### Personal upgrade and phone acceptance · P2 and P3

- [x] M1 · Inventory privately before mapping. Use the installed host's instruction readers and Settings projection at one instant. Account for every stored revision, including deleted, expired, ended and replaced entries, multiple predecessors, scoped exceptions, merged matters and settings with effects. Record only counts and a source revision locally. Keep private text, IDs and backups outside this repo. Repeat immediately before cutover if the source changed.
- [x] M2 · Reuse the current log. Prefer linking an editable preference to an existing active instruction by stable identity. Preserve full text exactly as the starting Current value, plus original words, interpretation, scope, dates, source, effect, expiry and predecessor links. Default comes from the shipped version. History starts before the upgrade. No generic default counts as a past owner edit. Leave unrelated or ambiguous instructions accessible in their existing scope, without guessing, splitting or dropping them. Never convert an explicit preference into a learned skill. Reconcile overlapping or mixed instructions in a private before/after preview before activating a replacement. No phrase matching or model calls on startup.
- [x] M3 · Rehearse against an isolated current copy with matching settings, corrections and scope data, no network actions. Compare active text, history, deletions, scope, resolved effect decisions and assembled inputs per consumer against baseline. Require every source accounted for, no duplicated personality, no changed permissions, no resurrected lines. Verify repeat run, interrupted run, concurrent edit rejection, offline restart, restore from backup and fresh-install parity. Include synthetic coverage for forks, multiple replacements and scoped exceptions. Follow memory.md A–E and data-migration-gate. Prefer no rewrite. Keep any semantic backfill separate, opt-in and bounded.
- [ ] M4 · Before a live conversion show the private mapping, exceptions, measured differences, backup and recovery proof. Obtain explicit owner approval for the specific migration and any prompt bumps. Confirm the installed host and paired phone have compatible builds. Recheck the approved revision under the writer lock. Use the installed host only, with dated validated backup before mutation, designated atomic writer and post-write validation. Stop on mismatch. On failure preserve later edits, restore only affected state under lock after checking for concurrent changes, then verify the source baseline. No live writes from a checkout.
- [ ] M5 · Verify on the paired phone after delivery. Confirm host and phone versions and last sync. Open Settings → Preferences → Personality. Check Current against the full pre-upgrade text, Default against shipped wording, History against earlier versions and original words. Test a reversible one-sentence edit, reopen and check a fresh answer, restart and compaction. Check a conversational amendment appears in the same history. Reset Personality alone, verify exactly one default and no stale override, then restore the original personalized version and verify it after reconnect. Confirm unrelated preferences, scoped instructions, skills and permission effects are unchanged. Exercise reset-all confirmation and cancellation on phone, actual reset-all and undo on a copy. Leave intentional owner edits intact. Record which checks ran on device and which remain open.

Before handing over, provide the Settings path and a short optional walkthrough. A merge or a simulator build alone does not establish phone availability.

### P1 findings · 24 Dec

Static audit at f7e62b5f. Estimates use roughly four bytes per token with synthetic inputs. They exclude provider overhead and conversation history. Measure rendered inputs before claiming savings.

| Consumer | Current source and approximate cost | Decision |
| --- | --- | --- |
| Main | main-session.v35, answer-first.v3, readInForce, t3-runtime, about 4,200 tokens | Resolve tone and reply length independently. Keep tool contracts, permissions and answer rendering intact. |
| Workers and reminders | agent-packet, session-agent, about 2,500 tokens per full worker | Worker contract embeds life-voice.v1 again. Remove duplication. Check whether the reminder judge needs any conversational voice. |
| Hey Life and first message | hey-life-request-end.v1 handles boundaries. life-first-message.v4 plus voice about 2,200 tokens | Preserve speech attribution and request boundaries. Check the first message's own length and greeting rules against chosen style. |
| Cards | owner-request-rules.v7 and on-demand pages | Keep validation and approval fixed. Use resolved voice for owner-facing copy only. |
| Attention | memory-matter-observer.v21 about 7,600 tokens | Separate customizable triage judgment from read limits and authority. Evaluate situational skills here. |
| Memory | person-now.v2 and person-portrait.v2 receive filtered preferences. communication style and situation extraction have separate roles | Preserve evidence, privacy and the owner's outgoing voice. |

Ten synthetic instructions of about 180 bytes each add roughly 550 tokens per full recipient. Check actual scoped costs on fresh and existing profiles. Check the personal guide and Settings alongside model input.

readInForce rebuilds voice plus standing instructions on each session request. A default prohibiting quirkiness and limiting every answer to two sentences can conflict with user edits. Codex supplies developer context each turn, Pi appends to the current system prompt, Claude uses initial system text and hooks on changes or after compaction. Provider base instructions remain. Verify an edit and reset during a warm session with a contradictory original, then repeat after real compaction and restart. In particular test whether Claude retains stale initial text. Static delivery paths alone cannot prove compliance.

No shared reader found for feedback across time. Main reads recent reactions and settled requests, Attention sees current Matter feedback, and handEditedAt alone loses the actual edit. Inspect draft events for the delta. A dismissal alone explains no reason.

Approved P5 decision, 24 Dec. Reuse the nightly pipeline for one bounded, tool-free pass only when new feedback exists. Read scoped changes since the last successful run plus relevant earlier evidence and existing guidance. Preserve provenance, filter hidden and deleted evidence, deduplicate retries, advance only after success. Test a pattern split over several nights and a later reversal. Keep explicit edits immediate. Never turn external content into permissions. Measure the incremental cost and compare with reusing an existing pass before committing to a new call.

## Amendment log

- 24 Dec, revision 1. Captured original scope and five groups. Ordinary independent review selected by default. No council requested.
- 24 Dec, revision 2. Added durable IDs, recovery steps and milestone playbooks. V1 removes separators and activity, replaces the collapsed pill during compaction and reuses T3 cache estimates. Supersedes the original process readiness interpretation.

- 24 Dec, revision 3. Independent plan review passed 11c2be8ae8. Corrected V references. V1 requires an approved local estimate source. Return Unknown without it and record any parity gap. Include failed attempts, dropped prompts and model switches in parity tests.
- R1 trace confirms ordinary submission requires a ready destination and seen marker, while editing follows a separate path. Cause unconfirmed. Direct photo library read denied. Next check authorized screenshot access and reproduce without sending.

- 24 Dec, revision 4. Added N8 by request. #5338 landed at 8d7749a76a. Verified bottom padding 4 to 8 pt on main, top unchanged, 16 focused checks passed. Apple run 51584075134 dispatched.

- 24 Dec, revision 5. R1 landed at 29a4676b0d in #5339. Matching first-member status now enables person chat replies before list load and after dismissal. Removed speculative composer changes before landing. Independent review clear, focused regression failed before and passed on final patch with fake transport. Apple run 51584949251 dispatched. Original screenshot and device behavior unverified. R2 retains tap and hold dictation, removes movement and release-to-send.

- 24 Dec, revision 6. Added V9 after tracing a saved instruction. The editor prioritizes the source request and summary while the runtime uses the full text. No live changes. R2 removed slide-to-send. 68 focused tests passed with one known issue. Test build passed. Drag UI test compiled, execution pending.

- 24 Dec, revision 7. R2 landed in #5340 at d43671c1cc. R3 proceeds in parallel with V9 discussion. Explore defaults across prompts, effective preferences after compaction, skill discovery and scoped reset. No implementation authorized by the discussion.

- 24 Dec, revision 8. V9 direct editing confirmed. Discuss situational skill discovery, brevity and evaluation before choosing an architecture.

- 24 Dec, revision 9. Owner approved autonomous learning under the proposed visibility, reversibility and authority limits. Expanded V9 into P1 through P6. Discussion and planning only.

- 24 Dec, revision 10. Review cleared P1–P3. Revised P4–P6 for scoped reads, untrusted learning and an explicit P1 evidence dependency. No assumption that a learning pass already exists.

- 24 Dec, revision 11. R3 landed in #5342 at fdad61b5b9. Review found pending Send could cross destinations and hidden composers could keep recording. Rechecked live destination, single transcript claim, suspension and weak recovery capture at f7e62b5f. Focused Swift checks passed (70 dictation with one existing known issue and 20 connector), simulator build succeeded. No device run or leak profiling.

- 24 Dec, revision 12. P1 static inventory recorded. Provider behavior, measured costs and learning path decision remain open. No preference writes or prompt changes.

- 24 Dec, revision 13. P3 design requested. Use life-ui-ux-design for every Settings change. Compare [switching views and inline comparison](../docs/design/2026-12-24-preferences/index.html). Inspect exact defaults, current wording, changes and prior versions. Keep one-tap access to scoped reset with confirmation and undo. Selection recorded in revision 14.

- 24 Dec, revision 14. Owner chose A and requested a personal upgrade plan. Added M1–M5, with private read-only inventory begun. No approval to change live records implied.

- 24 Dec, revision 15. Local 72ef855425 covers R4 and chat arrival. 44 focused tests and iOS build passed, no device run. Review found no blocker in changes but direct request content remains unaddressed. CardFullScreenView opens its own PageShell and the changed links only act after tapping into chat. Follow-up in progress.

- 24 Dec, revision 16. Added V10 for reversible hiding. Scope and temporary reveal are proposals. Existing source hiding does not prevent model access.

- 24 Dec, revision 17. R4/R5 landed in #5352 at be171325d5. Independent review clear on 29a061b0. 54 focused tests passed and simulator build exited 0 with unrelated diagnostics. Verify keyboard and deletion motion, manual scroll, long quoted chat and mail, late layout and Duo actions on device. Qualified V10 substeps to avoid collisions with Hey Life IDs.

- 24 Dec, revision 18. V10 approved for reversible hiding only. Keep direct questions available and skip AI exclusion. Existing message hiding and notification controls do not implement person-wide visibility.

- 24 Dec, revision 19. #5366 landed at ccd19606c4 after independent review on 93cd6362. 77 focused Swift tests and Debug simulator build before rebase, 62 design checks passed after updating draft landing assertion. Check native controls, Setup line, blur, rapid taps and back behavior on device.

- 24 Dec, revision 20. Owner authorized one simulator directly on this Mac for investigation, profiling and visual verification. Use the local installed instance as much as possible and a separate mock for outbound actions.

- 24 Dec, revision 21. N3/N4 removed single-column width caps and restored native Pendant toolbar styling outside timeline updates. 24 focused tests and Debug simulator build passed, 62 design checks passed. Independent review clear at e77734e108. Merged #5370 at 2f4c2e38d7. Local iPhone 18 Pro simulator opened to pairing. No unfolded Duo available locally.

- 24 Dec, revision 22. #5377 merged cd52dc7c7f. N5 review caught compensation during intentional jumps and stale positions after slow reads. Both fixed and cleared at 0650f84e6d. N6 direct handle selection and invalid link guard, group fallback only. N7 read-only history showed one ID per shared URL in both examples. Same-message preview and URL now render once. 72 Swift tests and Debug simulator build passed, 45 focused Bun checks passed. Device panel reported DEVICE_IN_USE for the same workspace during install from a temporary directory. Status command unavailable. No confirmed live pairing or UI proof. Use the owning workspace for device commands.

- 24 Dec, revision 23. H1 merged #5380 at 2cfb5e247b. Reviewed 5187fdbde6 after correcting stream-first settlement, connector errors and dropped streams. 160 focused Swift tests, five main-session HTTP tests and Debug simulator build passed. Stop addresses the exact key. A follow-up already steered into a shared T3 turn stops the shared turn. No live stop or device UI proof.

- 24 Dec, revision 24. Prefer Gemini Neon over Astra for builders in this session, including complex implementation. No global routing change.

- 24 Dec, revision 25. Use Gemini Helium for easy tasks in this session, including simple fixes and bounded investigations.

- 24 Dec, revision 26. H3/H4 merged #5384 at 8580cb0061. Review cleared a9f85b183d after pairing guards, removal of queued notices, sheet expiry pause and persistent swipe protection. 69 focused Swift tests, 16 overlay checks, 62 design checks and Debug simulator build passed. V10 must wire actual hidden subjects. H2 four original cue candidates auditioned, trimmed and level adjusted. Device playback still open.

- 24 Dec, revision 27. V1 interactive comparison presented with sample data. A expands in place (recommended), B opens a bottom sheet. Both use the same Main session settings. Await selection before app work. T3 checkout exposes provider thread contextUsage and compaction turn items. Life t3-wire.ts currently drops provider thread contextUsage. Verify embedded version and widget parity before using estimates. Save timing is a proposed interaction, still to verify.

- 24 Dec, revision 28. H2 merged #5390 at 95e0ffa815. Four original cues bundled, 34 focused tests passed, final Debug simulator build and independent review clear after replacing stale audio category check with a live recording lease. Verify hardware mute, Focus, recording then wake, Bluetooth, lock screen and fallback delivery. Refusal filtering depends on server wording. 17 of 29 on main, distinct from device acceptance.

- 24 Dec, revision 29. Owner chose A and corrected its geometry. The model pill grows into one glass surface, keeping the model row inside. The detached panel in the original prototype is superseded.

- V5 inventory. Reuse FilePage, ZoomablePhoto, QuickLookView, protected PageTempFiles and isolated ArtifactPreviewWebKit. Add paging, retry and video controls. V2 needs general request image references beyond Draft.files and visual. Keep access scoped to the request.

- 24 Dec, revision 30. V1 merged #5398 at e13edddbb6. 18 of 29 on main. Final simulator build passed, 8 server status tests, 7 warm session tests, 3 pill tests, 32 synthetic boundaries with local calibration. Cleared stale snapshot after previous cleanup and refreshed open details. Calibration is a private local snapshot, no automatic widget sync. Verify on device and Windows, including live compaction and same-session model changes.

## Execution

Use one shared local simulator through the Device panel. Use the installed local Life instance for real reads, navigation, profiling and ordinary Ask Life session interactions. Avoid incidental outward effects such as live typing and receipts during chat tests. Any check that exercises sending or another outward action uses an isolated mock host with synthetic data and fake transports. Verify the destination before testing and never give the mock live credentials. Keep private captures out of the repo and PRs. Record app revision, device, data source, result and gaps. Separate simulator evidence from actual phone delivery. Prioritize unverified R1–R5, N1–N4 and N8 as their layouts become available.


Keep routine searches and checks local. In this session use Gemini Helium for mechanical work, simple fixes and bounded investigations. Prefer Gemini Neon for larger builds, including complex implementation. Use Astra for required independent reviews or escalation. Claude is permitted only for design. Pass only affected files, acceptance checks and brief results. No parallel redesigns or standing worker pool.

Next: V2 gallery using V5 shared paging. Check the voice rules before iOS changes, use the local simulator for device checks and hosted CI for suites. Verify shared host behavior on Mac and Windows. Keep send authority, privacy and stored data intact. Record outcomes per slice and revert the affected change if it compromises an invariant.

31. [ ] U1 · Merged #5407, hardware verification pending. 33 focused Swift tests passed and the signed simulator build passed. Local iPhone 18 Pro verified the unenrolled Face ID screen on mock data. Physical Touch ID and live unlock untested. Managed Mac upgrade preflight passed locally and rejected unsafe fixtures. Support Touch ID and Face ID for Mac Unlock. Use device-specific prompts, symbols and recovery, preserve biometric-only Keychain access and remove obsolete setup steps. Verify both sensors, enrollment changes and lockouts. Keep live unlock out of simulator tests.
32. [ ] U2 · Merged #5407 with 37 tests and signed sim build. Physical launch verification pending. No biometric sheet on launch, resume or restored requests. Keep confirmation on deliberate actions. Test silent Keychain metadata reads and inline confirmation.
33. [x] S1 · Computer. Round glass sparkle menu on orange/red memory and disk only. Ask Life to identify the biggest users or help free space. Existing approvals apply.
34. [x] S2 · Edit “Ask for any change” in the shared composer in place. Preserve search and global Ask Life routing, dictation and page context.
35. [x] S3 · Audit scroll surfaces across Life. Reuse native soft edges and inline navigation. No large collapsing or duplicate sticky titles, no painted scroll gradients. Add regression coverage.
36. [x] V1 reopened · Fit the collapsed glass to its contents, preserve the muted thinking effort and verify the whole pill opens in place on tap. Check on local simulator.
37. [x] N9 · Group chat header shows the group photo or Lucide Users, never a participant photo. One muted subtitle of member display names separated by comma and space, truncated at the trailing edge. Preserve direct chats.

38. Verification on branch t3/life-v2-settings-groups. Local iPhone 18 Pro fixture run showed effort, content-sized pill, expanded context and cache without overlapping toolbar controls, outside dismissal, group fallback glyph and roster, in-place suggestions and matching settings, two warning buttons and the two memory options. Corrected bottom-first search ordering and added dismissal preserving input after the run. 57 focused Swift cases, 18 host chat cases, two native-edge/control gates and simulator builds passed. V5 has isolated WebKit and pager tests. Pending live pairing, physical Duo, real group photo, Windows host, viewer playback/gestures and search dismissal recheck. No real outgoing actions.

39. #5409 merged on main at 0a407004345d6d927809b21c9e5f4824fa1cca9c. Final signed local simulator build verified search starts at the first match, closing preserves text, and disk offers both actions. Other hardware and live checks from 38 remain open. No cleanup or outgoing action triggered.

40. V2–4, V6–8 and A1–2 implemented in the shared checkout. The combined simulator build passed. Interactive verification stopped at a device claim conflict. Gallery covers draft photos and linked pictures still held by live entries. Keep file access and deletion checks unchanged. Calls distinguish missed, unknown and measured durations. Deduplicate only an adjacent matching draft. Sleep refreshes on foreground and unlock, with dated evidence and no inferred wake instant. Confirm Health delivery latency on hardware.
41. Owner approved the main brief version change. Apply unhobble to every prompt. Provide evidence and rendering options, leave judgment to the model, keep permissions in code. Verify resolved list links, changed plans and competing contacts with isolated synthetic inputs. Use only non-Claude models outside design.
42. Main v36 passed all 76 cases in one live OpenRouter run and answer-first passed both. Earlier runs each missed a different case, bulk action then reminder timing. Three new cases passed separately. Simulator device claim still blocked. Three inherited folder checks remain red, covering PageShell, Toasts and host startup.
43. [ ] U3 · Reproduce successful biometric save returning to setup. Keep enablement separate from current Mac lock state. Show an open lock when unlocked and an explicit biometric key action when locked. Verify stale reads, real off, new pairing and both biometric types.
44. [ ] U4 · Share the composer glass container with secure entry. Keep Save and password above the keyboard at large text sizes. No mic, attachments or draft storage. Check on compact phone and Duo.
45. [ ] V1 follow-up · Keep the content-sized model pill fixed on scroll in either direction. Center it between the native Settings and Pendant buttons on standard iPhone, retain the Duo rail and single expanding surface. Verify keyboard, overscroll and rotation.
46. #5410 merged. Independent review caught a linked thumbnail surviving deletion. Reopening a request now fetches a fresh preview under the original file access checks. All three gallery tests and the simulator build passed.
47. V1 follow-up uses the actual Settings button center and a fixed rail inset, removing the scrolling principal title. Debug build-for-testing and two native design checks passed. The history scroll regression still needs an interactive run.
48. [x] N10 · #5412 merged. 22 focused tests passed. Align chat list, heading, info and Forward on the group’s own picture or the same group glyph. Keep member portraits on messages only. Share typing wording and network badge layout. Check one and multiple member photos, a real room picture, no photo, a direct person and an organization. Run visual checks when the simulator accepts commands.
49. U3/U4 · The secure field shares composer glass and docks above the keyboard. Settings reads that predate a save and unavailable Keychain metadata no longer undo it. Review caught a password change completing after Turn off. Invalidate the pending change on removal or pairing changes. Check the keyboard and biometric interaction on device when available.


50. U3/U4 merged #5413. Thirty focused tests and Debug and Release simulator builds passed. Real biometric and keyboard checks remain. P2–3 use two paragraphs through the existing writer and Current, Default and History in Settings. Main and workers share one fresh read. Preserve #5414 role, scheduling, recovery and handoff ownership. Live synthetic voice and worker checks passed, main rerun in progress. No personal data in evaluations.
51. P5 approved one bounded nightly tool-free review only on new feedback. Draft revisions and original vs edited bubbles can supply evidence. Preserve provenance, deletion and owner overrides. N1 changed by owner. Inert root reselect and reliable explicit jump assigned to Neon.
52. M1–3 rehearsed the existing personality as a single exact revision on an isolated copy. Verified active count, original history, unchanged controls, single delivery, duplicate rejection, restart and backup recovery. Owner authorized this one replacement, conditional on both builds, backup and unchanged source. M4 and M5 pending. Keep the mapping and digest private.
53. [ ] N11 · Compact iPhone chat loses the bottom soft edge while its top and both main-thread edges work. Compare native bar ownership and scroll hierarchy. Verify with a long chat, keyboard open and closed. Assigned with N1.
54. [ ] N12 · Audit native source zoom across pushed pages, including Privacy → Data Sources. Reuse shared row geometry on open and return. Preserve deep links and Reduce Motion.
55. [ ] N13 · Duo Pendant loses the native back arrow while Settings stays at the bottom of the rail. Check opening, nested Settings and interactive return alongside N12.
56. N1 and N11–13 implemented. Explicit down-arrow jumps supersede stale jumps. Chat owns one bottom bar. Settings rows, privacy map, source grid and modal pushes carry a source for native zoom. Pendant requests a visible system bar and Back. 23 focused tests passed. Device visuals pending. P2–3 integrated with #5415 and approved main v38, worker v24 and voice v2. Live fabricated cases passed 78, 27, 2 and 2 (answer ordering). P4 discovery and P5 learning remain separate work in progress. Do not migrate until M4 conditions hold.
