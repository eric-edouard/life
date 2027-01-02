---
title: "To-do list"
description: "Syncs to-do items with Apple Reminders or Google Tasks and attributes each change to Life or the owner."
code:
  - apps/server/src/core/file-trigger.ts
  - apps/server/src/core/proc.ts
  - apps/server/src/host/acts/change-todo-item.ts
  - apps/server/src/host/http/tools/todo-list-tools.ts
  - apps/server/src/host/matters/correct-matter.ts
  - apps/server/src/host/watcher/todo-list-changes.ts
  - apps/server/src/host/watcher/todo-list-read.ts
  - apps/server/src/memory/identity/unit-names.ts
  - apps/server/src/memory/matters/matter-controls.ts
  - apps/server/src/records/ledger-entry.ts
  - apps/server/src/todo-list/README.md
  - apps/server/src/todo-list/apple-reminders.ts
  - apps/server/src/todo-list/backend.ts
  - apps/server/src/todo-list/contract.ts
  - apps/server/src/todo-list/google.ts
  - apps/server/src/todo-list/todo-items-from-ledger.ts
  - scripts/gates/todo-list-writers.test.ts
---

To-do sync keeps Apple Reminders or Google Tasks aligned with Life so items Life adds appear in the owner's list app and items the owner checks off there close automatically in Life.

Because external list apps expose only current state—and can respond slowly or drop responses—attributing each change is the central design problem. If Life mistook its own write for an owner edit, it could close unfinished work. Life avoids this by logging its intent to a local ledger before calling the list app; any state difference absent from that ledger came from the owner.

To-do sync is off until the owner picks a backend (connecting a Google account during setup selects Google Tasks if no backend was chosen). Apple Reminders is Mac-only, using Life.app's bundled EventKit helper against Reminders' local store. Life uses one backend at a time and modifies the list only on the owner's words or tap. Automatic adding is a separate permission that is off by default.

## Backend capabilities

| Feature | Apple Reminders (macOS) | Google Tasks |
| --- | --- | --- |
| Due date | Yes | Yes (day only) |
| Timed alarm | Yes | No |
| Recurrence | Yes | No |
| Sections and list moves | Yes | No |
| Restore removed item | Yes | No |
| Poll interval | Local file watch (5s check, 3s debounce) + hourly full read | Every 1 minute |
| Shared lists | Skipped (unknown status treated as shared) | No sharing metadata available |

## Steps

1. **Owner request** (Owner): The owner asks for a list change in words, or marks a matter done, dropped, or open again.

   Life supports adding, editing, ticking, unticking, removing, and restoring items, storing the owner's words with every change. Ask Life, registered agents working on owner-assigned work (quoting the owner's words), and connected apps (including ones paired as agents) can pass along the owner's request. Items linked to a matter move with it: marking a matter done ticks its items, and dropping it removes them. See [Matter tracking](matters.md).

2. **Backend capability check** (Computer): Rejects any change the chosen backend cannot store before writing anything.

   Life never silently drops unsupported fields: an item set for "tomorrow at 15:00" is refused on Google Tasks rather than saved without its alarm, allowing the agent to offer an alternative. Nonexistent calendar dates and hours skipped or duplicated by daylight-saving transitions are also refused.

3. **Duplicate check** (Computer): Skips adding an item if an open item with the same title already exists or if an earlier write attempt is still unconfirmed.

   Titles are compared case-insensitively and without Latin accents, keeping letters and digits across all scripts, against Life's own ledger rather than the external app (which can lag by seconds). A single lock serializes writes across all Life processes, and an automated test enforces that only one function writes to the list—preventing a past concurrency bug that created 147 duplicate items.

4. **Pre-write intent log** (Stored locally): Appends an intent line to Life's ledger before calling the list app.

   If the computer stops mid-write, the ledger records that a write was attempted with an unknown outcome, preventing Life from later mistaking the resulting item for an owner edit. Values Life attempted to write count as Life's own until the app confirms actual state.

5. **Backend write** (Computer): Executes the change in Reminders or Google Tasks through a helper and records the before/after state or error.

   For Reminders, Life stores a second persistent identifier because moving an item to another list can change its primary ID. Multi-part updates can return "partly saved" (for example, if item creation succeeded but section assignment failed). After any dated write, Life reads the item back and reports the exact date and alarm stored.

6. **External to-do app** (Outside service): Holds the items in Apple Reminders or Google Tasks across the owner's devices.

   The external app is the owner's surface and sync target, not the sole source of truth: Life's ledger retains the full item state even when list sync is turned off. Google Tasks stores titles at Google; Reminders stores them wherever the owner's Reminders sync.

7. **List polling** (Computer): Reads Reminders within seconds of local store changes and polls Google Tasks every minute, skipping shared lists.

   On macOS, Life checks Reminders' local files every 5 seconds, waits 3 seconds after a change, and reads—plus a full read every hour to catch anything missed. Shared Reminders lists (or lists whose sharing status cannot be determined) are skipped so another person's items are never read. Google Tasks is polled every minute.

8. **Change attribution** (Computer): Compares each item against Life's last recorded write; any unexplained difference is attributed to the owner.

   Items Life modified within the past 30 seconds are skipped temporarily because Reminders surfaces changes roughly 2 seconds late, then checked once that window passes. Values from an unconfirmed write are accepted as-is rather than attributed to the owner. Ticked or deleted items count as closed by the owner; items that vanished without being ticked or deleted (such as moving to a shared list) close nothing. The first read baselines the entire list so existing items are not treated as new changes.

9. **Append-only ledger** (Stored locally): Appends every change to one ledger file—Life's changes with the owner's quoted words, direct owner edits without.

   Omitting quoted words from app-originated edits ensures a to-do item can never be mistaken for an instruction or request. Life computes the current list from this ledger so agents and the daily overview read it immediately without waiting on the external app.

10. **Matter step update** (Computer): Immediately closes the matching matter step when an item is ticked (done) or removed (dropped).

    This runs immediately without waiting for the nightly run and requires no AI model because the owner's action is direct evidence. If another step remains open, the matter stays open; if the item merely vanished from the list, the step stays open. See [Matter tracking](matters.md).

## Other paths

- **Automatic adding** (Computer): Off by default. When permitted, Life adds a highest-importance current to-do or promise spoken aloud in the owner's recognized voice, using the recorded sentence as the reason (never assistant words). Capped at 20 items per day and never written to a shared list. The permission turns itself off if the owner deletes an automatically added item or if Life cannot confirm one, staying off until the owner re-enables it. See [Message triage and agent start](attention.md).
- **Unconfirmed write timeout** (Computer): After 1 minute without a backend response, the outcome is marked unknown rather than failed and is never retried automatically (to prevent duplicates). The intent stays open in the ledger, the agent is told the write may have succeeded, and new items with the same title are blocked for 1 hour until a subsequent read resolves the state.
- **Direct owner edit** (Owner): Ticking, editing, adding, or removing items directly in Reminders or Google Tasks updates title, note, date, list, priority, and state in Life's ledger. Direct edits record list state only: adding an item titled "Reply to contact" never causes an agent to draft a message.

## Next steps

- [To-dos, reminders and calendar (Privacy and security)](../../matters-and-plans/to-dos-reminders-and-calendar.md#privacy-and-security): what data is read, stored, and shared for to-do sync
- [How it works](../how-it-works.md): full index of Life's architecture and data flows
