---
name: life-design
description: >
  Life's current design brief for anything a person sees: screens, components, answers, cards, notifications, mail,
  prototypes and app UI. Read before design or implementation in Swift or HTML.
---

# Designing for Life

## Intent and authority

- Private memory, not dashboard: do everything possible; spoon-feed only what needs him or he asks for (`docs/product.md`, rules).
- At a glance: what is this about, what is asked of me? Design for a 70-year-old new to iPhone (`docs/design/philosophy.md`, 22–26 Nov).
- Judgment over navigation; hidden is reachable by asking. Empty is fine; silence means handled (`docs/product.md`).
- Product, privacy and act constraints always apply (`docs/product.md`, `SECURITY.md`, `.claude/rules/acts-and-sends.md`).
- Ask first with the exact thing for sends, spending or irreversible acts (`docs/product.md`, rule 3).
- Newest explicit pick wins within scope; never ask again. This is the current brief; `docs/design/philosophy.md` is decision history (30 Nov).
- Library/schema = actual; picked scene = target. Label gaps picked/not built (`docs/design/README.md`, Sync).
- Look up only what is needed (`docs/design/sources-of-truth.md`); history is optional.

Use the [thirteen selected phone scenes](../../../docs/design/2026-12-01-picked-scenes/README.md) for ask cards and the field, halo controls, backup, connection, diagnostics, onboarding, pendant, profile, settings rows, answer blocks, shared components and thread items. Each scene names the approved layout and behavior (1 Dec).

## Compose from the library

- Compose fixed components with schema-valid data; no agent-generated UI (`docs/design/system/index.js`, 28 Nov decision).
- Reuse/extend first; propose a missing general part and data shape, marked "new component" (28/30 Nov decisions).
- Swap examples (photo cleanup/party invites); if it breaks, it is bespoke (`docs/design/2026-11-28-mini-projects/index.html`).
- New pages compose library parts: no raw colours/class overrides; from 1 Dec one layout-only style block, ≤20 lines; legacy caps only decrease (`scripts/design-html.test.ts`).
- Mirror Swift: `docs/design/system/<Folder>/<Type>.js` matches `Lifelog/<Folder>/<Type>.swift`; export via `system/index.js` (`scripts/design-html.test.ts`).
- No Swift counterpart yet: list in `newComponents` with planned folder; new top-level non-private Swift View needs its library counterpart first (`scripts/design-html.test.ts`).
- `docs/design/not-designed-yet.json` is legacy debt: only shrink it, never exempt a new view (`scripts/design-html.test.ts`).
- Register shown kinds: scene, part or explicit left-out reason; unbuilt = planned (`docs/design/shown-kinds.json`, `scripts/design-components.test.ts`).
- Checks prove structure, coverage, token discipline; not visual/behavioral parity (`scripts/design-html.test.ts`, `scripts/design-components.test.ts`).

## One continuous thread

- Continuous thread: no tab bar, drawer, multiple chats, model picker, regenerate or details screen (`philosophy.md`, 23/30 Nov).
- Only `OutsideThread`'s named cases may cover it: pendant (Pair/Replace), confirmation, glow, network sign-in, iOS share/Files/camera; a new case needs his yes (`scripts/thread-covers.test.ts`).
- Settings/profile/connection/diagnostics/backup/pair/reachability are turns. Local commands work offline; all real settings in one turn; face tap plays name then profile (`2026-11-29-into-the-chat/index.html`).
- One threaded conversation. His words sit in a trailing bubble and Life answers at the leading edge. Show earlier brings back a day at a time.
- Body and owner messages are 17 pt regular with 6 pt between lines. H1 shares the greeting at 64 pt semibold, H2 is 32 pt semibold, and H3 and deeper are 24 pt semibold, secondary text 15 pt and captions 13 pt. Keep Dynamic Type and the floating Liquid Glass ask pill (1 Dec pick).
- Leave 12 pt between paragraphs, 6 between list items, 24 above headings and 8 below. Leave 40 pt between speakers and 48 between turns.
- Send shows his words at the bottom. Follow the answer until its beginning reaches the top, including on open. Manual scrolling pauses following until his next send.
- Life-started turn: why, then card. Left-aligned headline answers (`2026-11-28-turn-by-turn-v3/index.html`).
- Words create turns (typed/spoken, word pill, quick-edit); choices update in place (Yes, Send, person, note/name in ask, rating) (29/30 Nov decisions).
- Decision follow-up under item; away answer updates original, short outcome at bottom. No follow-up for Skip, Later, rating, already answered (`philosophy.md`, 29/30 Nov).
- Opening (launch/after five minutes): big "Hi" + first name, all broken things, ≤3 blocking asks plus rest pill (`docs/product.md`, rule 7; 29 Nov pick).
- Fixed count/pendant: iPhone left/right; Duo both right, every posture. Field bottom, answers above (`philosophy.md`, 28 Nov).
- Count instantly opens full list; pendant page has Pause. Neither needs model (`ThreadTurns`, `OutsideThread`).
- Type/hold mic; dictation inks in, no timer. Busy field editable; Stop only when working and empty (`Field/AskField.swift`).
- Two or three useful follow-ups only under latest answer; no rotating empty-field suggestions (30 Nov pick).
- Tell Life on opened item only: worded pill, cream armed; joined bar/field, placeholder names item. New turn "About <title>: …"; processing in the thread like any send (`2026-11-30-tell-life-about-this-v2.html`, join B).
- Phone setup: thread list, per-row Allow; Why? expands in place; microphone during setup, explain both iOS location asks (`2026-11-29-setup-permissions/index.html`).

## Answers and questions

- Every ask: heard, then answer/card/failure. No spoken replies; Hey Life notification replaced by answer (`docs/product.md`, rule 10; 27 Nov pick).
- Direct headline, relevant blocks; act then amount. One vertical day timeline, then decisions (`MAIN_BRIEF`, 28 Nov pick).
- Message question: answer, chat, ready draft. "Tell …": straight to draft (`2026-11-28-turn-by-turn-v3/index.html`).
- Semantic blocks only: `document`, `items`, `phrase`, `pictures`, `place`, `question`, `settings`, `table`, `which_person`. No generated HTML, styling payloads or Markdown tables (`BLOCKS`, `MAIN_BRIEF`).
- Blocks specify content, not appearance; self-contained, schema checked. Extend block/items ref first (`answer-blocks.ts`, block-choice cases).
- Place: full-width Maps tile; person disambiguation: face tiles (`PlaceBlock`, `WhichPersonBlock`, 29 Nov pick).
- Questions not counted/notified; equal pills (likelier right), factual option cards, value pills, faces or words. Freely leave (`QuestionBlock`, 23/24 Nov decisions).
- One quiet work line (verb/object), no trace. Whole answer replaces it; slow/offline/failure states, failed read leads with known facts (`StepsLine`, real flow).
- Unsupported wire state = proposal; timings samples, not promises (`main-session-wire.ts`, real flow).

## Items, cards and arrivals

- One decision: what/why/consequence; verb-first title, who/when, no duplicate facts/matter. Show the thing (`Ask`, `CARD_SELF_CHECK`).
- One recommended act, full-width cream; alternatives equal pills. Side-by-side Later left, pick right. Active/selected controls may also fill (28/30 Nov).
- Typed body per kind: payment amount/payee/IBAN/reference/bank action, fix, draft, event, call, options. Useful silence consequence, plan, sources, suggestions (`KINDS`, `AskCard`).
- Bare vertical rows, no container/hairlines; single item dark card. Title then what/when; due date coral today/tonight only (`ItemRow`, 26/29 Nov).
- Rows unfold in place, multiple open; controls on open items. Folded Later only outside-Life tasks, newest list. Swiped cards parked (23/29 Nov decisions).
- Copies share live state. Settled stays, no Reopen; stale/replaced fades with why, earlier draft stays (`ItemRow`, state grid).
- Closing check: matter name, why done, question (`philosophy.md`, 26 Nov).
- Arrive when free; why line, no banner, down pill if scrolled up. Notification: ask, draft, ≤2 answers (main/Later); no success notification (`docs/product.md`, 23 Nov).
- Opened notification shows ask; late reply links original (23/26 Nov decisions).
- Actionable fixes first, real steps; notice: problem/meaning/since, no count/tap. No all-well line (`docs/product.md`, 25/30 Nov).
- Queue supported actions offline, recheck before replay; truthful failures/drops/uncertainty. Long work: milestone ring and estimate, no spinner (`docs/tasks.md`, 26 Nov).
- Nightly mail: all rows, no "+N more", no ending check (`.claude/rules/surfaces.md`).

## Drafts, consent and feedback

- One chat, `DraftBlock`: person/group picture (initials fallback), name, app, arrow opens chat. Relevant messages, unrelated count, max height, scroll starts latest (28/30 Nov).
- App sent colour, dashed until sent; room capabilities only (reply/mention/reaction/file). One open draft per chat; edits before send (`ChatTakes`, `draft.ts`).
- Hold overlapping chat asks; no Send before recipient resolved (`draft-contest.ts`, acts and sends).
- Send exact displayed draft, named chat, owner's outgoing-option tap only. No inferred consent/silence/additions/auto-retry (`.claude/rules/acts-and-sends.md`).
- Definite failure reopens for new tap; uncertain stays answered. Stale chat cannot send; batches show all drafts, no Undo (same contract).
- Cancel during actual short hold; confirmed delete-for-everyone only on capable chat. No universal Undo/duration promise (30 Nov pick).
- Tap: busy → actual result/error on control. Already answered: no act. Stalled returns with why (`ItemRow`, 23/26 Nov).
- Rating is feedback not consent; no closing line or trapped step (`philosophy.md`, 26/29 Nov).

## Look, words and motion

- Life brand wins: pure black dark theme and a light theme (both count), cream, Manrope, quiet fills, spacious. Values from `assets/brand/tokens.css`; `docs/brand.md` explains meanings.
- Token type scale/radii/spacing; size and weight, not decoration (`docs/brand.md#the-values`).
- No borders, hairlines, gradients or decorative shadows; exceptions: dashed draft and optional edge. Status colours `flag`/`ai`/`ok` (needs him/guess/success); Life's pick blue. Exceptions: app colours, faces, aura (`docs/brand.md`).
- Icon/number first, accessible labels. Destination words (Maps, Open app) when clarifying; answers, confirms, quick edits, Later, Tell Life, Allow/Why? approved; icons elsewhere (30 Nov).
- Question first, sentence case, button outcome ≤3 words. No agent/model/system names, duplicate labels or useless numbers; "you" except greeting (`docs/brand.md`).
- Circular faces, picture else initials; generated profile/matter overviews (`philosophy.md`, 26/30 Nov).
- Mic starts voice; moving bars only during speech. Recorded voice read-along, no waveform/duration (`docs/brand.md`, 23 Nov).
- Animate continuity, measure before unfolding; Reduce Motion cross-fade. Only edge, pendant, redraft ink, thinking shimmer animate themselves (`docs/brand.md`, 26/30 Nov).
- Glow off by default, on in demos; distinct idle/speaking/working/unreachable. Pendant coral only when needs him (`Edge/AuraKnobs.swift`, `EdgeView`, 28 Nov).

## Deliver and verify

- Dated repo-only designs, cataloged; shared designs/screenshots use made-up data (`.claude/rules/surfaces.md`, `AGENTS.md`).
- Fresh-eyes screenshot review of changed cards: swap content, clipping, contrast, labels, touch targets, safe areas, motion, Duo postures (`philosophy.md`, 26/27 Nov; `docs/brand.md`).
- Design checks pass. Implementation done = ran on real Life; valid blocks, screenshot versus latest pick (`.claude/rules/surfaces.md`).
- Live proof: real ask through main session; no `block.miss` or `block.trim` for checked ask; PR links screenshots (`.claude/rules/surfaces.md`).
- Checklist: current pick, schema, library first, registered states, supported acts, visual proof; label unbuilt/unverified (surface and design checks).

## Lookup (only the part needed)

Paths below are repo-relative; Swift views are under `apps/lifelog/apps/ios/Lifelog/`.

| Need | Symbols and paths |
|---|---|
| Product, names, policy | `docs/product.md`, `docs/glossary.md`, `SECURITY.md`, `.claude/rules/acts-and-sends.md` |
| What the phone draws | `apps/server/src/records/design-catalog.ts`, `apps/lifelog/apps/ios/Kit/Sources/LifeConnector/Resources/design-catalog.json`, `Lifelog/DesignSystem/Blocks/` |
| Library and brand | `docs/design/system/index.js`, `docs/design/system/system.css`, `assets/brand/tokens.css`, `docs/brand.md` |
| Answers | `apps/server/src/records/answer-blocks.ts` → `BLOCKS`; `apps/server/src/desk/main-session.ts` → `MAIN_BRIEF`, `BLOCK_GUIDE`; `Thread/BlockViews.swift` |
| Cards | `apps/server/src/memory/card-request.ts` → `Ask`, `Option`, `PlanStep`, `CARD`, `CARD_SELF_CHECK`; `apps/server/src/memory/needs.ts` → `KINDS`; `apps/server/src/memory/life-checks.ts` → `CheckKind`; `apps/server/src/memory/checks.ts` → `BUILDERS` |
| Draft/chat | `apps/server/src/memory/draft.ts` → `MessageDraft`, `StoredDraft`, `isBatchOf`; `apps/server/src/sources/contract.ts` → `ChatTakes`; `DesignSystem/DraftBlock.swift` |
| Turns, Duo, field | `apps/lifelog/apps/ios/Kit/Sources/LifeConnector/Thread/ThreadTurns.swift`; `Thread/ThreadView.swift`, `Field/AskField.swift`, `DesignSystem/AskComponents.swift`; `docs/design/2026-11-28-turn-by-turn-v3/shell.js` |
| Motion and edge | `docs/brand.md#motion`, `Edge/EdgeView.swift`, `Edge/AuraKnobs.swift`, `Root/OutsideThread.swift`; Glow in designs app |
| Flow and timing | `apps/server/src/records/main-session-wire.ts`, `docs/design/2026-11-28-turn-by-turn-v3/2026-11-28-real-flow.md` |
| Decisions, scenes | `docs/design/README.md`, `docs/design/shown-kinds.json`, `docs/design/philosophy.md` |
