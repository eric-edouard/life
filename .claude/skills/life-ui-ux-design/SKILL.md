---
name: life-ui-ux-design
description: >
  Life's UI and UX brief. Always read it before anything that touches pixels or words a person sees: designing, building,
  fixing or reviewing any screen, component, icon, motion, copy, notification, widget or mail, on any device,
  however small the change.
---

# Life UI/UX design

**Make the technology disappear.** Life does the work and the person gets the result, spoon-fed. The bar is a 70-year-old who doesn't know how to use an iPhone.

The principles are goals, not a recipe: use your judgment. The owner's picks are settled. Newest explicit pick wins within scope; never re-ask settled picks. Label gaps picked/not built.

**Designs and proposals go to Opus 5.6** (`claude-opus-5-6`) with this skill. If you are already Opus 5.6, do it yourself; otherwise delegate the design/proposals and build from its spec.

**Also load the design skill made for your model:** `frontend-design` if you are Claude, `design-taste-frontend` if you are any other (GPT, Gemini…). Take its taste and self-critique, not its website recipes. Life's look and picks win over it.

## Principles

- **Do it for them.** What the app, the computer or Life can find out, prepare or fix, it does, quietly. It never asks for that, nor shows an error it could have repaired. Silence means handled (`docs/product.md`).
- **Ask only for what only they can give:** a choice, a permission, a yes. One thing at a time, everything ready, solved where they tap. Always with the exact content before sends, spending or irreversible acts (`.claude/rules/acts-and-sends.md`, `SECURITY.md`).
- **Show, don't explain.** Draw what a choice does and let the picture change with it. The deepest page gets as much care as the first.
- **Clear at a glance.** Judgment over navigation, never a dashboard: what is this about, and what is asked of me? One simple choice on top, details one level down. Simplifying never removes something they could do.
- **Plain names.** Cover everything but the label: could someone guess what's behind it? One name per thing, everywhere (`docs/design/2026-12-22-settings/wording.md`).
- **No surprises.** What can be tapped looks it and does what it says, there and then. They always know what is happening.
- **Zero noise.** Cut redundant controls, dividers, confirmation/"working" toasts and raw technical IDs. Rich UI must beat clean Markdown; reuse existing app/Settings patterns and native chrome.
- **True.** Every fact on screen comes from a read. Unknown says so.

The test: could someone tired and distracted get it right the first time, without thinking? The owner's favourite example: `docs/design/2026-12-23-settings-depth/index.html`.

## Look and motion

Use Life's tokens (`Palette`, `Metrics`, `Typography`, `Glyph`, `PillStyle`) and native platform parts.

- **Brand:** pure black dark theme and light theme (both count), cream (`fg`), SF Pro to read (`<= 19 pt`), DM Sans (variable, true italics) for large headlines (`>= 24 pt`), quiet fills, lots of space (`assets/brand/tokens.css`, `docs/brand.md`, `apps/ios/Shared/`).
- **No borders:** no strokes, outlines, hairlines or drop shadows on cards, option rows, previews or viewfinders. Only the draft's dashed outline.
- **Airy, floaty chrome:** native Liquid Glass for floating controls. The bars and the composer (ask pill, chat composer, top bar, search field and Close) are one light glass a touch lighter than the page with a thin edge, keys in round wells (`Glass.bar`); an ask page's cards are clear glass. Bare tabs under the field, never a sidebar: the chosen one on a flat quiet pill that is glass only in motion (`bare-lens-tabs`); the system's bar on the right when the Duo is sideways. Footers float (`.safeAreaBar(edge: .bottom)`), content softens under both bars in iOS's own scroll edge, faintly visible through the glass; never an opaque bar slicing it.
- **Motion:** beauty comes from simplicity, never layered rings, gradients or discs. A guided flow is one continuous stage: a step leaves fully before the next enters, and a tap on a confirmed state moves on early. Nothing pops, blinks, clips or jumps out of nowhere: every state change transitions smoothly and naturally at 60/120 FPS (including streaming Markdown and gesture dismisses), staggered on arrival. Preserve intentional motion when optimizing.
- **Calm semantic colour:** `flag` (needs you), `ai` (agent or guess; also inline links, matter links and write receipts: title + `↗`), `ok` (calm sage green, on the confirmed control or checkmark alone, never flooding glow, hero and button together). Requests in the thread use a cream (`fg`) title, muted detail, and a trailing verb pill (`Start`, `Choose`, `Review`, `Answer`, `Check` — cream when solo, quiet otherwise); settled requests show a tick and what happened with no strikethrough (25 Dec). An open request's row and what it opens to sit on one quiet card (27 Dec).
- **Icons:** always the app's own (`Glyph(.mic)`); Life's L is `Brand.lifeL` on the Mac, `Glyph(.life)` on the phone. Other apps and services show their real logo.
- **Loading:** render local/deterministic data on frame 0 and scope inline loading only to genuinely late parts (centered inside bubbles/pills), then stagger arrival (`arrivesAfterLoading`). Nothing known yet: `PageLoading` (Life's spinner, centred, after 0.3 s); never gate known data behind it. Never a skeleton, a shimmer of made-up content or the system's indicator.
- **Accessibility:** Dynamic Type, 44 pt tap targets, pills padded wider than tall, Reduce Motion (cross-fade instead of travel). iPhone Duo is the iPhone view, wider.

## The owner's picks by screen (Dec 2026)

- **Three tabs (27 Dec):** Life, Messaging and Search, changed by a tap, never a swipe. The field, the tabs and the blur stand at the same place on each. Search finds anything but chats, by kind, three rows each; late answers only add, no row on screen moves.
- **No Inbox (23 Dec):** nothing lists what waits on him: broken setup is one line at the top of the chat and a notification; an agent's card is its notification, its chat or matter, and one row in the Life chat at its own time until he answers; who questions are on the person's page and the voices page; updates and leftover setup are in Settings. The badge counts agents' questions and broken setup only. "What's waiting on me?" gives the whole list.
- **Life chat (20 Dec):** a pure, continuous, bottom-anchored chat: no opening briefing (Life may say at most one short ordinary message a day on opening, 22 Dec), sticky headers, `"Show earlier"` button or 5-minute reset; older history loads as you scroll up. Unread words above the screen: `2 new messages ↑` in the arrow's slot (27 Dec). Someone he knows, named in an answer, links to their page (27 Dec). Owner: subtle bubble on the right. Life: plain Markdown on the left, no bubble. Never unfold full Ask cards or inject settings turns: tapping pushes a full-screen `PageShell` with system push/zoom and swipe back, no custom zoom/blur. Long press on Life's words selects in place; dynamic things get native context menus, never a send; Life's reaction sits on his bubble's corner.
- **Toasts** float as a pure Liquid Glass overlay (`ToastHost` / `Toasts`): never push content down, never leave top gaps or fade masks.
- **Ask actions & push landing (28 Dec):** actions sit directly below the draft/card (24 pt / 24 dp below a plain request's description, identical in every state). The tapped button keeps its size, place and colour, fades its label to a centred spinner (`Still working` after 5 s with no news, `On your computer` for a computer step), then turns calm sage with a tick (just the tick on small Send), while other answers fade out keeping their room; the page returns by itself after 1 s. Failures return the buttons with the exact server reason on one line underneath, stay up, and block a re-send when uncertain (`May have gone`). Notifications open straight into `CardFullScreenView`: no chat flash, no keyboard; any drag dismisses the keyboard.
- **Messaging tab:** Messaging's chats are his real chats; they match their native network look (`ChatLook`), with no field until the chat's own composer; draft notifications (`"Draft for X is ready"`) and enabled incoming message notifications (28 Dec: per-network `messaging.messageNotifications`, ids-only push + rich expanded view + unlocked Quick Reply / Mark as read / Mute) land straight on that chat, its name and Life's spinner first.
- **Faces (23 Dec):** a person is round, an organization a rounded square, picture or initial alike, everywhere (`Face.outline` alone decides); a group or someone unknown is round.
- **Reaching someone (23 Dec):** right under their name and line, one round button per app, last used first, a call second; an organization with no way in shows its people there.
- **A chat (23 Dec):** nothing pops, blinks or empties; what he reads moves only when he moves it. The header is the page's own, in the composer's glass, and leaves with it (25 Dec): Back, a capsule (face, name), one icon per network at the right opening its own app; round bubbles, plain muted dates, no "…" menu. "By person" / "By app" sits in the list's filter row. Pendant and Settings are on every tab, side by side, never merged. A sideways swipe goes between the two tabs at their roots; a row swipes left only (25 Dec).
- **A draft (23 Dec, updated 30 Dec):** one bubble in every surface, dashed until that message is confirmed sent (confirmed bubbles stay solid however it ends). One trailing row under it: trash, pencil, sparkle, **Send**, all liquid glass, Send alone a word and tinted, in the network's colour. **Pencil: he writes; sparkle: Life writes**, everywhere; either opens from the other, ✕ leaves. A chat draft's composer says "Message <name>" and sends their own message, in the chat and on the draft's page (30 Dec, `docs/design/2026-12-30-draft-composer/visual.html`, A): while they write it the draft fades, Send gives way to "Sending yours removes this draft", nothing moves. Changing the draft, the composer is dashed like it and has no send arrow: nothing typed there ever goes to the person. Pencil or a tap on a message: that message alone in the composer, key a tick, the bubble follows his typing, the others dimmed. Sparkle: an empty field, "What should Life change?", "Life changes the draft" and quick edits as chips on one line as high as the pencil's, key the sparkle. Both say what they change on the reply's own card (`FieldBar`), the words right under it (30 Dec); with no draft open, the sparkle in Send's slot asks for one; never two at once. Being written: shimmer and Stop, the step centred, the bubble one size (full width, two lines) whatever it says. Nothing obvious to write is never the end (25 Dec): that bubble opens to "What should it be about?", three ideas at most, and "Something else". Changing: its old words dimmed, and Stop. Sending: Send spins in place (then turns calm sage with a tick, no word) while the other controls fade out and keep their room; after 5 s of silence "Still working" appears where the edit icons were. Not sent: the reason under the row and Try again (or Send for unsent messages after a partial stop). Maybe sent: "May have gone" and Check in the app, never a second Send. No working toast or "Draft ready" banner while that chat shows; elsewhere both. Discard drops this draft alone, with Undo. Later shows on its own and matter pages, never in the chat.
- **A matter (25 Dec):** its page sits one level above a request: its name, one large sentence for where it stands, a drawing only when seeing beats reading, **Needs you** (its open requests, the first one open), **Also open** (pieces, the day large on the left, never tappable), one History row. No status, badge, project or agent progress; every act is in •••. Every request of a matter opens with "Part of <matter> ↗" directly under its title.
- **Cards:** question or verb-first title, what/why/consequence, one full-width primary action, equal secondary pills, ≤3-word sentence-case button labels, never agent, model or system names. A quoted message has a quiet left bar and a muted source row beneath (channel mark, who, channel, day, open mark). Rhythm: 8 pt within a control group, 12 pt from draft to right-aligned chips, 24 pt between sections.
- **One place to type (28 Dec):** never a text field inside a card or in scrolling content. The composer is where they type; answering something specific shows the reply bar above it, and the placeholder says what they are addressing. Search, sign-in and a sheet made for typing one value keep their own field.
- **Copy:** direct, literal, zero-fluff across screens, notifications and errors; ban metaphorical/prosaic labels and wordy explanations (`"What life does without you"` KO → `"Proactivity & Autonomy"` OK; `"Life only acts on your voice and couldn't tell this was you"` KO → `"Life didn't recognize your voice"` OK); never an em dash (`—`) or en dash (`–`) on screen; break lines on purpose in centered titles/captions; Life on Mac has a window and a Dock icon, and an L in the menu bar. Show 2–3 useful follow-ups only under latest answer; no rotating empty-field suggestions.
- Semantic blocks only: `contact`, `items`, `links`, `pictures`, `place`, `question`, `settings`, `visual`.

## Before you call it done

The owner picks a design before it is built, each new element included; variants differ in structure. Design the whole flow end-to-end (entry, resurfacing, Settings, reverse/return, failure, missing prerequisites) without letting edge cases hijack the default path or dead-ending the user, and draw the empty, loading, failed and long states too. Design for light and dark, iPhone, iPhone Duo (folded, unfolded portrait using full width, unfolded landscape), Mac, Android and Windows when shared; look once at the screen that changed, and at another of these only where the change could look wrong there, keeping native scroll-edge blur, Back/Duo chrome and centered header pills intact (`.claude/rules/surfaces.md`). Never commit personal data or screenshots.

## Lookup

| Need | Paths and symbols |
|---|---|
| Decision history | `docs/design/philosophy.md` |
| Answer blocks | `apps/server/src/wire/answer-blocks.ts` → `BLOCKS`, `Life/Blocks/`, `Life/DesignSystem/`, `Thread/BlockViews.swift` |
| Cards, drafts & rules | `apps/server/src/memory/owner-requests/request-submission.ts` → `Ask`, `LifeUI/DraftView.swift` (+ `Items/DraftCard.swift`, `Items/DraftAnswerBar.swift`), `.claude/rules/acts-and-sends.md` |
