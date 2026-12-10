---
name: life-design
description: >
  Life's current design brief for anything a person sees: app UI, answer blocks, cards, notifications, and mail.
  Read before designing or implementing UI.
---

# Designing for Life

## Principles

- Private memory, not a dashboard: handle everything possible quietly; spoon-feed only what needs him or he asks for (`docs/product.md`).
- Clear at a glance: what is this about, and what is asked of me? Judgment over navigation; silence means handled.
- Ask first with the exact content before sends, spending, or irreversible acts (`.claude/rules/acts-and-sends.md`, `SECURITY.md`).
- Newest explicit pick wins within scope; never re-ask settled picks. Label gaps picked/not built; decision history lives in `docs/design/philosophy.md`.

## Answer blocks are native views

- Every answer block kind (place and question included) is its own SwiftUI view in `apps/voice/apps/ios/Life/Thread/` and `apps/voice/apps/ios/LifeUI/`, drawn with Life's tokens (`Palette`, `Metrics`, `Typography`, `Glyph`, `PillStyle`); the app has no A2UI renderer (owner, 5 Dec 2026). Preview them in the iPhone app's Component Gallery. The legacy HTML library in `docs/design/system/` is archived for history only.

## Look, chrome, and motion

- Life brand wins: pure black dark theme and light theme (both count), cream (`fg`), Apple SF Pro for legible reading/UI text (`<= 19 pt`) with DM Sans (variable `opsz` + `wght`, true italics) for large display headlines (`>= 24 pt`), quiet fills, spacious layout (`assets/brand/tokens.css`, `docs/brand.md`).
- **Hard zero-borders rule:** no `.stroke` borders, outlines, hairlines, or drop shadows on cards, option rows, previews, or viewfinders (only the draft's dashed outline is an exception).
- **Airy, floaty chrome:** native iOS Liquid Glass for floating controls (ask pill, top bar, back circle) and `.safeAreaBar(edge: .bottom)` + `.scrollEdgeEffectStyle(.soft, for: .vertical)` so footers float over full-bleed blurred scroll edges — never opaque bottom bars slicing scrolled content.
- **Radical simplicity in motion:** beauty comes from simplicity, never layered rings/gradients/discs. Guided multi-step flows stay on one continuous stage (exit cleanly to invisible before next step enters; never overlap fade-out/fade-in); allow tapping confirmed states to advance early.
- **Calm semantic colour:** `flag` (needs you), `ai` (agent/guess; also what opens in chat: a row's title and ↗, a name in Life's words), `ok` (calm sage green, restrained to the confirmed control/checkmark — never flooding glow + hero + button together). Always match app icons (`Glyph(.mic)` for microphone, vector `LifeLMark` for Life's menu bar icon).
- Keep Dynamic Type, accessible 44 pt tap targets, generous pill horizontal padding (always wider than vertical), and Reduce Motion (cross-fade instead of travel).

## Core UX and copy

- Opening screen: clean Welcome on >5 min return — greeting ("Hi", no name) + compact text-first tappable list (`ChatLinkRow`: a small bare mark of what it opens (draft's app, person, voice, matter icon), a regular-weight title in the indigo link accent `ai` in at most two lines (its words lead with what matters), no underline, a ↗ glued to its last word, never alone on a line; no preview) in up to three parts, each with Life's line and at most 3 rows plus a muted "Show N more" pill on the faint wash on the left under them: what waits on him now, Life's questions, "Done, or still on?" (what looks done, then his other steps; 6 Dec 2026) (empty parts left out; "Nothing's waiting on you" when all are); hide scrollbars on guided onboarding screens.
- Chat layout & full-screen views: right-aligned subtle bubble for owner messages, left-aligned plain Markdown (no bubble) for Life. Main chat keeps a round Liquid Glass Pendant button and Settings' own glass button beside it (one Settings button with no pendant); Settings draws only from `read_settings` by control kind, no setting's words in Swift (his pick of 9 Dec 2026); every sheet closes with the system's glass `Button(role: .close)` (`CloseItem` in its bar, on the Duo's rail; `SheetHeader` in its head), never a flat tile (his pick of 9 Dec 2026); out of reach, the thread's notice alone says so in words, never a top bar mark (his pick of 9 Dec 2026); never inject utility settings turns into chat. Never unfold full Ask cards inside chat: tapping any Ask, Matter, or Person link pushes its full-screen `PageShell` on the root `NavigationStack`: the system's push, round back button and swipe back (edge or anywhere), no custom zoom or blur (his pick of 6 Dec 2026); the thread keeps its round Liquid Glass Pendant button (the Duo's native vertical rail). One persistent context-aware `AskField` floats in `RootView`'s `.safeAreaBar(edge: .bottom)` across Chat, Ask, Matter, and Profile (covered only by Pendant/Settings modals), routing draft hand-edits in place and returning to main chat when asking about an overlay. Ask actions sit inline directly below the draft/card (Option A), showing live send progress (`Sending…` / `Confirming…` → calm sage `✓ Sent` / `✓ Done`) and auto-returning to the previous screen after 2 seconds; failures preserve exact server reasons, never auto-dismiss, and block accidental re-send when uncertain (`May have gone`). An Ask on a matter links straight into its full-screen Matter view (`MatterFullScreenView`: ending, who moves next, current draft, wait & next look, coding progress, conversation, steps, cited evidence; who moves next and closing the whole matter live there only). A your move ask is titled by its step; its Mark as done ends that step alone. A long press on Life's words selects in place; dynamic things get native context menus, never a send; Life's reaction sits on his bubble's corner. Push notifications launch straight into `CardFullScreenView` with zero flash of chat and zero keyboard autofocus; dragging anywhere on even a short thread dismisses the keyboard interactively.
- Messaging tab (picks `messaging-tab` to `messaging-not-doing-scope`, 9 Dec 2026): two tabs once paired, Life and Messaging: on a compact-width iPhone small icon-only glass tabs under the field, the chosen one in a glass pill, hidden while the keyboard is up (`compact-tabs`, 9 Dec), in regular width the system's; Messaging's chats are his real chats, looking like their app (`ChatLook`), with no field until the chat's own composer; out of reach, one inline mark at the top of every Messaging screen (`OutOfReachNotice`), never a toast; a chat page scrolls its whole history and shows the network's reactions. A chat draft notifies "Draft for X is ready", every bubble whole, and its tap lands on that chat page through a skeleton, never the last screen; messages never notify (`draft-ready-notification`).
- Direct, zero-fluff copy: never use em dashes (`—`) or en dashes (`–`) in user-facing UI text; control line breaks intentionally on centered titles/captions so words never dangle awkwardly; be explicit that Life on Mac lives in the menu bar.
- Two or three useful follow-ups only under latest answer; no rotating empty-field suggestions.
- Semantic blocks only: `document`, `items`, `phrase`, `pictures`, `place`, `question`, `settings`, `table`, `which_person`.
- Cards: question or verb-first title, what/why/consequence, one full-width primary action, equal secondary pills, ≤3-word button labels, sentence case, never show agent/model/system names; a quoted message stands apart with a quiet muted bar at its left, and under it a muted row says where it came from (the channel's mark, who, channel, day) with the open mark that opens the message when Life links it; a card's spacing is one rhythm: 8 pt within a group of controls, 12 pt from a draft to its chips (all in one right-aligned run), 24 pt between sections (his picks, 7 Dec 2026).
- Drafts and sends stay native Swift (`DraftBlock`): exact displayed text, named chat, sent only on his outgoing-option tap.
- Verify UI changes live on Simulator or device in both light and dark themes; stop any on-device automation runner (e.g. `@swmansion/argent` / `agent-device`) when done; never commit personal data or live screenshots to the repo.
- Review UI/design changes with the owner before building; when proposing A/B/C design variants, make real structural differences (never alignment-only tweaks).

## Lookup

| Need | Paths and symbols |
|---|---|
| Brand & Swift tokens | `assets/brand/tokens.css`, `docs/brand.md`, `apps/voice/apps/ios/Shared/Palette.swift`, `apps/voice/apps/ios/Shared/Metrics.swift` |
| Answer blocks | `apps/server/src/wire/answer-blocks.ts` → `BLOCKS`, `Thread/BlockViews.swift` |
| Messaging tab | `Life/Messaging/`, `Messaging/MessagingComponents.swift`, `Messaging/ChatInfoContent.swift`, `Messaging/ChatMedia.swift`, `LifeUI/MessageBubble.swift` |
| Conversation shell & field | `Thread/ThreadView.swift`, `Field/AskField.swift`, `Field/SendFlight.swift`, `Root/OutsideThread.swift` |
| Cards, drafts & rules | `apps/server/src/memory/decisions/decision-request.ts` → `Ask`, `LifeUI/DraftBlock.swift`, `.claude/rules/acts-and-sends.md` |
