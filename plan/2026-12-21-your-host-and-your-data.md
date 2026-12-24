# Your host and Your data [IMPLEMENTING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/host-sleep-settings
Thread: Host Power and Device Settings
PRs: pending

## Objective

Life's host acts as an always-on server by default, and the owner (any pilot user) controls it from the phone.
Two new Settings sections, both server-driven like every other (`setting-rows.json` → `read_settings` → iPhone):

- **Your host** (replaces the `mac` section; Mac and Windows): never sleep, sleep now, unlock from phone, plus the
  existing open at login, update checks, backup and `agentService.keepAwake`.
- **Your data**: every source, connected now or before, what it holds and since when, and "Hide from memory" per source.

## Owner decisions (21 Dec 2026, in this thread)

1. Never sleep is a user setting, preselected **on** in onboarding; the default goal is an always-on server, lid closed
   included. Users control the machine remotely.
2. Wipe = hide it from memory everywhere, keep the raw archive, reversible.
3. Unlock from iPhone is an opt-in Mac setting. See [the Unlock plan](2026-12-23-unlock-options.md).
4. The owner checks never sleep and Unlock on his Mac after landing.

## Part 1: Never sleep and Sleep now (this branch)

Approach (the owner's own `clamshell` tool, already running on his Mac, proves it):

- macOS: one admin prompt at setup installs `/etc/sudoers.d/life` allowing exactly `pmset -a disablesleep 0|1` for the
  user. Life then runs `sudo -n pmset -a disablesleep <0|1>` to match the setting, and reads the truth back from
  `pmset -g` (`SleepDisabled`). No privileged daemon.
- Failsafes copied from clamshell: on battery at ≤10% or thermal state critical, Life lifts never sleep until power
  returns, and the row says why. Display sleep stays normal.
- Windows: `powercfg` lid action "do nothing" plus standby timeout 0 on AC and DC for the active scheme, read back
  with `powercfg /q`. Admin need to be verified on a Windows host; if needed, the one prompt is setup's.
- Sleep now: `pmset sleepnow` (macOS) / `rundll32 powrprof.dll,SetSuspendState` (Windows), from the phone, with a
  confirm that says the phone loses the host until it is woken at the machine.
- No Wake button: a sleeping host can't hear the phone (no honest remote wake off the home network).
- Setting `host.neverSleep` (default true). The row shows live state ("Awake · on power · lid closed" / "Sleep lifted:
  battery 9%"). Missing sudoers rule → the row shows a `macStep` to grant it once at the Mac.
- On setting off or Life uninstall: `disablesleep 0`, remove the sudoers file.
- The owner's `clamshell` tool stays (his ruling, 21 Dec 2026): Life lifts only a hold it placed itself, so either keeps
  the host awake and it sleeps only when both are off. No code for clamshell itself.

Callers: `setting-rows.json` (section rename `mac` → `host`, new rows), `core/settings.ts` schema, settings gate apply
hook (`host/status/app-answer.ts` pattern used by `openAtLogin`), onboarding setup defaults, iPhone section icon map
(`SettingsScreen.swift`), Windows supervisor, `docs/product.md`, `docs/glossary.md`, `SECURITY.md` (an admin rule now
exists on the host), `voice-quiet` StayAwake stays (it covers idle sleep without the admin rule).

Checks that would expose a wrong result: unit tests for the pmset/powercfg parse and the failsafe decision; on his Mac,
toggle off/on from the phone and read `pmset -g` `SleepDisabled`; lid closed on battery keeps the connector answering.

## Plan review (Fable 5.2, 21 Dec): PASS WITH FIXES, resolved

- PR review (21 Dec): the watcher stops with Life, so "Quit Life" lifts Life's own hold (`settings never-sleep lift`) and the watcher matches at once on start; Sleep now keeps `sleptAt` and holds again only after his input (`HIDIdleTime`); Windows reads values in any language and never saves a made-up one; `isGranted` reads Life's own rule file.
- Owner of the stuck-awake state: the server's watcher (Life.app's supervised child, restarted on a crash; the Windows supervisor on
  Windows) applies `host.neverSleep`, so a crash restarts the guard. It reconciles at start and every tick, lifts on
  graceful stop, and lifts when the battery is ≤10% unplugged or `pmset -g therm` reports a warning; battery is the
  real guard, the row's copy names the heat risk. Drag-to-Trash leaves `SleepDisabled 1` and the rule: the docs'
  removal steps name both (no hook exists for that).
- Authority: `host.neverSleep` rules `typed` + `disable` (only his own tap turns it off; no agent or spoken words).
  Sleep now: a new connector tool `sleep_host`, his phone token only, with the confirm tap, never an agent; listed in
  `acts-and-sends.md` and the glossary in the same PR. His yes: "we should be able to put to sleep" (21 Dec).
- sudoers: two literal lines, `/usr/bin/pmset -a disablesleep 0` and `... 1`, NOPASSWD, his user only, checked with
  `visudo -cf` before install as root:wheel 0440, file `/etc/sudoers.d/life`. Installed by a `macStep`
  (`neverSleep`) through `do shell script … with administrator privileges` from Life.app; never from launchd.
- Sleep now while never sleep is on: lift (`disablesleep 0`), `pmset sleepnow`, the watcher re-asserts on wake.
- Windows: suspend via PowerShell `SetSuspendState('Suspend')`; store prior lid/standby values and restore them on off
  and in Velopack's uninstall hook; reconcile against the active scheme each tick.
- Rename `mac` → `host` reaches setting-sections.ts, mac-step-catalog.ts, host-platform-windows.ts, settings-gate
  test, wire fixtures, health map, generated catalog files, SettingsScreen.swift; one PR.
- `agentService.keepAwake` moves to Your host with copy that no longer claims the lid sleeps it.
- SECURITY.md agents' powers: agents can't reach sudo beyond the two literals, nor sleep the host.
- Part 3 needs its own approval: a source-wide `deleted` correction is a new stored shape, and re-reading every
  touched day is heavy spend. "Merge everything" is his yes to the shape; the plan section states the cost first.

## Part 2: Your data, read-only (next PR)

The server already computes per-source `holds` and `backfill` (`read_integrations`); the phone decodes them and shows
nothing. Show each source: state, what it holds, since when. On/off history is cut until he asks: the state word and
"since 2014" already answer what Life holds (PR #4288 review).

## Part 3: Hide a source from memory (D02)

His words (21 Dec 2026): "wipe = hide it from memory everywhere, keep the raw archive, reversible".

### What exists (traced 21 Dec)

- `deleteFromMemory` takes ids only (`refs` ≤ 200, `cuts` ≤ 50). Its write re-reads every touched day under the lock
  (`readDaysAgain`: `gather` + `publishUnits`, models possible) and runs a full `reindex()`. It is never undone. At
  source scale that would mean years of days re-read, a `deleted` line nothing can withdraw, and a preview no screen could show. **Not this door.**
- Every derived record already names its source: `Unit.source`, `Observation.source.channel`, `msg:<source>|id`, a
  matter event's `channel`. The ids are `SOURCE_NAMES` (`core/source-name.ts`).
- The `sources` setting stops reading. Readers don't filter on it, so a source switched off still shows what it read.

### Shape (third cut, from the second review's "smaller honest shape", 21 Dec)

- **Door:** one setting, `memory.hiddenSources: SourceName[]` (default `[]`).
  - Rules: `typed` + `confirm`, written by `changeSetting` alone (his "Are you sure?", `owner-changes.jsonl`, Undo).
  - Listed in `one-way.md` beside `sources` as his data choice.
  - No connector tool, no correction kind, no `memory/` write.
- **Capture and builders are untouched.** `sources`, the archive, bridges, Messaging, voice, `gather`, `writeUnits`,
  episodes, extraction and `heldDaysOf` all run as before. The hidden source keeps spending episode and extraction
  calls while hidden; that is the price of an exact, instant undo.
- **Not inside `Deletions`.** `deletedReadOf`, `deletedEventsOf` and `deletionsNow()` never see it, because they are capture's own
  readers. Writers keep their raw reads.
- **Per-unit layers, filtered at the read doors only** by a separate `isSourceHidden(source)`
  (`memory/corrections/hidden-sources.ts`):
  - a `source` clause on the projected `units`, `unit_lines` and `passages` SQL for memory reads (`read-day`, area
    pages, `person-units`, `search`, passages, `memory-reads`' voice units);
  - episodes joined through `episode_units` to `units.source` (a line with any hidden unit is hidden);
  - observations by `source.channel`;
  - matters: each step by its source (its channel, its message's source, or its observation, episode or unit), and a
    matter left with no step (`visibleMatterBookOf`); the matter rows' cache key carries the hidden list (the index and
    its stamp stay raw, shared with the writers);
  - voice turns and conversation summaries (recorded conversations alone) with `voice`.
  - A gate test lists these doors and fails on a new memory reader of `units`, `unit_lines`, `passages`, episodes or
    `observations` without the filter (writers and raw reads filed with their reason).
- **Aggregate layers** (situations, personas, styles, histories, pages, matter bodies): builders, writers and digests
  are raw, so hiding forces no rebuild and no spend, and Show in memory stays exact. Said plainly: they may mention the
  source for as long as it is hidden.
- **Agents told:** `read_settings` (`hiddenFromMemory`) and the agent packet state his intent as a fact
  (`hiddenSourcesLineOf`): "The owner asked that these sources stay out of memory: X. Memory's reads leave them out;
  Life still reads and archives them, and chat and mail reads still reach the archive." The model judges.
- **iPhone:** each Your data row gets "Hide from memory" / "Show in memory" behind "Are you sure?". A hidden row reads
  "Hidden" and still shows what it holds.

### Cost

No model call, no write and no restart, either way. Episodes and extraction keep running for the hidden source.

### Limits, said plainly

- An episode mixing sources is hidden whole.
- Summaries (situations, pages, personas, histories, matter bodies) may mention the source while it is hidden.
- Not filtered (no source on them): Life thread entries and the main session's history, quiet lines and native
  sessions, instructions, the action log, to-do items, calendar events, delivered pushes, closeness, inferred people,
  titled chats, aliases, pictures.
- Pending request cards from the source stay in his inbox.

### Tests

- Each door hides and shows, with made-up records.
- The night after hiding drops nothing. The fixture holds a frozen voice unit, a stored-only import and a skipped source.
- The digest stays the same while a source is hidden.
- The gate.

### Built (21 Dec): where the code differed

- Builders stay raw: filtering their prompt while keeping the digest would leave a summary rebuilt while hidden
  without the source after Show (same digest, no rebuild), so undo would not be exact. The stated limit holds.
- `readVoiceUnitsForPeople` feeds only the personas builder's digest: left raw.
- Matters filter at the read doors (`visibleMatterBookOf`), not in the index fold the writers share; the matter rows'
  cache key holds the hidden list instead of the index stamp, so a toggle never rebuilds the index.
- Chat reads (`read_chat_history`, titled chats) stay archive reads, like Messaging.

## Milestones

- [x] Plan review · H01
- [ ] Never sleep + Sleep now, macOS · H02
- [ ] Never sleep + Sleep now, Windows · H03
- [ ] Your host section on the phone, onboarding preselect · H04
- [ ] Verified on his Mac, beside his clamshell (kept) · H05
- [ ] Your data read-only · D01
- [ ] Hide a source from memory · D02
- [ ] Unlock from iPhone landed · U01
