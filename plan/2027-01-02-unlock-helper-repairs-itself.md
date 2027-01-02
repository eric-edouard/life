# The Unlock helper repairs itself [PAUSED]

Created: 2027-01-02
Updated: 2027-01-02
Branch: `t3/unlock-helper-repair`

## Goal

Where Touch ID hides the password field on the lock screen, "Unlock from phone" needs a small root helper that macOS starts (`com.ericedouard.life.unlock`). macOS can call it enabled while it does not run, and nothing in Life ever starts it again. Done when Life brings such a helper back without the owner, where macOS allows it.

## What is known

- On one Mac (macOS 27.0) the helper has failed every 10 seconds for days: `EX_CONFIG`, `needs LWCR update`, no process, no socket. macOS still answers `enabled`.
- **Unlock kept working there**: four unlocks since, recorded in its own log. That Mac shows its password field, so `life-unlock` does the work itself when the helper doesn't answer (`MacLockScreen.pressShift`, `pressReturn`). A stopped helper is a loss only on a Mac whose lock screen hides the field.
- An update does not stop the helper: 1.6.0, 1.7.0, 1.10.0 and 1.11.0 in turn, running each time (run 53251804566, macOS 26.7.3).
- A helper that launchd has dropped stays gone when Life opens again or updates, because `syncLoginItem` stops at `.enabled`. Unregistering and registering it brings it back with no new approval (run 53252976639, macOS 26.7.3).
- Not shown: that registering again clears the failure on that one Mac. A hosted Mac could not recreate it, since it runs with System Integrity Protection off (run 53255977418). If it fails there, a new label as in #5627 is the next step.

## Approach

The helper runs when its socket exists (`/var/run/life-unlock/unlock.sock`): it makes it at start and removes it on the way out, and macOS empties `/var/run` at every start. Known limit: one that is killed outright and then refused leaves its socket, and looks alive until the Mac restarts.

1. `Supervisor.refresh()` calls `onUnlockFromPhone` every time Unlock is on, not only first, on a change or while approval is missing. All that handler does is idempotent and serialized already.
2. `applyUnlockDaemonSetting`, while on: enabled with no socket, at least 30 seconds of awake time after it first saw that (in practice the next refresh, a minute later): unregister, then register. Not again, in this launch or a later one, until the helper has run: macOS may tell or ask the owner at each registration, and one that can't be repaired must not do that at every launch.
   - Running, off, on a helper Mac, or waiting for approval: nothing changes.
   - Registering fails after unregistering: macOS says "not registered", and the next refresh registers, as on any Mac with Unlock on.
   - macOS wants a new approval: the menu's existing line shows, "Allow Life in the background so your phone can unlock this Mac."

Setup's own registration acts only on a helper that is not registered, while Unlock is usually still off. If it meets a repair between its two halves, both register the same helper.

## Left out, and why

- **Calling Unlock broken in Settings or `computer_now` when the helper is stopped.** An earlier draft did. It would be false on the one Mac where this happened, and would send agents away from an unlock that works. A try that fails already says why on the phone.
- A stopped state in setup, a log reader, a new label, one shared service for both registrations.

## Checks

- Swift: running is left alone; stopped under 30 seconds is left alone; past it, one unregister and one register, then no more, in this launch or the next, until it has run; a failed register is tried again on the next call; a repair that needs approval shows the menu's line; off never registers.
- `Supervisor`: with Unlock on, each refresh calls the handler; with it off, only the change does.
- Hosted Mac, packaged app: a helper launchd has dropped while macOS calls it enabled runs again with no tap. On 1.11.0 the same case stays broken (run 53252976639).
- `SECURITY.md` says the repair exists.
- **Landing waits** (2 Jan 2027): Unlock works today on the one Mac that has the failure, its owner is away from it, and the repair was never tried on macOS 27. It lands once the failure and the repair pass on another macOS 27 machine, with Unlock working while an approval is pending, or once the owner is back at that Mac and says yes.

## Milestones

- [x] Review · plan
- [x] Build · app and tests
- [ ] Proof · hosted repair, review, landing
