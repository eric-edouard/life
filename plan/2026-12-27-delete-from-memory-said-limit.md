# Fix `delete_from_memory` `said` cap and saved-line removal [REVIEWING]

Created: 2026-12-27
Updated: 2026-12-27
Branch: t3/investigate-memory-save-error
Work-Outcome: Opening "Saved to memory" and removing saved lines, long instructions, or long deletion asks (>300 chars) succeeds cleanly without Zod `<=300` rejections, and deletion requests' raw `said` text is hashed before writing `instruction.quote` in `memory/ledger.jsonl`.

## Problem

When the owner dictates a >300-character note saved via `save_owner_words_to_memory` (which allows up to 8,000 chars) and taps the **Saved to memory** receipt row:

1. `SavedWordsSheet` (`apps/ios/Life/Thread/SavedWordsSheet.swift:22`, `apps/android/app/src/main/kotlin/com/ericedouard/life/thread/SavedWordsSheet.kt:76`) immediately runs `removal.read()` (`delete_from_memory` preview) passing `said: words` (the full saved text).
2. `DeletionRequest` (`apps/server/src/memory/delete-from-memory.ts:166`) is the only owner-words tool schema in the server still capped at `said: z.string().trim().min(1).max(300)` (all other owner-words tools accept 2,000–8,000 chars).
3. Zod rejects the preview call with `Invalid arguments: ✖ Too big: expected string to have <=300 characters → at said`, which renders as a red error directly inside the "Saved to memory" sheet and blocks Remove.
4. The same 300-char cap also breaks deleting instructions >300 chars (`OwnWords.swift:121`, `InstructionsModel.kt:131`, where `MOST_TEXT = 2000`) and hobbles main-session/connector `delete_from_memory` calls when quoting a >300-char spoken/typed deletion ask.
5. In `apps/server/src/host/acts/deletion-door.ts:94-95`, when a deletion removes associated to-do items, raw `said` is passed to `removeTodoItems` → `memory/ledger.jsonl` (`instruction.quote`), even though `deleteFromMemory` (`delete-from-memory.ts:855`) explicitly hashes `said` (`digest("sha256", request.said, 16)`) so raw deletion requests are not persisted there. (Existing ledger history and removed to-do items' `before` snapshots in `backend.ts` remain untouched.)

## Affected callers

- Server schema & door:
  - `apps/server/src/memory/delete-from-memory.ts` (`DeletionRequest.said`)
  - `apps/server/src/host/acts/deletion-door.ts` (`deleteFromMemoryAndTodoItems` → `removeTodoItems`)
  - `apps/server/src/agent-service/registered-agent-tools/shared-write-digests.json` (`delete_from_memory` tool schema digest; Strict path under `apps/server/src/agent-service/**`)
- Phone apps (iOS & Android parity):
  - `apps/ios/Life/Thread/SavedWordsSheet.swift`
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/thread/SavedWordsSheet.kt`
- Unaffected stored shape:
  - `apps/server/src/records/correction.ts:289` (`Correction.said` stays `max(300)` because `deleteFromMemory` always writes the 16-char SHA-256 digest; zero migration needed).

## Proposed approach (smallest complete change)

1. **Server (`apps/server/src/memory/delete-from-memory.ts:166`)**: Raise `DeletionRequest.said` from `.max(300)` to `.max(8000)`, matching `SaveOwnerWordsToMemoryInput`, `correct_memory`, `change_todo_item`, `change_directory_entry`, and other owner-words tools. This immediately fixes already-shipped iOS/Android builds for saved lines (up to 8,000 chars) and instructions (up to 2,000 chars), and unhobbles main-session/connector deletion quotes.
2. **Server (`apps/server/src/host/acts/deletion-door.ts:94-95`)**: Pass `digest("sha256", said, 16)` (matching `delete-from-memory.ts:855`) to `removeTodoItems` so raw deletion requests (`said`) do not enter `instruction.quote` in `memory/ledger.jsonl`, while still satisfying `AskedChange.said` (`min(3)`). Existing ledger history and removed to-do items' `before` snapshots (`backend.ts`) are preserved as-is.
3. **Server digest (`apps/server/src/agent-service/registered-agent-tools/shared-write-digests.json`)**: Update the `delete_from_memory` digests (`agentTool` and `connector`) for the intentional `maxLength: 8000` schema change.
4. **Phone apps (`SavedWordsSheet.swift` & `SavedWordsSheet.kt`)**: Pass `"Remove"` instead of `words` as `said` to `removeSavedLine` (matching `delete-saved-line.test.ts` and `ScreenToday`'s tap label), avoiding echoing up to 8KB of saved text back over the wire and ensuring even a >8,000-char saved line remains removable.

## Verification

- `apps/server/src/memory/delete-from-memory.test.ts`: assert `DeletionRequest` accepts 400–8,000-char `said` and rejects >8,000-char `said`.
- `apps/server/src/host/acts/delete-saved-line.test.ts`: end-to-end saved-line preview + confirm through `delete_from_memory` (connector MCP RPC) with a >300-char saved line and `said` equal to those full words (reproducing the exact shipped-phone call), plus verifying that when a deletion removes to-do items both the `intent` and `ok` ledger entries record the 16-char digest (never raw `said`) in `instruction.quote`. Keep all existing phone-only authorization and stale-confirmation tests intact.
- Focused local server tests: `delete-saved-line.test.ts`, `delete-from-memory.test.ts`, `deletion-door.test.ts`, `shared-writes.test.ts`, `mcp-compat-gate.test.ts`, `behaviour-baseline.test.ts`.
- Hosted `Static checks (Linux)` green on the PR head before landing, plus independent Strict PR review (`work-on-code`).

## Milestones

- [x] Independent plan review · P01
- [x] Server + iOS/Android fix and regression tests · P02
- [ ] Focused tests, PR, and Strict PR review · P03
- [ ] Land on main and verify intent · P04
