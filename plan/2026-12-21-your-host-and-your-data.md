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
nothing. Show each source: state, what it holds, since when, on/off history (from `owner-changes.jsonl`).

## Part 3: Hide a source from memory (after Part 2)

New source-wide scope in `deleteFromMemory` (`{ source }`), same preview-then-digest door, one `deleted` correction
applied at read, reversible by withdrawing that correction. Raw archive, imports and voice index untouched. Needs its own
plan section with the memory rules (`.claude/rules/memory.md`) before build.

## Part 4: Unlock from iPhone (U01)

From the Mac Unlock thread's approved design (`docs/design/2026-12-17-mac-unlock/`, branch
`t3/remote-mac-unlock-design`) and its VM proof of 18 Dec (`~/Work/oss/life-unlock-proof/`). Our own code: TailRemote is
AGPL, nothing copied. macOS only: Windows has no lock-screen plug-in path; its row says so.

How it unlocks: Face ID on the phone signs a one-time grant over this Mac's fresh challenge; Life's authorization
plug-in checks it at the lock screen. No password ever leaves the Mac or reaches Life.

Pieces (all in the Life.app bundle, copied to root-owned places by one admin prompt):

- `LifeUnlock.bundle` (Objective-C, the proof's `plugin.m` hardened): mechanism `LifeUnlock:allow,privileged`. Allows only
  when `/var/db/LifeUnlock/grant` signs `"life-unlock/1" || host uuid || expiry || nonce` with the trusted P-256 key, the
  nonce is the current challenge, expiry ≤ 120 s ahead; consumes the challenge before verifying; every file root-owned,
  not group/world-writable, size-capped; any doubt denies at once (no network, no wait).
- `life-unlock` root helper (SwiftPM executable, copied to `/Library/PrivilegedHelperTools/app.life.unlock`, root:wheel
  0755). Validates every argument itself. Verbs: `challenge` (32 random bytes, prints them and the host uuid),
  `grant <base64>` (≤ 256 bytes, writes the file), `press` (wakes the display, shift, shift, Return as root),
  `status` (installed, rule order, key fingerprint). No enroll verb: only the admin install trusts a key.
  `disable` lives only in the admin script (removing needs the password anyway, and an agent's DoS is not worth a verb).
- `/etc/sudoers.d/life-unlock`: the owner's user may run exactly `/Library/PrivilegedHelperTools/app.life.unlock`
  (`challenge`, `grant *`, `press`, `repair`, `status`), visudo-checked, 0440.
- Admin install (one `osascript … with administrator privileges`, like never sleep): copy helper, then plug-in bundle,
  then write rule `app.life.unlock`, save the original `system.login.screensaver` to `/var/db/LifeUnlock/original.plist`,
  set its rule to `[use-login-window-ui, app.life.unlock]` with `k-of-n` 1 (Apple's password rule first: a crash or hang
  of ours can never block the password, proved), then trust the phone's pending key (read and validated by Life before the prompt, passed as the script's literal) in the same
  script. No pending key: the Mac step says "turn it on from your phone first". Removal
  reverses: restore the original right, delete our rule, then the bundle, helper, sudoers, `/var/db/LifeUnlock`.
- Start check (watcher job, every tick while the switch is on): bundle present iff rule present; the dangerous state
  (rule without bundle: `builtin:no-op` lets an empty password in, proved) is repaired by putting the original right
  back through `sudo -n helper` verb `repair` (restore original only; it can't add anything). So `repair` joins the verbs.

Key trust (agents run as the owner with a shell): the phone makes the key (Secure Enclave P-256,
`.biometryCurrentSet`), posts its public half (phone-only route) as Life's pending key; only the admin install trusts
it; a new phone or new Face ID means turning it off and on (one admin prompt). The
phone compares the Mac's trusted fingerprint (`status`) with its own on every Settings read and shows "Your Mac trusts
another key: turn it off and on again" on a mismatch, so an agent racing the enrollment is seen, not silent.
Disabling needs the admin password (a known limit: a stolen phone can't unlock without Face ID; a lost one is removed at
the Mac).

Server (phone-only routes, the `isHisPhone` pattern of `sign-in-routes.ts`; never a connector tool, never an agent):
`POST /unlock/key` (pending public key), `POST /unlock/challenge` (runs `challenge`, returns nonce, host uuid),
`POST /unlock/grant` (runs `grant`, `press`, then reads the lock state from `ioreg` `CGSSessionScreenIsLocked` for up
to 5 s; answers unlocked / still locked). Each unlock is one `owner-changes.jsonl` line (act `host`).

Setting `host.unlockFromPhone` (default off, rules `typed`, macStep `unlock`): on → the phone makes its key and posts
it, the row shows the Mac step (one admin prompt at the Mac, openable from the phone); off → the Mac step's removal.
Your Mac on the phone: "Unlock now" (Face ID, then the grant) while the switch is on and the Mac reads locked.

PR3, the agent's ask: `ask_owner_to_unlock_mac({ why })` on the agent tool server, offered only while the switch is
on and installed; a card with one `unlocks` option answered only by the phone's grant route, like a sign-in card's
form; the answer wakes the assignment with unlocked / still locked / declined. Approved card: `index.html` of the design.

Invariant lines (his yes, 21 Dec 2026: "remote unlock, yes … they should have full control over the machine"): "Life
acts in one place" in `AGENTS.md`, `acts-and-sends.md`, `SECURITY.md` gains "unlocking his Mac on his Face ID from his
phone's app". SECURITY.md Known risks: root helper, plug-in at the lock screen, empty-password state guarded at start.

Not provable here: SIP on, FileVault (an unlock after restart is impossible by design), whether root's key presses reach
the lock screen on a real Mac (else Life.app needs Accessibility), keychain readable after unlock. He tests on the go;
the switch stays off until he turns it on.

Checks: helper argument validation and grant parse unit tests (Swift); plug-in built in CI; server route refusals for
every caller class; the start check's repair decision; his Mac: lock, Unlock now, keychain item reads.

## Milestones

- [x] Plan review · H01
- [ ] Never sleep + Sleep now, macOS · H02
- [ ] Never sleep + Sleep now, Windows · H03
- [ ] Your host section on the phone, onboarding preselect · H04
- [ ] Verified on his Mac, clamshell retired · H05
- [ ] Your data read-only · D01
- [ ] Hide a source from memory · D02
- [ ] Unlock from iPhone landed · U01
