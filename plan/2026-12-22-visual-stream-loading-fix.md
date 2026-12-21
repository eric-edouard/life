# Visual Streaming & Buffered Loading Glitch Fix [REVIEWING]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/visual-stream-loading-fix
Work-Outcome: Streaming models deliver `text-delta` chunks from empty-started `assistant_message` items without drops, and buffered single-chunk `life:visual` replies never flash a transient `block_loading` glitch.

## Goal & Root Cause

Live trace of a `codex:gpt-6.3-astra` visual turn showed two distinct issues:
1. **Buffered `life:visual` flashes a ~0.5 s loading glitch:** Codex held the entire 5,850-char ```` ```life:visual ... ``` ```` block until the closing fence landed, then delivered it in one chunk. `blockSplitter` (`apps/server/src/wire/answer-blocks.ts`) fired `on.opening("visual")` and `on.block(...)` 1 ms apart in the same `push(chunk)`, so iOS flashed `VisualLoadingCanvas` briefly before `done` swapped in `RichVisualView`.
2. **Empty-start `assistant_message` drops all `text-delta` chunks:** In `apps/server/src/agent-service/runtimes/t3/t3-run-events.ts`, when `onItem` sees a new `assistant_message` with `text: ""` (or `undefined`), `words(i.id, "")` skips `published.set(i.id, "")` because `0 > 0` is false. Every subsequent `text-delta` at `offset: 0` then fails `before !== undefined` and is silently dropped until a full `turn-item.updated` arrives.

## Affected Callers & Files

- `apps/server/src/agent-service/runtimes/t3/t3-run-events.ts` (`onItem` for `assistant_message`) + `t3-run-events.test.ts`
- `apps/server/src/wire/answer-blocks.ts` (`blockSplitter`) + `answer-blocks.test.ts`
- `apps/server/src/agent-service/main-session/main-session-blocks.test.ts`
- Consumers verified (no change needed): `apps/server/src/agent-service/main-session/main-session-lines.ts`, `apps/ios/Kit/Sources/LifeThreadState/Thread/LifeThread.swift`.

## Approach (ponytail ultra)

1. **`t3-run-events.ts` (`onItem`):** When `i.type === "assistant_message"`, initialize `if (!published.has(i.id)) published.set(i.id, "");` before calling `words(i.id, i.text ?? "")`. Preserves monotonic/prefix guards on `text-delta` and snapshot deduplication while allowing `offset: 0` deltas to stream immediately.
2. **`answer-blocks.ts` (`blockSplitter`):** Track `notified: boolean` on `fence`. Remove the immediate `on.opening?.(kind)` inside `take()`, and instead fire `if (fence && !fence.notified && !fence.close.test(line.replace(QUOTE, ""))) { fence.notified = true; on.opening?.(fence.kind); }` once at the end of `push(chunk)`.
   - Streaming model: opening fence arrives in chunk 1 (`fence` still open at end of `push`) -> `opening` fires once immediately.
   - Buffered model (trailing newline OR closing fence at EOF without trailing newline — Astra plan review catch): `fence` is either already `null` or `line` already matches `fence.close` after quote removal -> `opening` never fires, zero glitch.
   - Multi-block chunk: closing fence #1 and opening fence #2 in one chunk -> `opening` fires once for the still-open fence #2.
3. **No new tool / no prompt hobbling:** Keep the zero-hobble `block_loading` hook; no prompt or iOS changes.

## Verification

- `bun test apps/server/src/agent-service/runtimes/t3/t3-run-events.test.ts apps/server/src/wire/answer-blocks.test.ts apps/server/src/agent-service/main-session/main-session-blocks.test.ts apps/server/src/agent-service/main-session/main-session-lines.test.ts` — 38 pass, 0 fail.
- `bun run lint:changed` — 5 changed files clear.
- `bunx tsc --noEmit` — 0 errors in changed files (27 inherited pre-existing errors on `origin/main`).

## Milestones

- [x] Plan approved by Astra (with EOF closing-fence guard folded in) · D01
- [x] Fix `t3-run-events.ts` empty-start `text-delta` drop + tests · D02
- [x] Fix `blockSplitter` buffered `opening` suppression (trailing newline & EOF) + tests · D03
- [ ] Astra PR review, merge to `main`, and swap `Life.app` · D04
