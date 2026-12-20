# Keep recall useful and make retries safe [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/whole-repo-quality-audit

## Decision

Preserve everything the owner can recall unless they explicitly ask Life to forget it. Let agents use ordinary search and judgment. Keep authority, exact deletion scope, custody of audio and proof of external actions in code. The goal across the batch is fewer maintained production lines and fewer ways to do the same thing.

The numbers below refer to the audit at `8634c96e76`. Its cited files were unchanged at local main `7d5816cabb`. The overlap, snapshot size, restore mismatch and task call count have synthetic evidence. The other failure paths need focused reproductions. These are engineering hypotheses, not reports of personal data loss. Before each change recheck current main and active work, reproduce through a real caller with synthetic data, and drop work already solved.

Start with the exact-scope tests. Then prioritize risk of losing data, repeating an action or exceeding permission. Treat speed improvements as a separate benefit. A finding earns a change only with a failing example and a simpler or safer outcome for a current caller.

## Milestones

- [x] Forget · Honor only the requested scope across memory, replay and the phone (1, 2, 6, 7).
- [x] Recordings · Protect the right pendant, the last audio copy and the recoverable backup (3, 5, 4).
- [x] Continuity · Keep one ask, one outcome and a restartable restore (8, 12, 11).
- [x] Actions · Keep permissions and ownership through uncertain writes, and simplify reads (9, 10, 13).
- [x] Finish · Count what disappeared, check behavior and leave unrelated cleanup out (14).

## Forget

### Exact scope

Keep `delete_from_memory` and the existing CLI, main session and iOS instruction callers. Keep `refs` for whole items and `cuts` for phrases.

- In `delete-from-memory.ts`, separate whole IDs from the set used to find dependent material. Reject whole and partial deletion of the same canonical ID in one request. Preserve owner authority, locking and one append-only correction. No new request format or extra human prompt.
- In `deletions.ts`, validate overlapping cuts from one request against the same input before blanking. Keep offsets, newlines and changed-text protection. Preserve earlier cuts, including later requests made against already blanked text. Prove both orders, duplicate ranges, separate requests, voice aliases, an edited source and a stale or broadened confirmation.
- The whole source text enters copy matching only for a whole deletion. Hide genuine derivatives and cited copies. Identical wording by itself is a candidate for the agent to inspect, never authority to wipe an independent record. Surface ambiguous matches in the preview so the agent can resolve scope from the owner's words using existing references. Never claim unresolved copies are gone. Keep current privacy protections for unlinked copies until this distinction is proven on the actual records.
- Preview, confirm and write the same IDs and cuts, including all affected thread copies and matter events. A newly affected ID requires a fresh preview. Avoid echoing scrubbed text in the preview response. Test a genuine copy, an unrelated instruction, thread and matter event with identical wording, and a new match between calls. Verify search, derived reads and downstream to-do withdrawals. Preserve existing regression coverage.

For a partial deletion, match word-only candidates by ID. Accept individual `mev_…` and `quiet:…` IDs in `refs` only if found among that request’s current matching copies. Separate those selectors before ordinary target resolution. Reject stale, unrelated and standalone selectors. Show ID, kind and impact (including a matter opening) without repeating the words. Confirm the selected subset and the remaining candidate IDs in the digest. Test selecting one of two identical neighbors, swapping it after preview and confirming an unrelated selector cannot expand scope. Whole-item deletion keeps existing copy protection.

### Remove redundant options

Retire deletion-only `about` search and its text parser after proving the same callers can find the same references with `search`. Remove the misleading `withSources` choice from new tool requests, keeping the record schema and past intent intact. Reject unsupported fields explicitly. Update callers, tool help, fixtures and docs together. Check for external contracts first. Life hides memory content, it does not purge originals, archives or backups.

### Reconnect without resurrection

- Prefer retaining only in-flight asks in `main-session.ts`. Check deletion before any replay, even before background cleanup. Stored replies currently omit action receipts. Prove receipts, live joins, files, progress, steers and stop survive before removing the settled cache. Otherwise keep it and guard replay. A deleted key must neither return its text nor dispatch again.
- In `readLifeConversation` and `LifeThread`, include deletion changes in normal refresh validation even when the latest page is unchanged. Use deleted entry IDs and, for the paired phone, original ask keys to reconcile retained history **and** local asks. Evict matching files, answered, stopped and failed rows, cancel their retries and ignore stale writes. Preserve unrelated work and genuinely unsent asks. Absence from a page proves nothing.
- Test a week-old entry, a lost response before the phone learns the entry ID, an unsent neighbor and a late response. After refresh and offline restart the deleted row cannot appear or resend. An offline device learns of deletion only on sync.

## Recordings

- **Android pairing.** Use the recorder sheet to confirm a new device once before the first read or advance. Reconnect automatically to the saved device only. Test zero, one, two, saved-but-absent and cancelled selection. No background first-match pairing or fallback to another band.
- **Android upload.** Keep the outbox until a verified success. Check duplicate page bytes at the stored object's offsets in the voice server, including mixed batches and differently grouped retries. Reuse verified storage where repair is safe. Otherwise return a retryable failure and retain the phone copy. Reserve HTTP 409 for genuinely different bytes because it triggers rebanding. Test missing, corrupt and healthy objects, failed repair and concurrent commits.
- **iPhone snapshots.** Keep the existing file upload. The server buffers the body and caps both snapshots and packs at 64 MiB. Test a bounded, file-backed snapshot request through every size limit and reuse `keepRaw` with its hash check. Keep pack limits. Use the measured 74.4 MiB fixture and a larger growth case. Prove restore, bounded memory, interrupted transfer, bad hash, full disk and retry without starving packs. Keep the last good backup until replacement is verified. No chunk protocol unless the existing route demonstrably cannot carry the file.

## Continuity

- **Interrupted asks.** Route uncertain connector failures through the phone's existing same-key reconnect. A distinct intentional ask still gets a new key. Drop the stream after dispatch and after completion. Count one action, recover the original outcome and never automatically rerun a claimed turn. Keep a deliberate continuation available for a proven interruption.
- **Spoken answers.** Save the obligation in the existing thread push queue with the answer or failure in one transaction. Reuse the current sender and collapse ID. Test a restart immediately after commit, a slow receipt, a deleted ask, a failed push and a steered answer. The receipt must never replace a newer outcome. No second dispatcher.
- **Restore.** Reuse the verified staged copy and destination path rewrite to recognize an already installed agent database. Keep refusal for unrelated files and occupied data. Interrupt after state installation, retry the same export, verify relocated paths and counts, then prove a modified destination is refused without writes. Exercise macOS and Windows path rules.

## Actions

### Automatic reminders

Use the existing intent and outcome records for both backends. Count each unresolved automatic write once against its original day's limit. Never retry by default or claim a manual item by title.

- A confirmed creation follows the existing removal veto. A definitive failure releases its reservation. An uncertain result stays unknown until reliable provider evidence resolves it.
- If identity cannot be recovered, report why through existing status and suspend only automatic adds under that grant. The existing explicit re-enable action starts a fresh grant. It cannot reset today's cap, replay the old observation or erase the history. Never expire a possible removal veto by timeout. Apply the same rule to outstanding intents on first run, respecting later explicit grants.
- Prove timeout before and after creation, preexisting uncertainty, removal, day rollover, re-enable, unrelated manual work throughout and a different eligible automatic item after recovery. Keep permission checks for speaker, list and instruction source.

### Calendar and task reads

- **Appointments.** Reuse the existing creation record and notification path when sync finds exactly one verified Life-owned occurrence after a lost response. Respect prior refusal, edits, recurrence and removal. Test duplicate and foreign matches, repeated sync and Remove. Never infer ownership from a title or retry a send.
- **Google Tasks.** Page lists completely and split live and deleted tasks from one complete pass over each eligible list. Preserve Reminders behavior. Exercise 101 lists, multiple pages, subtasks, completed items, repeated tokens and partial failure. Incomplete reads must never imply removal. Compare calls on the same 250-task fixture against eight previously observed.

## Finish

Leave the duplicated sign-in rules alone for now. The existing shared package is for wire types. Creating a module or expanding that boundary solely to save lines buys little. Revisit when either client's policy actually changes.

Use focused tests at each step. Run Android checks separately from the root gate. Record untested hardware, platforms and providers. Compare production additions and removals against each change's base, separately report tests, generated output and docs. Count removed branches and duplicate reads. Rework net growth before calling the simplification done. Never trade away safeguards, regressions or useful recall to hit a number.

## Outcome

The independent plan review and scoped rechecks resolved copy selection, phone reconciliation and uncertain reminders. All implementation milestones have focused synthetic proof. The settled answer cache stays because it holds action receipts. Android requires one confirmation even for a previously automatic selection. The host's existing 128 MiB body limit bounds snapshots. Pack uploads stay at 64 MiB.

- The deletion parser and source option, redundant reads of messages, dependencies and action logs, and the second task pass are gone. The sign-in boundary stays. Maintained production code fell by 87 lines. Tests and fixtures grew by 769 lines. OpenAPI line count stayed flat.
- The combined checks passed deletion, restore, connector, phone, action and layer cases, 13 Swift tests, 8 Android tests, type checking and loopback restores at 74.4 and 120 MiB. The 250-task fixture needs four reads instead of eight.
- Review caught a missing link from withdrawn cards to thread copies, mixed whole and partial quote handling, and a misplaced thread query. Regression checks and SQL ownership now pass.
- Root lint reports errors in untouched speaker, naming cache and wake model files. No live data, device, Windows host, live provider, production release or migration was exercised. Windows-origin restore paths used synthetic fixtures.
