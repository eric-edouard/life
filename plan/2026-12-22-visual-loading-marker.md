# Visual Loading Marker (`life:visual:loading`) [REVIEWING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/visual-loading-marker
Work-Outcome: Ask Life shows `VisualLoadingCanvas` at second 1 while `codex:gpt-6.3-astra` (and any buffered-fence model) generates a `life:visual` block, with zero extra tools or latency, and never leaks the marker into rendered text or stored answers.

## Goal & Verified Evidence

Live trace on `codex:gpt-6.3-astra` (`entry 424` and the `11:11` test turn) proved:
- Plain text emitted in `final_answer` **before** a ```` ``` ```` fence streams to the iPhone at second 1.
- Codex only pauses streaming **once it enters** the ```` ```life:visual ... ``` ```` fenced code block (holding 15–40 s until the closing fence).
- Therefore, emitting a minimalist standalone marker line (`life:visual:loading`) right before ```` ```life:visual ```` streams at second 1 with zero extra tool calls and zero added round-trip latency.

## Affected Callers & Files

- `prompts/main-session.v21.md` -> `prompts/main-session.v22.md` (rename + bump; owner approved), `apps/server/src/agent-service/assignments/agent-packet.ts`, `apps/server/src/models/prompt-parts.test.ts`, `scripts/gates/behaviour-renames.json`, and `docs/prompts.md` (regenerated via `bun scripts/gen/prompts-doc.ts`)
- `apps/server/src/wire/answer-blocks.ts` (`blockSplitter` strips standalone `life:visual:loading` lines and fires `on.opening?.("visual")`)
- Tests: `apps/server/src/wire/answer-blocks.test.ts`, `apps/server/src/agent-service/main-session/main-session-blocks.test.ts`
- Consumers verified (no change needed): `main-session-lines.ts` (`opening` -> `block_loading`), `checkedTextOf` (uses `blockSplitter`, so marker is stripped from stored/replayed text too), iOS `LifeThread.swift` / `ThreadView.swift`.

## Approach (ponytail ultra)

1. **Prompt (`prompts/main-session.v22.md`, `agent-packet.ts`):** Add one short sentence in the `life:visual` paragraph: right before opening a ```` ```life:visual ```` fence, write `life:visual:loading` on its own line (so the app can show the loading canvas immediately while the card builds).
2. **`blockSplitter` (`apps/server/src/wire/answer-blocks.ts`):**
   - Constant `VISUAL_LOADING_MARKER = "life:visual:loading"`.
   - When `isLineStart` and `!fence`, hold partial line chunks while `trimmed.length > 0 && VISUAL_LOADING_MARKER.startsWith(trimmed)` (where `trimmed = all.replace(QUOTE, "").trimStart()`) so a chunk-split marker (e.g. `"life:vis"` + `"ual:loading\n"`) never leaks as words. Ordinary prose (`"Life ..."`, `"life is ..."`) fails `startsWith` immediately and streams unheld.
   - In `take(whole)` when `!fence`: if `whole.replace(QUOTE, "").trim() === VISUAL_LOADING_MARKER`, strip it (never emit to `words`) and set `pendingVisualLoading = true`.
   - At the end of `push(chunk)`:
     - If `fence` is still open, not notified, and `!fence.close.test(line.replace(QUOTE, ""))`: mark notified; if `fence.kind !== "visual" || !visualLoadingNotified`, call `on.opening?.(fence.kind)` (and set `visualLoadingNotified = true` if `visual`).
     - Else if `pendingVisualLoading && !visualLoadingNotified && !closedVisualInChunk` (and not sitting on a closing visual fence at EOF): set `visualLoadingNotified = true` and call `on.opening?.("visual")`.
     - Reset `pendingVisualLoading = false` when a `visual` block closes (`on.block`), and reset `visualLoadingNotified = false` when a `visual` block closes or on `end()`.
   - In `end()`: if `!fence && line.replace(QUOTE, "").trim() === VISUAL_LOADING_MARKER`, drop it silently (never leak raw marker at EOF).
   - Inside an open fence (`if (fence)`): marker check never runs, so `life:visual:loading` inside a block body is untouched.
3. **Graceful fallback:** If a model omits `life:visual:loading`, streaming models still trigger `opening` on ```` ```life:visual ```` and buffered models still suppress the 0.5 s glitch.

## Verification

- `bun test apps/server/src/wire/answer-blocks.test.ts apps/server/src/agent-service/main-session/main-session-blocks.test.ts apps/server/src/agent-service/main-session/main-session-lines.test.ts` covering:
  - `life:visual:loading\n` in chunk 1 followed by buffered `life:visual` in chunk 2 -> `opening:visual` fires on chunk 1 (once), `block:visual` on chunk 2, zero leaked marker text.
  - `life:visual:loading` split across chunks (`"life:vis"`, `"ual:loading\n"`) -> stripped, `opening:visual` fires once.
  - `life:visual:loading\n` followed by streamed ` ```life:visual\n ` -> `opening:visual` fires **once** (no duplicate).
  - Buffered single chunk containing BOTH `life:visual:loading\n` and complete `life:visual` (with `\n` or EOF) -> stripped, `block:visual` emitted, NO `opening:visual`.
  - Ordinary prose starting with `"life"` (`"life is good\n"`, `"Life is good\n"`) -> emitted normally as words.
  - Trailing `life:visual:loading` at EOF without newline -> stripped, never leaked.
  - `checkedTextOf` strips `life:visual:loading` from stored/replayed replies.
- `bun scripts/gen/prompts-doc.ts`, `bun run lint:changed`, `bunx tsc --noEmit`.
- Independent Astra plan review + PR review, merge to `main`, and `./tools/build-and-swap.sh`.

## Milestones

- [x] Plan approved by Astra (whitespace/CRLF guard, `end()` reset, and `lastStep` reset on `block_loading` folded in) · D01
- [x] Bump `main-session.v21.md` -> `v22` + `agent-packet.ts` + `prompt-parts.test.ts` + `behaviour-renames.json` + `docs/prompts.md` · D02
- [x] Implement `life:visual:loading` marker in `blockSplitter` + `main-session-lines.ts` + tests · D03
- [ ] Astra PR review, merge to `main`, and swap `Life.app` · D04
