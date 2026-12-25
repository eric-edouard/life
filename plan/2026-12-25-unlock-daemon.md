# Unlock from iPhone: root LaunchDaemon for Touch ID lock screens [IMPLEMENTING]

Created: 2026-12-25. Updated: 2026-12-25.
Branch: `t3/mac-unlock-password-field`.
Amends: `plan/2026-12-23-unlock-options.md` (section 3 "On the Mac").
Exposure: **Strict** (root `SMAppService.daemon`, lock-screen input, signing & peer auth).

## Problem (proved from live logs)

On a real Mac with Touch ID enabled (macOS 27.2.1, 2026-12-25 01:18:53):
1. `life-unlock` wakes the display cleanly via `IOPMAssertionDeclareUserActivity`.
2. `loginwindow` opens the lock screen with `TouchID state:3 - Active` and `show textfield:0, message:'Touch ID or Enter Password'` (`hidePasswordTextField = 1`).
3. `MacLockScreen.field()` returns `nil` because the hidden field is not in `windowElements()`.
4. `life-unlock`'s `pressShift()` posts `CGEvent` to `.cghidEventTap` from a non-root user process; macOS Secure Event Input (`IsSecureEventInputEnabled()`) drops it silently (`loginwindow` logs zero events), and Shift would not unhide the Touch ID prompt anyway. Result: `refused, no-field`.

## Owner decision

2026-12-25: **"root LaunchDaemon is completly fine"** (inspired by `LewisOrton/tailremote`'s `SMAppService.daemon`).

## Goal & observable success

One Touch ID / Face ID tap on the owner's iPhone unlocks his locked Touch ID MacBook end-to-end:
- Wakes the display, reveals the hidden `"Touch ID or Enter Password"` field, fills the password via Accessibility (layout-, Caps-Lock-, and Unicode-safe), verifies exact UTF-16 length, submits Return once, and unlocks the session with the login keychain open.
- Zero password bytes ever touch the root daemon or its Unix socket.

## Architecture (smallest complete change)

### 1. Root daemon mode inside `life-unlock` (`life-unlock --daemon`)
- **Entry point (`main.swift`):** Branch on `CommandLine.arguments.dropFirst() == ["--daemon"]` **before** `alarm(120)` and the one-shot `SIGTERM`/`SIGINT`/`SIGHUP` handlers. Keep `RLIMIT_CORE = 0` and `SIGPIPE = SIG_IGN`. Daemon installs its own `SIGTERM`/`SIGINT` dispatch sources that close the server socket, unlink the socket path, and `exit(0)`.
- **Same binary, no new target:** `Contents/Helpers/life-unlock` packaged inside `Life.app` with `Contents/Library/LaunchDaemons/com.ericedouard.life.unlock.daemon.plist` (`Label: com.ericedouard.life.unlock.daemon`, `BundleProgram: Contents/Helpers/life-unlock`, `ProgramArguments: [Contents/Helpers/life-unlock, --daemon]`, `AssociatedBundleIdentifiers: [app.life.mac]`, `RunAtLoad: true`, `KeepAlive: true`). Because it is an embedded `SMAppService.daemon` with `AssociatedBundleIdentifiers`, macOS groups it under the single **Life** entry in Login Items & Extensions with no separate Accessibility/TCC entry.
- **Socket setup & directory guard:** Before unlinking/binding `/var/run/life-unlock/unlock.sock`, create `/var/run/life-unlock` (`0755`) if absent, then `lstat` it and refuse to start if it is a symlink, not a directory, or not owned by `uid 0`. Set `chmod(dir, 0o755)` and `chmod(socketPath, 0o666)`.
- **One request per connection, bounded by timeouts:** No persistent connections and no `SCDynamicStore` background monitor. On every `accept()`, set `SO_RCVTIMEO` and `SO_SNDTIMEO` (2 s) on the client fd (and client sets 2 s timeouts too), authenticate the peer, read at most one NDJSON line (max 1024 bytes), verify the lock screen synchronously, execute the action, reply `{"ok":true}\n` or `{"ok":false}\n`, and close the client fd.
- **Peer authentication (on every `accept()` before reading):**
  1. `LOCAL_PEERTOKEN` (`audit_token_t`) + `getpeereid`: verify `peerUID == audit_token_to_euid(token)` (via `<bsm/libbsm.h>`).
  2. Active console user check (`SCDynamicStoreCopyConsoleUser`): allow **only** `peerUID != 0` matching the active console user's UID (reject `uid == 0`, `"loginwindow"`, empty/nil console user, or any other UID).
  3. Code signature check: `SecCodeCopyGuestWithAttributes` (`kSecGuestAttributeAudit`) + `SecCodeCheckValidity` against `life-unlock`'s own designated requirement (`SecCodeCopySelf` -> `SecCodeCopyDesignatedRequirement`). Only Life.app's signed `life-unlock` binary can connect.
- **Locked-screen guard (in daemon, before posting any HID event):** Query `IOConsoleUsers` in IORegistry for `peerUID` (`kCGSSessionUserIDKey == peerUID && kCGSSessionOnConsoleKey == true && CGSSessionScreenIsLocked == true`). If not locked (`.open`, `.otherUser`, or unreadable), reply `{"ok":false}\n` and post zero HID events.
- **Fixed two-action protocol (NDJSON, max 1024 bytes, strict keys, zero password/text ever):**
  - `{"action":"reveal"}`: wakes display (`IOPMAssertionDeclareUserActivity`) and posts `CGKeyCode(0x00)` (`a`/`q`, never Space so it cannot press a focused button) down/up using `CGEvent(keyboardEventSource: nil, ...)` to `.cghidEventTap`, pauses 80 ms, then posts Delete/Backspace (`0x33`) down/up.
  - `{"action":"return"}`: posts Return (`0x24`) down/up using `CGEvent(keyboardEventSource: nil, ...)` to `.cghidEventTap`.
- **Auto-refresh on Sparkle update:** Record `(st_dev, st_ino)` of executable at startup. Check for replacement on a 5 s timer AND **after** replying and closing each client connection (never before serving an in-flight request). If the on-disk binary changed and passes `SecStaticCodeCheckValidity` against our designated requirement, close/unlink the socket and `exit(0)` so `launchd` respawns the updated binary.

### 2. Input classes reaching the daemon socket guard
Every input class is handled and covered by unit tests (for pure logic) or code-path review:
1. Wrong-UID peer, `uid == 0` peer, `"loginwindow"` / no active console user -> rejected on `accept()` before reading any bytes.
2. Same-UID unsigned, modified, or non-`life-unlock` process (e.g. `nc -U`, hijacked agent) -> rejected by `SecCodeCheckValidity` against `life-unlock`'s designated requirement.
3. Valid signed `life-unlock` when console screen is `.open`, `.otherUser`, or unreadable -> refused (`{"ok":false}\n`), zero HID events posted.
4. Framing abuse: 0-byte EOF, slowloris/stalled read without `\n` (hits 2 s `SO_RCVTIMEO`), >1024-byte line, non-UTF-8 / NUL bytes, malformed JSON, unknown action or extra keys, pipelined second line (connection closed immediately after 1st line) -> rejected, zero HID events posted.
5. Socket directory tampering on startup: symlink, non-directory, or non-root owner -> daemon refuses to bind and exits non-zero.
6. On-disk binary swap: unchanged inode (no exit), changed inode + valid signature (clean shutdown for respawn), changed inode + invalid signature (no exit), missing binary mid-replace (no exit).

### 3. `MacLockScreen` & `UnlockRun` (client side)
- `MacLockScreen.pressShift()` (reveal): calls daemon `{"action":"reveal"}` via `UnlockDaemonClient` (2 s timeout); if daemon is unavailable, falls back to `.flagsChanged` Shift (preserves non-Touch-ID / VM path).
- `MacLockScreen.pressReturn(_:)`: calls daemon `{"action":"return"}` if available; falls back to `event.postToPid(pid)`.
- `MacLockScreen.canPost()` stays `CGPreflightPostEventAccess()` (Accessibility already carries it and preserves the non-daemon fallback).
- `UnlockReport.Why` and all server/iOS wire schemas stay **unchanged** (zero iOS/server wire churn).
- All existing `UnlockRun` invariants stay intact: HPKE keypair in `life-unlock` memory only, `clear(field)` until `count == 0`, `AXUIElementSetAttributeValue`, exact `count == want` check before Return (never hits `?` Reset Password), clear on every non-unlocked exit, 30 s hard limit, `failedLoginCount` check, no retries.

### 4. Registration in `LifeApp` & packaging in `scripts/packaging/app.ts`
- `scripts/packaging/app.ts`: writes `Contents/Library/LaunchDaemons/com.ericedouard.life.unlock.daemon.plist` into `Life.app` before signing `Life.app`.
- `HelperInfo` (`apps/mac/Sources/LifeAppWire/HelperAnswers.swift` + `apps/server/src/host/status/app-answer.ts` or wherever `openAtLogin` is emitted): add optional `unlockFromPhone: Bool?` (defaults to `false` when omitted so existing JSON fixtures stay valid).
- `LifeApp.swift` + `Supervisor.swift`: reuse `AppDelegate.syncLoginItem` for `SMAppService.daemon(plistName: "com.ericedouard.life.unlock.daemon.plist")` whenever `unlockFromPhone` changes (register when `true`, unregister when `false`), and surface `unlockDaemonNeedsApproval` in `MenuBar.swift` (following `.claude/skills/life-ui-ux-design/SKILL.md` before editing `MenuBar.swift`).

### 5. Docs & security updates (same PR)
- `SECURITY.md`, `.claude/rules/acts-and-sends.md`, `AGENTS.md`: document the optional root `SMAppService.daemon` (`com.ericedouard.life.unlock.daemon`), its fixed 2-action protocol (`reveal`, `return`), zero password exposure, and code-signature + console-user + locked-screen guards.

## Affected callers & files

- `apps/mac/Sources/UnlockRules/UnlockDaemonProtocol.swift` (pure protocol, peer UID auth, socket-dir validation, binary-swap check for unit tests)
- `apps/mac/Sources/LifeUnlock/` (`UnlockDaemon.swift`, `MacLockScreen.swift`, `main.swift`)
- `apps/mac/Sources/LifeApp/` (`LifeApp.swift`, `MenuBar.swift`)
- `apps/mac/Sources/LifeAppCore/` (`Supervisor.swift`)
- `apps/mac/Sources/LifeAppWire/` (`HelperAnswers.swift`)
- `apps/server/src/host/status/` (where `HelperInfo` / `openAtLogin` is emitted)
- `scripts/packaging/app.ts`
- `apps/mac/Tests/UnlockRulesTests/`, `apps/mac/Tests/HelperTests/`, `apps/mac/Tests/LifeAppCoreTests/`, `apps/mac/Tests/LifeAppWireTests/`
- `SECURITY.md`, `.claude/rules/acts-and-sends.md`, `AGENTS.md`

## Checks that would expose a wrong result

1. **Unit tests (Swift, `UnlockRulesTests` + `HelperTests` + `LifeAppCoreTests` + `LifeAppWireTests`):**
   - Every input class in §2: peer UID auth (active console user only; rejects `0`, wrong UID, `"loginwindow"`, nil), strict NDJSON command parser (accepts only `reveal`/`return`, rejects unknown actions, extra keys, malformed JSON, >1024 B, non-UTF-8/NUL, empty), locked-screen guard (refuses `.open` and `.otherUser`), binary-replacement check (unchanged, valid swap, invalid sig, missing).
   - `LifeApp` daemon registration lifecycle via `syncLoginItem`: registers on `true`, unregisters on `false`, reports `.requiresApproval`.
   - `HelperInfo` decoding with and without `unlockFromPhone`.
2. **Packaging check:** `scripts/packaging/app.ts` emits `Contents/Library/LaunchDaemons/com.ericedouard.life.unlock.daemon.plist` with `BundleProgram` + `ProgramArguments` matching `Contents/Helpers/life-unlock --daemon`.
3. **Live proof on owner's real MacBook (macOS 27.2.1, Touch ID enabled, with owner present):**
   - Install signed `Life.app`, approve daemon in Login Items, verify `launchctl print system/com.ericedouard.life.unlock.daemon` running and socket `/var/run/life-unlock/unlock.sock` present, lock Mac (`"Touch ID or Enter Password"` visible), tap Unlock on iPhone -> Mac unlocks, login keychain open.
   - Note: `CGEvent.post(tap: .cghidEventTap)` from a root LaunchDaemon on macOS 27.2.1 and real `LOCAL_PEERTOKEN` + `SecCodeCopyGuestWithAttributes` against signed hardened-runtime `life-unlock` are verified here (not provable in unit tests).

## Milestones

- [x] Plan review · U10
- [x] Daemon + `life-unlock` client + unit tests · U11
- [x] `LifeApp` registration + `scripts/packaging/app.ts` + docs · U12
- [ ] Independent PR review & land on main · U13
- [ ] Live proof on owner's Touch ID MacBook · U14
