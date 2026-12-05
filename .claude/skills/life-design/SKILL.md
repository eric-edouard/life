---
name: life-design
description: >
  Life's current design brief for anything a person sees: app UI, A2UI blocks, cards, notifications, and mail.
  Read before designing or implementing UI.
---

# Designing for Life

## Principles

- Private memory, not a dashboard: handle everything possible quietly; spoon-feed only what needs him or he asks for (`docs/product.md`).
- Clear at a glance: what is this about, and what is asked of me? Judgment over navigation; silence means handled.
- Ask first with the exact content before sends, spending, or irreversible acts (`.claude/rules/acts-and-sends.md`, `SECURITY.md`).
- Newest explicit pick wins within scope; never re-ask settled picks. Label gaps picked/not built; decision history lives in `docs/design/philosophy.md`.

## Compose from the A2UI v1.0 catalog

- Compose live UI from fixed Swift-rendered A2UI v1.0 primitives in `apps/voice/apps/ios/Kit/Sources/LifeConnector/Resources/life-catalog.json` (`Card`, `Row`, `Column`, `List`, `Divider`, `Tabs`, `Text`, `Icon`, `Image`, `Badge`, `Face`, `Progress`, `Button`, `CheckBox`, `ChoicePicker`, `TextField`).
- Semantic tokens only (`role`, `gap`, `tone`, `variant`) — never raw font sizes, pixel paddings, hex colours, or draft/send surfaces (`apps/server/src/records/design-catalog.test.ts`).
- Reuse existing primitives first; only add a new custom Swift leaf to `LifeA2UICatalog` when a reusable primitive cannot be composed.
- Live component templates live in `apps/voice/apps/ios/Kit/Sources/LifeConnector/Resources/design-catalog.json` (served from `<state>/design/`) and preview directly in the iPhone app's Component Gallery. The legacy HTML library in `docs/design/system/` is archived for history only.

## Look, chrome, and motion

- Life brand wins: pure black dark theme and light theme (both count), cream (`fg`), Apple SF Pro for legible reading/UI text (`<= 19 pt`) with DM Sans (variable `opsz` + `wght`, true italics) for large display headlines (`>= 24 pt`), quiet fills, spacious layout (`assets/brand/tokens.css`, `docs/brand.md`).
- **Hard zero-borders rule:** no `.stroke` borders, outlines, hairlines, or drop shadows on cards, option rows, previews, or viewfinders (only the draft's dashed outline and the edge glow are exceptions).
- **Airy, floaty chrome:** native iOS Liquid Glass for floating controls (ask pill, top bar, back circle) and `.safeAreaBar(edge: .bottom)` + `.scrollEdgeEffectStyle(.soft, for: .vertical)` so footers float over full-bleed blurred scroll edges — never opaque bottom bars slicing scrolled content.
- **Radical simplicity in motion:** beauty comes from simplicity, never layered rings/gradients/discs. Guided multi-step flows stay on one continuous stage (exit cleanly to invisible before next step enters; never overlap fade-out/fade-in); allow tapping confirmed states to advance early.
- **Calm semantic colour:** `flag` (needs you), `ai` (agent/guess), `ok` (calm sage green, restrained to the confirmed control/checkmark — never flooding glow + hero + button together). Always match app icons (`Glyph(.mic)` for microphone, vector `LifeLMark` for Life's menu bar icon).
- Keep Dynamic Type, accessible 44 pt tap targets, generous pill horizontal padding (always wider than vertical), and Reduce Motion (cross-fade instead of travel).

## Core UX and copy

- Opening screen: clean Welcome on >5 min return — greeting ("Hi", no name) + compact text-first tappable list (`ChatLinkRow`, bold title, no underline, its chevron inline after the last word; no preview) in up to three parts, each with Life's line and at most 3 rows plus a muted "Show N more" pill on the left under them: what waits on him now, Life's questions, what looks done (empty parts left out; "Nothing's waiting on you" when all are); hide scrollbars on guided onboarding screens.
- Chat layout & full-screen views: right-aligned subtle bubble for owner messages, left-aligned plain Markdown (no bubble) for Life. Main chat keeps one round Liquid Glass Pendant button; Settings is a native row inside the Pendant's full-screen `NavigationStack` (native `Button(role: .close)` on the Duo's rail); never inject utility settings turns into chat. Never unfold full Ask cards inside chat: tapping any Ask, Matter, or Person link opens a full-screen `ZoomPageShell` directly inside `RootView`'s chat `ZStack` (`InChatOverlayStack`) with 120fps GPU `.thinMaterial` progressive backdrop blur, centered zoom (scroll offset kept on close), and horizontal swipe-to-dismiss (zero safe-area clipping) — keeping `NavigationStack` at the root for iPhone Duo's native vertical rail; the one Liquid Glass button morphs into the 24 pt `<` Back (`GlassEffectContainer` + `.glassEffectID` on regular iPhones; one stable in-place `ToolbarItem` on the Duo). One persistent context-aware `AskField` floats in `RootView`'s `.safeAreaBar(edge: .bottom)` across Chat, Ask, Matter, and Profile (covered only by Pendant/Settings modals), routing draft hand-edits in place and returning to main chat when asking about an overlay. Ask actions sit inline directly below the draft/card (Option A), showing live send progress (`Sending…` / `Confirming…` → calm sage `✓ Sent` / `✓ Done`) and auto-returning to the previous screen after 2 seconds; failures preserve exact server reasons, never auto-dismiss, and block accidental re-send when uncertain (`May have gone`). An Ask on a matter links straight into its full-screen Matter view (`MatterFullScreenView`: ending, who moves next, current draft, wait & next check, coding progress, conversation, steps, cited evidence; who moves next and closing the whole matter live there only). A your move ask is titled by its step; its Mark as done ends that step alone. A long press on Life's words selects in place; dynamic things get native context menus, never a send; Life's reaction sits on his bubble's corner. Push notifications launch straight into `AskFullScreenView` with zero flash of chat and zero keyboard autofocus; dragging anywhere on even a short thread dismisses the keyboard interactively.
- Direct, zero-fluff copy: never use em dashes (`—`) or en dashes (`–`) in user-facing UI text; control line breaks intentionally on centered titles/captions so words never dangle awkwardly; be explicit that Life on Mac lives in the menu bar.
- Two or three useful follow-ups only under latest answer; no rotating empty-field suggestions.
- Semantic blocks only: `document`, `items`, `phrase`, `pictures`, `place`, `question`, `settings`, `table`, `which_person`.
- Cards: question or verb-first title, what/why/consequence, one full-width primary action, equal secondary pills, ≤3-word button labels, sentence case, never show agent/model/system names.
- Drafts and sends stay native Swift (`DraftBlock`): exact displayed text, named chat, sent only on his outgoing-option tap.
- Verify UI changes live on Simulator or device in both light and dark themes; stop any on-device automation runner (e.g. `@swmansion/argent` / `agent-device`) when done; never commit personal data or live screenshots to the repo.
- Review UI/design changes with the owner before building; when proposing A/B/C design variants, make real structural differences (never alignment-only tweaks).

## Lookup

| Need | Paths and symbols |
|---|---|
| A2UI catalog & templates | `apps/voice/apps/ios/Kit/Sources/LifeConnector/Resources/life-catalog.json`, `apps/voice/apps/ios/Kit/Sources/LifeConnector/Resources/design-catalog.json`, `apps/server/src/records/design-catalog.ts` → `DesignCatalog`, `DesignSystem/Blocks/CatalogComponent.swift` |
| Brand & Swift tokens | `assets/brand/tokens.css`, `docs/brand.md`, `apps/voice/apps/ios/Shared/Palette.swift`, `apps/voice/apps/ios/Shared/Metrics.swift` |
| Answer blocks | `apps/server/src/records/answer-blocks.ts` → `BLOCKS`, `Thread/BlockViews.swift` |
| Conversation shell & field | `Thread/ThreadView.swift`, `Field/AskField.swift`, `Field/SendFlight.swift`, `Root/OutsideThread.swift` |
| Cards, drafts & rules | `apps/server/src/memory/card-request.ts` → `Ask`, `DesignSystem/DraftBlock.swift`, `.claude/rules/acts-and-sends.md` |
