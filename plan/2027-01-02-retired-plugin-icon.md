# Stored plugin cards lose the retired microphone icon [DONE]

Owner's yes of 2 Jan 2027: remove the microphone icon from the stored cards, with a backup.

## Cause

`892642524e` (#6815) removed `microphone` from `PLUGIN_FACT_ICONS`. The approval cards of the two live voice plugins were
already stored with it in `memory/requests-for-owner.jsonl`, and `convert-live-voice-plugins.ts` converts the plugins, not
their cards. `PluginFact.icon` is a strict enum and `readLogSince` refuses the whole log on one bad line. An index that read
the lines before the removal hides it; any read from line 1 (a restore, another computer, a new index version) fails, and no
request can be read. On the live log: 2,667 lines, 3 refused, all for this icon, all three cards closed.

## Change (category C, `.claude/rules/memory.md`)

1. `host/updates/convert-retired-plugin-icons.ts`: an `asked` line's `plugin.facts[].icon` of `microphone` becomes
   `chat`. The row's words stay: what the card said he agreed to is a record. Every other line stays byte for byte, in
   order, a cut last line included.
2. Before writing, every whole line of the result must parse as `SubmittedRequestEvent`; else nothing is written, since a
   new file is read again from line 1.
3. Under the locks of the folders it was given (never the globals: a staged restore has its own), memory's first, then the
   owner requests': read again, copy to `<state>/migrations-backup/`, `writeWhole`, then `commitMemory`. A failed commit is
   logged: the night commits memory. Either lock held by a run: logged, and the next start converts; Life never waits.
4. `startup-admission.ts` runs it at Life's start and on a staged restore (no commit there), counted among the pending
   steps. Only a line that holds the icon counts: an unrelated unreadable line asks for nothing. Its failure is its own: it
   is logged and Life starts. A checkout never converts the app's state or data folder.
5. Named in `memory-writers.json`, `NOT_APPENDS` (`memory-writers.test.ts`), `memory.md` and `rollback-shape.ts`.

Skipped: taking the icon back into the enum (a shim), a reader that forgives unknown icons, making `icon` optional.

## Checks

- A log with such a card fails a fresh index read before, and reads whole after; an index already synced reads it again.
- Other lines and a cut last line byte for byte the same; a second run writes nothing.
- A log with another unreadable line, and a log with none of these cards: untouched.
- Either lock held: untouched, and Life starts.
- Startup converts, backs up and commits; a staged restore converts without a commit and without the live locks.
- A private copy of the live log: 3 lines changed, 0 refused. After the update is installed: the same read-only count live.

## Review

Plan review of 2 Jan 2027 on `b82e1fe323`: cause, layer and lock order confirmed; three gaps (whose locks, the writers'
gate, a held lock and unrelated bad lines), all folded in above.

## Milestones

- [x] Conversion, review, merge · M1 (2027-01-02)
- [x] Installed and counted on the live log · M2 (2027-01-02)
