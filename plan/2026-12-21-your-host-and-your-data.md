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
3. Remote unlock is in, first class. This thread builds it ("everything is going to be worked on by you"), from the Mac Unlock thread's design (authorization plug-in plus a
   Face ID-signed grant from the phone, proven in a VM 18 Dec). Its own plan section (Part 4) is written from that
   thread's scope and proof before build; its row is `host.unlockFromPhone` (default off) in Your host.
4. "Fold it in, merge everything, I will test on the go": every part lands on main without waiting on his tests;
   he verifies never sleep and unlock on his Mac afterwards. Unlock stays inactive until he approves its plug-in once
   and turns its switch on (default off).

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
- The owner's `clamshell` tool is removed only after Life's never sleep is verified on his Mac (its sudoers rule and
  LaunchAgent; reversible by its own `install.sh`).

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

### Shape (reshaped after plan review FAIL, 21 Dec)

- **One setting, `memory.hiddenSources: SourceName[]`** (default `[]`; rules `typed` + `confirm`; `changeSetting` alone,
  so it gets his "Are you sure?", `owner-changes.jsonl` and Undo). Spoken "hide WhatsApp" gets a settings card to tap,
  as with any typed setting. It is listed in `one-way.md` beside `sources` as his data choice. No connector tool, no
  correction kind, no `memory/` write.
- **Capture is untouched.** `sources` is not changed. The archive, bridges, Messaging (its tab, receipts, sends),
  voice listening and embeddings keep running. Hiding is memory only. (That he keeps Messaging is my default; it is
  his pick.)
- **One choke point.** `deletionsNow()` carries `hiddenSources`, so its stamp changes on a toggle and the matter index
  and other caches refold. `isDeleted`, `isObservationDeleted` and `deletedEventsOf` / `deletedReadOf` consult it
  through the channel or source they already receive. Unit reads get one filter in `read-units.ts`, by `u.source`. A
  gate test fails when a unit or observation reader bypasses them (the ~80 `deletionsNow`/`isDeleted`/`isGone` call
  sites keep working unchanged).
- **Hidden at read**, past and future:
  - units, passages, vectors and search rows of the source;
  - observations whose `source.channel` it is;
  - its messages in memory reads (`search_chat_messages` and Messaging's own pages stay: they are the archive);
  - voice turns for `voice`;
  - an episode line any of whose `units` is the source's;
  - matter evidence, quotes and sources whose channel it is, an `obs_`/episode ref resolved through its record, and a
    matter whose every raw source is hidden (its worker gets no wakes from hidden-channel events; the assignment stays
    dormant and shows again with the matter);
  - situation parts citing a hidden ref (`partsCitingOnly`);
  - people and area pages' lines citing a hidden ref;
  - agent packets, `reads/changes`, payment evidence, `find-refs`, activity days, past events, appointments citing
    only hidden refs, `files.jsonl` descriptions of the source's files;
  - pending request cards whose draft or quotes come from the hidden channel: hidden from his inbox, not withdrawn.
- **Builders skip the source's inputs from now on**, without dropping anything stored: `gather` keeps its units (as
  for a skipped source); the episode builder, extraction, situations, personas, styles and histories leave hidden units
  out of their input. Days built while it is hidden lack it in their episodes; showing again brings back units,
  observations and everything above at once, and those days' episodes come back with their next re-read (his ask).

### Summaries: the one real limit (live check, 21 Dec)

No stored persona (53), situation (36 + 8 project + 87 matter), style (88) or history (72 people) records which sources
it read (`madeBy.reads` is absent on all of them), and history quotes carry no channel. So a summary can't be hidden by
source. Default (A): they stay visible, may still paraphrase the hidden source, and are rewritten without it on their
next natural rebuild (new evidence); histories keep their digest and are not re-read. From this PR on, every summary
stores `madeBy.reads`, so a later hide hides exactly the ones that read the source.
His pick (B), spend: hide every summary at once and rebuild them all without the source: ~270 summary calls tonight,
histories excluded (re-reading histories is years of months: only on a counted yes).

### Cost

Hiding and showing: no model call, no day re-read, no restart. Afterwards: summaries only as they rebuild naturally
(A). No archive re-run.

### Limits, said plainly

- An episode that mixes sources is hidden whole (all its lines) while the source is hidden.
- Words about the source in another source (a voice note quoting a chat) stay.
- Not filtered (no source on them): his Life thread entries and the main session's history, agents' quiet lines and
  native sessions (no forced fresh session, unlike a deletion), instructions, the action log, to-do items and calendar
  events already written, pushes already delivered, closeness, inferred people, titled chats, conversation summaries,
  aliases and pictures.

### Tests

The choke point across units, observations, messages, episodes, matters, pages, cards and packets with made-up
records; hide → read → show keeps every read identical to before; the night after hiding writes no unit drop and holds
no day; the gate against bypassing readers; a summary built after this PR carries `madeBy.reads`.

## Part 4: Unlock from iPhone (U01)

From the Mac Unlock thread's approved design (`docs/design/2026-12-17-mac-unlock/`, branch
`t3/remote-mac-unlock-design`) and its VM proof of 18 Dec (`~/Work/oss/life-unlock-proof/`). Our own code: TailRemote is
AGPL, nothing copied. macOS only: Windows has no lock-screen plug-in path; its row says so.

How it unlocks: Face ID on the phone signs this Mac's fresh challenge with a Secure Enclave key; Life's authorization
plug-in checks it at the lock screen. No password ever leaves the Mac or reaches Life. **Security rests on the phone's
key and the root-owned trust file alone**: agents run as the owner with a shell and can forge any of Life's own state
or phone calls, so Life's routes are defence in depth, never the boundary.

Pieces (all in the Life.app bundle, copied to root-owned places by one admin prompt):

- `LifeUnlock.bundle` (Objective-C, the proof's `plugin.m` hardened): mechanism `LifeUnlock:allow,privileged`. Allows only
  when `/var/db/LifeUnlock/grant` is an ECDSA signature over `"life-unlock/2" || host uuid || nonce` by the trusted P-256
  key, the nonce is the current challenge, the challenge file is under 120 s old by the Mac's clock (no phone clock), and
  the console user is the owner's uid stored at install. Consumes the challenge before verifying; every file root-owned,
  not group/world-writable, size-capped; any doubt denies at once (no network, no wait).
- `life-unlock` root helper (SwiftPM executable, copied to `/Library/PrivilegedHelperTools/app.life.unlock`, root:wheel
  0755). Exact argc, absolute paths, runs nothing by name. Verbs, each listed literally in sudoers:
  - `challenge`: 32 random bytes to the root-owned challenge file; prints them and the host uuid (hex).
  - `grant`: reads the signature from stdin (≤ 128 bytes); refuses unless the console session reads locked
    (`CGSSessionScreenIsLocked`); writes the grant, wakes the display and presses shift, shift, Return as root, waits up
    to 5 s, deletes any leftover grant and challenge, prints locked/unlocked. No standalone key-press verb.
  - `repair`: acts only on the dangerous state it sees itself (our rule in `system.login.screensaver` while the bundle
    is missing or doesn't verify): removes our entry from the right. Otherwise does nothing.
  - Status needs no root: the right (`security authorizationdb read`), the bundle, and the trusted key's fingerprint
    (world-readable public key) are read by Life as the user.
- `/etc/sudoers.d/life-unlock`: exactly `app.life.unlock challenge`, `… grant`, `… repair` for his user, visudo-checked,
  0440. No wildcard.
- Admin install (one `osascript … with administrator privileges`): validates the pending key first in Life (exactly 65
  bytes, `0x04`, passed as hex), shows its short code in the prompt ("Your iPhone shows 4821-77"), then as root: helper,
  bundle, trusted key and owner uid (`/var/db/LifeUnlock`, root 0755, files 0644), sudoers, then the right: append
  `app.life.unlock` after Apple's `use-login-window-ui` if absent and set `k-of-n` 1 (Apple's password rule first: a crash
  or hang of ours can never block the password, proved). No saved original. Removal (admin prompt): delete our entry,
  drop `k-of-n` when one rule remains, read the right back, then delete the rule definition, bundle, helper, sudoers and
  `/var/db/LifeUnlock`, all under `set -e`. Re-running install is idempotent.
- Start check (watcher, every tick, from system state whatever the switch says): our entry in the right with the bundle
  missing or failing `codesign --verify` → `sudo -n helper repair`; sudoers missing → the row shows its Mac step.

Key trust: the phone makes the key (Secure Enclave P-256, `.biometryCurrentSet`) and posts its public half as Life's
pending key; only the admin install trusts it, after he compares the short code in macOS' prompt with his phone. The
row reads on only after the phone compares the Mac's trusted fingerprint with its own key; a mismatch is a red state on
the row and a toast ("Your Mac trusts a different key"), never a silent line. A new phone or Face ID enrollment means
turning it off and on (one admin prompt). Disabling needs the admin password.

Server (phone-only routes, the `isHisPhone` pattern; never a connector tool, never an agent): `POST /unlock/key`
(pending key), `POST /unlock/challenge` (runs `challenge`), `POST /unlock/grant` (runs `grant` with the signature on
stdin, answers unlocked / still locked). Each unlock is one `owner-changes.jsonl` line (act `host`).

Setting `host.unlockFromPhone` (default off, rules `typed`, macStep `unlock`). Your Mac on the phone: the switch, its Mac
step, "Unlock now" (Face ID, then the grant) while the Mac reads locked.

PR3, the agent's ask: `ask_owner_to_unlock_mac({ why })`, offered only while installed and on; a card whose one
`unlocks` option is answered only by the phone's grant route; the answer wakes the assignment with unlocked / still
locked / declined. Approved card: the design's `index.html`. Built after PR2; whether root's key presses reach a real
lock screen is his first test.

Invariant lines (his yes, 21 Dec 2026: "remote unlock, yes … they should have full control over the machine"): "Life
acts in one place" in `AGENTS.md`, `acts-and-sends.md`, `SECURITY.md` gains "unlocking his Mac on his Face ID from his
phone's app". SECURITY.md Known risks: the root helper and plug-in; the empty-password state guarded every tick; an
agent can burn a challenge or trigger `repair` only on the dangerous state; Life.app is owner-writable, so an agent that
tampers with the bundle or fakes a password prompt gets root on his next password entry (never sleep has the same
exposure; the short code is the check he sees); each unlock may count one failed password attempt.

VM re-proof (tart, macOS 27, before landing PR2): the hardened plug-in's allow and deny cases, a truncated or unsigned
bundle with the rule in place (does `builtin:no-op` allow? the repair covers it either way), the uid check with a
second account, install twice then remove (right back to Apple's). Not provable here: SIP on, FileVault after restart
(impossible by design), root key presses on real hardware, keychain readable after unlock, failed-attempt counting.
He tests on the go; the switch stays off until he turns it on.

Checks: helper argument and stdin validation, verb refusal when unlocked (Swift unit tests); install/remove script
order snapshot (TS); route refusals for every caller class; the start check's repair decision.

## Milestones

- [x] Plan review · H01
- [ ] Never sleep + Sleep now, macOS · H02
- [ ] Never sleep + Sleep now, Windows · H03
- [ ] Your host section on the phone, onboarding preselect · H04
- [ ] Verified on his Mac, clamshell retired · H05
- [ ] Your data read-only · D01
- [ ] Hide a source from memory · D02
- [ ] Unlock from iPhone landed · U01
