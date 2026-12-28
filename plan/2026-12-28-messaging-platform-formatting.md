# Messaging platform formatting across sends, agent capabilities, and phone rendering [IMPLEMENTING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/messaging-platform-formatting
Work-Outcome: Outgoing messages and edits render native formatting on every supported platform (WhatsApp, Telegram, Messenger, Instagram, Gmail) and degrade cleanly to plain text on plain-text platforms (LinkedIn, LINE, iMessage), while iOS and Android chat and draft bubbles render the exact approved formatting contract.

## Goal

Fix formatting gaps across every messaging platform Life supports:

1. **Bridge-driven capabilities & agent awareness:** Expose verified per-chat formatting capabilities from `com.beeper.room_features` (`matrix-content.ts`) and `gmail-send.ts` on `ChatTakes.formatting` (no hardcoded capability table per network), and surface them directly in `takesWordsOf` (`read_chat_history`) — zero prompt churn needed since `ask-pages.v12.md` already directs agents to `read_chat_history` for what each chat takes.
2. **One deterministic formatting contract across approval and delivery:** Stamp the room's resolved `formatting` onto `StoredDraft` (Category A additive `.optional()` field), normalize agent-authored proposals at ask time (`draft-ask.ts`) while preserving literal owner-typed, forwarded, and hand-edited text across the full delivery boundary (`owner-request-send.ts` -> `draft-send.ts` -> `draft-send-parts.ts` -> `SendPath.send` and `SendPath.edit`), emit capability-gated Matrix HTML (`formatted_body`) + matching `body` on `send` and `edit()`, emit `--body-html` + plain `--body` in `gmail-send.ts` when formatted, and record emitted wire bodies when altered so `sent-drafts.ts` / `styleSampleOf` never misclassify Life-sent drafts even after capability narrowing.
3. **Mobile rendering parity (iOS + Android):** Render chat bubbles (`TextBubble.swift`, `MessageView.kt`) from each message's own member `takes(in: message.chat)?.formatting` (handling merged chats accurately) and draft bubbles (`DraftView.swift`, `DraftBlock.kt`) from `draft.formatting` using one shared parsing spec and shared fixture suite (`fixtures/messaging-formatting-cases.json`), showing link destinations before approval.

## Verified platform matrix (from pinned bridges & live `com.beeper.room_features`)

| Platform | Bridge / transport | Verified formatting support | Wire behavior & gaps |
|---|---|---|---|
| WhatsApp | `mautrix/whatsapp v0.2611.0` | `bold`, `italic`, `strikethrough`, `inline_code`, `code_block`, `blockquote`, `unordered_list`, `ordered_list`, `user_link` (level 2); `headers`, `inline_link` (level 1 partial — `mautrix-go` emits literal `#` for `<h1>` and `label (url)` for `<a>`). Native syntax: `*bold*`, `_italic_`, `~strike~`, `` `code` ``, ```` ```block``` ````, `-`/`*`/`1.` lists, `> quote`. | `matrix-content.ts` never sends `formatted_body` for text formatting (only escaped mentions); `edit()` sends plain `body` only; iOS/Android bubbles render raw `*bold*` etc. |
| Telegram | `mautrix/telegram v0.2611.0` | `bold`, `italic`, `underline`, `strikethrough`, `inline_code`, `code_block`, `code_block.syntax_highlighting`, `blockquote`, `inline_link`, `spoiler`, `user_link` (level 2); `unordered_list`, `ordered_list`, `headers` (level 1 partial — bridge converts lists to bullets/numbers and headers to bold). Uses `MessageEntity` offsets — **requires** `format: "org.matrix.custom.html"` + `formatted_body`. | Plain `body` sends **zero** formatting on Telegram (`send` and `edit`). |
| Messenger & Instagram | `mautrix/meta f010988180` | `bold`, `italic`, `strikethrough`, `inline_code`, `code_block`, `blockquote`, `user_link` (level 2). No lists/headers/inline_link/underline/spoiler. Native syntax: `*bold*`, `_italic_`, `~strike~`, `` `code` ``, ```` ```block``` ````, `> quote`. | Same outgoing `formatted_body`, `edit()`, and phone bubble rendering gaps as WhatsApp. |
| LinkedIn | `mautrix/linkedin v0.2611.0` | All formatting `-1` (dropped) except `user_link: 2`. **Gotcha:** `mautrix-linkedin/pkg/connector/matrixfmt/html.go` converts `<strong>` back to literal `**text**` if sent HTML! | Raw Markdown or `<strong>` leaks literal `**bold**` into LinkedIn. Must emit no formatting HTML tags (HTML only for `user_link` mentions). |
| LINE | `beeper/line 1.2.0` | `formatting: null` (plain text + mentions). | Raw Markdown leaks literally into LINE. |
| iMessage | `Messages.app` (`osascript` + automation) | Plain text only across `tell`, `reply`, and `edit` (`replaceText`). | Agent Markdown leaks literally into iMessage across send, reply, and edit. |
| Gmail | `gog gmail send` (`v0.48.0`) | Full HTML + plain text via `--body` and `--body-html`. | `gmail-send.ts` only passes `--body`, never `--body-html`. Mail draft previews show raw Markdown. |

## Consequential decisions (amended after plan review rounds 1 & 2)

1. **Bridge-driven capabilities & single approval/delivery contract (resolves Round 1 Blocker 1 & Round 2 Blocker 1):**
   - Add `FormattingFeature` union (`bold`, `italic`, `strikethrough`, `underline`, `inline_code`, `code_block`, `blockquote`, `unordered_list`, `ordered_list`, `inline_link`, `headers`, `spoiler`) and optional `formatting?: readonly FormattingFeature[]` on `ChatTakes` (omitted when empty or unknown so `Object.values(path.takes("!none")).some(Boolean)` stays `false`).
   - `chatTakesOf` reads `f?.formatting`: includes features with level `>= 2`, plus `unordered_list` / `ordered_list` when `>= 1` (Telegram level 1 renders native bullet/numbered lists; WhatsApp `headers: 1` and `inline_link: 1` degrade to bold / `label (url)` instead of claiming native header/link support).
   - Stamp resolved `formatting?: readonly FormattingFeature[]` onto `StoredDraft` in `draft-ask.ts` (Category A additive `.optional()` field in `.claude/rules/memory.md`, zero migration; absent on older cards = plain text).
   - **Zero channel capability tables on phones:** `DraftView.swift` / `DraftBlock.kt` read `draft.formatting` directly; chat pages read each message's own member `takes(in: message.chat)?.formatting` (so merged chats render each network's messages with that member's exact capabilities). Unknown rooms, new DMs, and merged chats all render with their exact stamped/member `formatting`.
   - **Full authorship & formatting flow across the real delivery boundary:**
     - `owner-request-send.ts` (`sendOnAnswer`) passes `bubblesByOwner: stored.bubblesByOwner` (alongside existing `isTyped`) to `deliver` (`draft-send.ts`) -> `sendBubbles` (`draft-send-parts.ts`).
     - `sendBubbles` computes per-bubble `preserveLiteral = Boolean(isTyped || draft.forwards || bubblesByOwner?.includes(i))` and passes both `formatting: draft.formatting` and `preserveLiteral` into `outgoingOf(part, paths, { preserveLiteral })` AND into `sendEdit` -> `SendPath.edit(chat, id, text, { formatting: draft.formatting, preserveLiteral })`.
     - At send and edit time, `matrix-send.ts` intersects `liveFeatures` with approved `formatting` (when present) — never emitting HTML tags the live room lacks and never upgrading a plain-approved draft into rich HTML.
     - **Agent-authored proposals** (`origin === "proposal"`, not forwarded, not owner-edited): normalized **at ask time in `draft-ask.ts`** against the room's resolved `formatting` and syntax flavor:
       - Plain-text rooms (LinkedIn, LINE, iMessage, unknown rooms): Markdown degrades to clean plain text before stamping `StoredDraft`, so card preview, `owner-request-preview.ts` `shown`, `sendBlocked` Copy button, and all delivery paths (including iMessage `tell`, `reply`, `edit`) see and send the exact same string.
       - WhatsApp / Messenger / Instagram rooms: Markdown normalizes to clean native syntax (`**bold**` -> `*bold*`, `~~strike~~` -> `~strike~`, `## Heading` -> `*Heading*`, `[label](url)` -> `label (url)`, tables -> clean lines, `||spoiler||` -> plain text) at ask time.
       - Telegram rooms: keeps supported Markdown while degrading unsupported tables and `# Heading` -> `**Heading**` at ask time.
       - Gmail: keeps full Markdown (tables and headings supported).
     - **Owner-typed, forwarded, and hand-edited bubbles (`preserveLiteral: true`):** NEVER rewritten at ask/edit time. On plain-text platforms (iMessage, LINE, LinkedIn, unknown room) sent 100% verbatim byte-for-byte. On formatting platforms, only supported formatting is converted on the wire (`formatted_body` / `--body-html`) while preserving literal constructs untouched.

2. **Self-contained, spec-exact AST parser (resolves Round 1 Blocker 2):**
   - One pure, zero-dependency parser (`apps/server/src/sources/shared/format-message.ts`) with explicit `syntax: "markdown" | "whatsapp"` mode:
     - `"whatsapp"` mode (WhatsApp, Messenger, Instagram): `**...**` and `*...*` -> bold; `_..._` -> italic; `~~...~~` and tight `~...~` -> strikethrough.
     - `"markdown"` mode (Telegram, Gmail, plain): `**...**` and `__...__` -> bold; `*...*` and `_..._` -> italic; `~~...~~` -> strikethrough.
     - Underline: balanced `<u>...</u>` (exact lowercase tag, zero attributes; any other `<...>` is escaped as literal text) when `underline` is supported (Telegram, Gmail), stripped to plain text in agent proposals or preserved literal when `preserveLiteral`.
     - Spoilers: `||...||` outside code spans/blocks when `spoiler` is supported (Telegram), degraded to inner text otherwise.
     - Backslash escapes (`\*`, `\_`, `\~`, `` \` ``, `\[`, `\|`, `\\`) honored outside code spans/blocks.
     - Preserves literal constructs (`---`, `[id]: https://...`, `> `, `** **`) and enforces a strict **non-empty invariant** (non-empty trimmed input never produces empty output; falls back to literal text).
     - Handles fenced code blocks (preserving exact internal newlines/indentation and optional language tag), inline code spans, multi-line blockquotes, unordered/ordered lists (preserving `start`), ATX headings (`#`..`######`), and GFM tables (`<table>` on Gmail HTML, clean `col1 · col2` lines on chat platforms).
     - Shared JSON test fixture (`fixtures/messaging-formatting-cases.json`) verifies identical parsing and rendering across Server (TS), iOS (Swift), and Android (Kotlin).

3. **Exact style-sample exclusion even after capability narrowing (resolves Round 1 Blocker 3 & Round 2 Blocker 3):**
   - `SendPath.send` invokes an optional `onBody?: (body: string) => void` (or returns emitted wire bodies via `onHanded` / `SendPath` callback) captured in `draft-send-parts.ts` -> `owner-request-send.ts`.
   - When any bubble's actually-emitted wire `body` differs from the stored bubble text, record `sentBodies?: (string | null)[]` (Category A additive `.optional()` field on `Sent` / `SendFailed` in `submitted-request-events.ts`, aligned by bubble index; omitted whenever every emitted body matches its stored bubble).
   - `sent-drafts.ts` (`sentDraftsOf`) keys every non-owner bubble (agent drafts, translated typed cards, non-owner bubbles of mixed-author hand-edited cards) under its stored bubble text **and** its recorded `sentBodies[i]` (when present), plus deterministic plain-text fallback for historical cards — guaranteeing exact style-sample exclusion in `styleSampleOf` and `night-style-samples.ts` even if room capabilities narrowed between approval and send! Owner-typed (untranslated) and owner-edited (`bubblesByOwner`) bubbles are never excluded.

4. **Unified AST mention validation and strict link safety (resolves Round 1 Blocker 4 & Round 2 Blocker 2):**
   - Single shared AST matcher `visibleMentionsAt(text, mentions, options)` in `format-message.ts` finds `@name` matches ONLY in visible AST text nodes (NEVER inside inline code, fenced code blocks, or link URLs; zero sentinel placeholders) and skips ineligible occurrences cleanly so repeated names inside and outside code/URLs behave identically everywhere.
   - **All three places call the exact same matcher:**
     1. Proposal validation in `draft.ts` (`draftProblemOf`) — rejects a mention that only appears inside code or a link destination.
     2. Hand editing in `hand-edit.ts` (`editedDraftOf`) — drops a mention if the owner moved `@name` into code or a URL.
     3. Delivery in `matrix-content.ts` (`contentOf`) — emits `<a href="https://matrix.to/...">` and `"m.mentions": { user_ids }` ONLY for those matched visible mentions.
   - Ordinary Markdown links `[label](href)`:
     - Allow ONLY `http:`, `https:`, and `mailto:` schemes (reject `javascript:`, `data:`, `file:`, `life:`, `tel:`, `matrix:` -> plain text).
     - Reject `matrix.to` and `www.matrix.to` hosts in ordinary Markdown links (degrade to plain text `label (url)` so ONLY verified `d.mentions` can emit `matrix.to` pills).
     - Flatten nested links, escape all HTML text & attribute values (`&`, `<`, `>`, `"`, `'`), degrade remote images `![alt](url)` to `alt (url)` / `alt` (never `<img>`), and degrade misleading labels (label containing a URL/domain differing from `href`'s host) to `label (url)`.
     - Show destinations before approval: when `inline_link` is supported and `label !== url`, `owner-request-preview.ts` `shown` and phone draft previews (`DraftView.swift`, `DraftBlock.kt`) visibly display the destination.

5. **All real delivery paths & explicit archive scope (resolves Round 1 Blocker 5):**
   - **Matrix `send` & `edit()`:** text, multi-bubble, media caption, reply, mentions + formatting, `m.replace` edits with capability intersection and `* ` fallback, plain passthrough.
   - **iMessage (`imessage-app.ts`):** `tell` + `confirmed()`, `reply` (`imessage-app.ts:333`), and `edit` (`replaceText`, `imessage-app.ts:273`) all tested with normalized agent drafts and literal owner text.
   - **Gmail (`gmail-send.ts`):** `--body` + `--body-html` when formatted (reply, cc, attachments); `--body` alone when plain.
   - **Blocked-draft copying (`sendBlocked`):** exact normalized text ready to copy/paste.
   - **Explicitly out of scope (archive schema):** WhatsApp, Messenger, and Instagram preserve native formatting in `body` so archived messages render formatted with zero archive changes. Telegram and LinkedIn bridges write plain text in `body` and HTML only in `formatted_body`, and `bridged-copy.ts:171` archives `body` only; incoming and reloaded Life-sent Telegram messages render as plain text after archive reload until a future owner-approved archive schema change stores `formatted_body`.

## Affected files

- **Shared fixture:**
  - `fixtures/messaging-formatting-cases.json` (synthetic cross-platform vectors shared by Server, iOS, and Android)
- **Server:**
  - `apps/server/src/sources/shared/chat-contract.ts` (`FormattingFeature`, `ChatTakes.formatting`, `Outgoing.formatting`, `Outgoing.preserveLiteral`, `SendPath.edit` options, emitted-body callback)
  - `apps/server/src/sources/shared/chat-takes.ts` (`takesWordsOf`)
  - `apps/server/src/sources/shared/format-message.ts` + `format-message.test.ts` (pure AST parser, `visibleMentionsAt`, capability-gated HTML/native/plain renderers)
  - `apps/server/src/sources/matrix/matrix-content.ts` (`chatTakesOf`, `contentOf`, `editContentOf`)
  - `apps/server/src/sources/matrix/matrix-send.ts` + `matrix-send.test.ts` (live/approved capability intersection in `send` and `edit()`, emitted-body reporting)
  - `apps/server/src/sources/mail/gmail-send.ts` + `gmail-send.test.ts` (`TAKES.formatting`, `--body` + `--body-html`, emitted-body reporting)
  - `apps/server/src/sources/imessage/imessage-app.test.ts` (`tell` + `confirmed()`, `reply`, `edit`)
  - `apps/server/src/memory/asks/draft.ts` (`StoredDraft.formatting`, `draftProblemOf` using `visibleMentionsAt`)
  - `apps/server/src/memory/needs-owner/hand-edit.ts` (`editedDraftOf` using `visibleMentionsAt`)
  - `apps/server/src/memory/owner-requests/draft-ask.ts` + `draft-ask.test.ts` (stamp `formatting`, normalize proposals, preserve literal typed/forwarded, blocked-draft copy)
  - `apps/server/src/memory/owner-requests/owner-request-send.ts`, `draft-send.ts`, `draft-send-parts.ts` + tests (carry `bubblesByOwner` + `isTyped` -> `preserveLiteral` + `formatting` to `send` and `edit`, capture `sentBodies`)
  - `apps/server/src/memory/owner-requests/submitted-request-events.ts` (`sentBodies` additive optional on `Sent` / `SendFailed`)
  - `apps/server/src/memory/owner-requests/sent-drafts.ts` + `sent-drafts.test.ts` (exclude stored + `sentBodies` across agent, translated, typed, mixed-author, and capability-narrowed sends)
  - `apps/server/src/memory/owner-requests/owner-request-preview.ts` (show link destinations in `shown`)
- **iOS:**
  - `apps/ios/LifeWire/Sources/LifeWire/Messaging/ChatWire.swift` (`ChatTakes.formatting`, custom decoder & init)
  - `apps/ios/LifeWire/Sources/LifeWire/Requests/RequestForOwner.swift` (Draft `formatting: [String]?`)
  - `apps/ios/LifeUI/MessageBubble.swift` (`ChatLook.channel`)
  - `apps/ios/LifeUI/ChatFormattedText.swift` (pure parser + SwiftUI renderer, cache keyed by `(text, profile)`)
  - `apps/ios/Life/Messaging/TextBubble.swift` + `MessageRow.swift` (per-message member `takes(in: message.chat)?.formatting`)
  - `apps/ios/LifeUI/DraftView.swift` (render draft bubbles & mail body from `draft.formatting` with visible link destinations)
  - Unit tests in `apps/ios/Kit/Tests/` running `fixtures/messaging-formatting-cases.json` and `ChatTakes` decoding
- **Android:**
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/ChatTakes.kt` (`formatting`)
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/answers/Draft.kt` (`formatting`)
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/ChatFormatting.kt` + `ChatFormattingTest.kt` (identical spec + `fixtures/messaging-formatting-cases.json`)
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/MessageView.kt` (per-message member `takes?.formatting`)
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/cards/DraftBlock.kt` (render draft bubbles & mail body from `draft.formatting` with visible link destinations)

## Verification plan

1. Shared fixture `fixtures/messaging-formatting-cases.json` executed in Server (`bun test`), Android (`./gradlew testDebugUnitTest`), and iOS (Swift unit tests via hosted CI / Mac mini — never heavy builds on the MacBook).
2. Server unit & gate tests: `format-message.test.ts`, `matrix-send.test.ts`, `gmail-send.test.ts`, `imessage-app.test.ts`, `draft-ask.test.ts`, `draft-send-parts.test.ts`, `sent-drafts.test.ts`, `communication-style-read.test.ts`, `owner-request-preview-parity.test.ts`, `data-migration-gate.test.ts`, `platform-parity.test.ts`, `network-lists.test.ts`, `draft-surface-parity.test.ts`.
3. Fast static checks (`Static checks (Linux)` on PR) + independent Strict PR review (`ponytail-review` + `review.md`) + `intent-verifier` before merge/closeout.

## Milestones

- [x] Independent plan review · M1
- [x] Server formatting engine and sends · M2
- [x] iOS and Android formatting rendering · M3
- [ ] Checks, Strict PR review, merge · M4
- [ ] Intent verification and closeout · M5
