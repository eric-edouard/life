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

- Compose live UI from fixed Swift-rendered A2UI v1.0 primitives in `apps/lifelog/apps/ios/Kit/Sources/LifeConnector/Resources/life-catalog.json` (`Card`, `Row`, `Column`, `List`, `Divider`, `Tabs`, `Text`, `Icon`, `Image`, `Badge`, `Face`, `Progress`, `Button`, `CheckBox`, `ChoicePicker`, `TextField`).
- Semantic tokens only (`role`, `gap`, `tone`, `variant`) — never raw font sizes, pixel paddings, hex colours, or draft/send surfaces (`apps/server/src/records/design-catalog.test.ts`).
- Reuse existing primitives first; only add a new custom Swift leaf to `LifeA2UICatalog` when a reusable primitive cannot be composed.
- Live component templates live in `apps/lifelog/apps/ios/Kit/Sources/LifeConnector/Resources/design-catalog.json` (served from `<state>/design/`) and preview directly in the iPhone app's Component Gallery. The legacy HTML library in `docs/design/system/` is archived for history only.

## Look, chrome, and motion

- Life brand wins: pure black dark theme and light theme (both count), cream (`fg`), Manrope, quiet fills, spacious layout (`assets/brand/tokens.css`, `docs/brand.md`).
- No decorative borders, hairlines, or drop shadows; native iOS Liquid Glass for floating chrome (ask pill, top controls) and native `.soft` scroll edges.
- Colour always means something: `flag` (needs you), `ai` (agent/guess), `ok` (done).
- Keep Dynamic Type, accessible 44 pt tap targets, and Reduce Motion (cross-fade instead of travel).

## Core UX and copy

- Opening screen: greeting + broken items + ≤3 blocking asks plus a pill for the rest.
- Two or three useful follow-ups only under latest answer; no rotating empty-field suggestions.
- Semantic blocks only: `document`, `items`, `phrase`, `pictures`, `place`, `question`, `settings`, `table`, `which_person`.
- Cards: question or verb-first title, what/why/consequence, one full-width primary action, equal secondary pills, ≤3-word button labels, sentence case, never show agent/model/system names.
- Drafts and sends stay native Swift (`DraftBlock`): exact displayed text, named chat, sent only on his outgoing-option tap.
- Verify UI changes live on Simulator or device in both light and dark themes; never commit personal data or live screenshots to the repo.

## Lookup

| Need | Paths and symbols |
|---|---|
| A2UI catalog & templates | `apps/lifelog/apps/ios/Kit/Sources/LifeConnector/Resources/life-catalog.json`, `apps/lifelog/apps/ios/Kit/Sources/LifeConnector/Resources/design-catalog.json`, `apps/server/src/records/design-catalog.ts` → `DesignCatalog`, `DesignSystem/Blocks/CatalogComponent.swift` |
| Brand & Swift tokens | `assets/brand/tokens.css`, `docs/brand.md`, `apps/lifelog/apps/ios/Shared/Palette.swift`, `apps/lifelog/apps/ios/Shared/Metrics.swift` |
| Answer blocks | `apps/server/src/records/answer-blocks.ts` → `BLOCKS`, `Thread/BlockViews.swift` |
| Conversation shell & field | `Thread/ThreadView.swift`, `Field/AskField.swift`, `Field/SendFlight.swift`, `Root/OutsideThread.swift` |
| Cards, drafts & rules | `apps/server/src/memory/card-request.ts` → `Ask`, `DesignSystem/DraftBlock.swift`, `.claude/rules/acts-and-sends.md` |
