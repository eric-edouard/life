---
name: life-design
description: >
  Life's current design brief for anything a person sees: app UI, answer blocks, cards, notifications, and mail.
  Read before designing, implementing or reviewing UI.
---

# Designing for Life

Use Life's approved tokens (`Palette`, `Metrics`, `Typography`, `Glyph`, `PillStyle`) and native platform rules. Check interaction, accessibility, hierarchy, typography, spacing and motion. Decision history lives in `docs/design/philosophy.md`.

## Principles

- Private memory, not a dashboard: handle everything possible quietly; spoon-feed only what needs him or he asks for (`docs/product.md`).
- Clear at a glance: what is this about, and what is asked of me? Judgment over navigation; silence means handled.
- Ask first with exact content before sends, spending, or irreversible acts (`.claude/rules/acts-and-sends.md`, `SECURITY.md`).
- Newest explicit pick wins within scope; never re-ask settled picks. Label gaps picked/not built.

## Look, chrome, and motion

- **Brand & theme:** pure black dark theme and light theme (both count), cream (`fg`), SF Pro for legible reading/UI text (`<= 19 pt`), DM Sans (variable `opsz` + `wght`, true italics) for large display headlines (`>= 24 pt`), quiet fills, spacious layout (`assets/brand/tokens.css`, `docs/brand.md`).
- **Hard zero-borders rule:** no `.stroke` borders, outlines, hairlines, or drop shadows on cards, option rows, previews, or viewfinders (only the draft's dashed outline is an exception).
- **Airy, floaty chrome:** native iOS Liquid Glass for floating controls; the bars and the composer (ask pill, chat composer, top bar, search field and Close) are one light glass a touch lighter than the page with a thin edge, keys in round wells (`Glass.bar`, `soft-glass-composer`, 18 Dec), cards clear; no sidebar: bare tabs under the field, the chosen one on a flat quiet pill that is glass only in motion, what scrolls behind them blurred into the page (`bare-lens-tabs`, 23 Dec), or the system's vertical bar on the right when the Duo is sideways; footers float with `.safeAreaBar(edge: .bottom)` and content softens under the top and bottom bars in iOS's own soft scroll edge, faintly visible through the glass (`native-soft-edges`, 19 Dec); never opaque bottom bars slicing scrolled content.
- **Radical simplicity in motion:** beauty comes from simplicity, never layered rings/gradients/discs. Guided multi-step flows stay on one continuous stage (exit cleanly to invisible before next step enters; never overlap fade-out/fade-in); allow tapping confirmed states to advance early.
- **Calm semantic colour:** `flag` (needs you), `ai` (agent/guess; also what opens in chat: row title + `↗`, a name in Life's words), `ok` (calm sage green, restrained to the confirmed control/checkmark — never flooding glow + hero + button together). Always match app icons (`Glyph(.mic)` for microphone, Life's L: `Brand.lifeL` on the Mac (menu bar, setup), `Glyph(.life)` (generated `LifeLMark`) on the phone).
- **Loading:** draw what is known at once, then `PageLoading` (Life's spinner, centred, after 0.3 s), then the content in order (`arrivesAfterLoading`). Never a skeleton, a shimmer of made-up content or the system's indicator.
- **Accessibility & sizing:** Dynamic Type, 44 pt tap targets, generous pill horizontal padding (always wider than vertical), and Reduce Motion (cross-fade instead of travel).

## Core UX and copy

- **Inbox tab (owner, 20 Dec 2026):** pending asks live on their own **Inbox** tab (`AppTab.inbox`, between Life and Messaging, badged with `waitingCount`), never injected into the chat thread. Plain non-sticky section headings (`"Waiting on you"`, `"Questions"`, `"Done, or still on?"` with `"Looks done"` / `"Still open"`), compact text-first `ChatLinkRow` list (bare source mark, regular `ai` title in ≤2 lines leading with what matters, no underline, `↗` glued to last word, no preview), simple inline `"Show N more"` / `"Show less"` past 5 rows, retained settled rows for Undo/Rate, `"Nothing’s waiting on you."` when empty.
- **Pure chat & toasts (owner, 20 Dec 2026):** the Life tab is a pure, continuous, bottom-anchored chat (no "Hi" opening briefing; Life may say at most one short ordinary message a day on opening, 22 Dec, no sticky section headers, no `"Show earlier"` button, no 5-minute chat reset; older history loads smoothly as you scroll up). Right-aligned subtle bubble for owner, left-aligned plain Markdown (no bubble) for Life; never unfold full Ask cards inside chat (tapping pushes a full-screen `PageShell` with system push/zoom and swipe back, no custom zoom/blur). Never inject utility settings turns into chat. Long press on Life's words selects in place; dynamic things get native context menus, never a send; Life's reaction sits on his bubble's corner. Toasts float as a pure Liquid Glass overlay (`ToastHost` / `Toasts`) on top of content — never pushing scroll views down, never leaving top gaps or fade masks.
- **Ask actions & push landing:** actions sit inline directly below the draft/card with live send progress (`Sending…` / `Confirming…` → calm sage `✓ Sent` / `✓ Done`, auto-returning after 2 s); failures preserve exact server reasons, never auto-dismiss, and block accidental re-send when uncertain (`May have gone`). Push notifications launch straight into `CardFullScreenView` with zero chat flash and zero keyboard autofocus; dragging anywhere dismisses the keyboard interactively.
- **Messaging tab:** Messaging's chats are his real chats; they match their native network look (`ChatLook`), with no field until the chat's own composer; draft notifications (`"Draft for X is ready"`) land straight on that chat, its name and Life's spinner first (messages never notify).
- **Faces (owner, 23 Dec 2026):** a person is round, an organization a rounded square, picture or initial alike, everywhere (`Face.outline` alone decides); a group or someone unknown is round.
- **Reaching someone (owner, 23 Dec 2026):** right under their name and line, one round button per app, last used first, a call second; an organization with no way in shows its people there.
- **A chat (owner, 23 Dec 2026):** nothing pops, blinks or empties; what he reads moves only when he moves it. A glass capsule (face, name) at the top left, one icon per network at the top right opening its own app; round bubbles, plain muted dates, no "…" menu. "By person" / "By app" sits in the list's filter row. Pendant and Settings are on every tab, side by side, never merged.
- **A draft (owner, 23 Dec 2026):** one bubble in every surface, the same from writing to sent. One trailing row under it: trash, pencil, sparkle, **Send**, all liquid glass, Send alone a word and tinted, in the network's colour. **Pencil: he writes; sparkle: Life writes**, everywhere. Pencil or a tap on a message: that message alone in the composer, key a tick, the bubble follows his typing, the others dimmed. Sparkle: an empty field, "What should Life change?", "Life changes the draft" and quick edits as chips on one line as high as the pencil's, key the sparkle. Either opens from the other; ✕ leaves. Being written: shimmer and Stop, the bubble one size (full width, two lines) whatever the step says. In front of him it is its own news: no working toast and no "Draft ready" banner while that chat shows; elsewhere both. Changing: its old words dimmed, and Stop. Sending: no buttons. Not sent: the reason and Try again. Maybe sent: Check in the app, never a second Send. With no draft open, the sparkle in Send's slot asks for one; never two sparkles at once. Discard drops this draft alone, with Undo. Later shows on the Inbox and matter pages, never in the chat.
- **Cards:** question or verb-first title, what/why/consequence, one full-width primary action, equal secondary pills, ≤3-word sentence-case button labels, never show agent/model/system names. Quoted messages use a quiet muted left bar with a muted source row beneath (channel mark, who, channel, day, open mark). Card rhythm: 8 pt within a control group, 12 pt from draft to right-aligned chips, 24 pt between sections.
- **Copy & follow-ups:** direct, zero-fluff copy; never use em dashes (`—`) or en dashes (`–`) in user-facing UI text; control line breaks intentionally on centered titles/captions; Life on Mac has a window and a Dock icon, and an L in the menu bar. Show 2–3 useful follow-ups only under latest answer; no rotating empty-field suggestions.
- Semantic blocks only: `document`, `items`, `phrase`, `pictures`, `place`, `question`, `settings`, `table`, `timeline`, `visual`, `which_person`.
- **Verification & variants:** follow `.claude/rules/surfaces.md` for live light/dark checks and the independent visual review loop (never commit personal data or screenshots). Review UI/design changes with the owner before building; A/B/C variants must be real structural differences, never alignment-only tweaks.

## Lookup

| Need | Paths and symbols |
|---|---|
| Brand & Swift tokens | `assets/brand/tokens.css`, `docs/brand.md`, `apps/ios/Shared/Palette.swift`, `apps/ios/Shared/Metrics.swift` |
| Answer blocks | `apps/server/src/wire/answer-blocks.ts` → `BLOCKS`, `Life/Blocks/`, `Life/DesignSystem/`, `Thread/BlockViews.swift` |
| Messaging tab | `Life/Messaging/`, `Messaging/MessagingComponents.swift`, `Messaging/ChatInfoContent.swift`, `Messaging/ChatMedia.swift`, `LifeUI/MessageBubble.swift` |
| Conversation shell & field | `Thread/ThreadView.swift`, `Field/AskField.swift`, `Root/OutsideThread.swift` |
| Cards, drafts & rules | `apps/server/src/memory/owner-requests/request-submission.ts` → `Ask`, `LifeUI/DraftView.swift` (+ `Items/DraftCard.swift`, `Items/DraftAnswerBar.swift`), `.claude/rules/acts-and-sends.md` |
