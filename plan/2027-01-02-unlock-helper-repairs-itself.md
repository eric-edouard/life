# The Unlock helper repairs itself [DRAFTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: `t3/unlock-helper-repair`

## Goal

"Unlock from phone" needs a small root helper that macOS starts (`com.ericedouard.life.unlock`). macOS can call it enabled while it does not run. Life then shows Unlock as working, and the owner learns otherwise at a locked Mac, away from it.

Done when Life notices such a helper, no screen or agent is told it works, and Life repairs it without the owner where macOS allows it.

## What is known

- On one Mac (macOS 27.0) the helper has failed every 10 seconds for days: `EX_CONFIG`, `needs LWCR update`, no process, no socket. macOS still answers `enabled`.
- An update does not cause it: 1.6.0, 1.7.0, 1.10.0 and 1.11.0 in turn, helper running each time (run 53251804566, macOS 26.7.3).
- A helper that launchd has dropped stays gone when Life opens again or updates, because `syncLoginItem` stops at `.enabled`. Unregistering and registering it brings it back with no new approval (run 53252976639, macOS 26.7.3).
- The same `EX_CONFIG` was met in #5627: macOS kept the signature rule of an older program under the same label. A new label got past it.
- Not shown: that registering again clears the failure on that one Mac. A hosted Mac could not recreate it, since it runs with System Integrity Protection off and accepted a helper signed by someone else (run 53255977418). Registering again is still the right first repair: it makes macOS resolve the program and its signature rule afresh, it is what switching Unlock off and on does, and it brought the helper back in every case that could be made. If it fails there, Life says so instead of showing Unlock as working, and a new label as in #5627 is the next step.

## Approach

One fact decides: **the helper runs when its socket exists** (`/var/run/life-unlock/unlock.sock`). The helper makes it at start and removes it on the way out, and macOS empties `/var/run` at every start. Life's app and server can both read it without any privilege. Known limit: a helper killed outright leaves its socket until it starts again, so one that is killed and then refused looks alive until the Mac restarts.

1. **One place registers the helper.** Today `LifeApp.applyUnlockDaemonSetting` and setup's `registerUnlockDaemon` each do, and only the first is serialized. Both move behind one small `UnlockDaemonService` in Life.app, where every change waits for the one before. Setup's registration becomes `async`.
2. **Notice and repair.** While Unlock is on, `Supervisor.refresh()` calls `onUnlockFromPhone` every time (today: only first, on a change, or while approval is missing). Nothing happens while the helper runs. Enabled with no socket on a refresh at least 30 seconds after the first one that saw it (in practice the next one, a minute later): unregister, then register, once per launch of the app. The time is measured on a clock that stops in sleep, so waking never counts as 30 seconds. If registering fails after unregistering, macOS says "not registered" and the next refresh registers again, as for any Mac that has Unlock on. If macOS wants a new approval, the menu's existing line "Allow Life in the background so your phone can unlock this Mac." shows, with Open Login Items.
3. **Setup's Unlock page.** A new status, `stopped`: enabled, and no socket after a wait of 5 seconds, so a helper that is just starting after a registration or an approval is never called stopped. It offers "Set up unlock", and that tap registers again through the one place. Existing words only.
4. **The server tells the truth.** One platform read, `isUnlockHelperRunning`, always true where the platform has no such helper, and passed in by tests so they never read a live socket. With Unlock on and the helper not running:
   - the `unlock` setup step is `needed`, whether or not the access read answered;
   - `computer_now` lists Unlock in `featuresOff` as on but not running, and its `unlock` line for a locked Mac says "only at the computer" instead of sending the agent to ask the owner for an unlock that can't work.

Not built: a new status on the phone, a count of failures, a log reader, a new label. Nothing new is asked of the owner.

## Kept as it is

- The owner's switch decides: nothing registers the helper while `host.unlockFromPhone` is off, except the tap in setup.
- What the helper accepts, from whom, and when the Mac is locked does not change. No password goes near it.
- No other login item is touched.

## Checks

- Swift: enabled and running is left alone; enabled and missing under 30 seconds is left alone; past it, one unregister and one register, then no more this launch; off never registers; a repair that needs approval shows the menu's line.
- A register that fails right after the unregister is tried again on the next refresh. A tap in setup waits for a repair under way.
- Setup page: a helper that starts within 5 seconds goes straight on. A stopped helper offers "Set up unlock", and a running one goes on.
- Server: the setup step and both `computer_now` lines, on with and without the helper, off, and on Windows.
- Docs: `SECURITY.md` on the repair, `product.md` on a stopped helper.
- Hosted Mac, packaged app: a helper launchd has dropped while macOS calls it enabled, and the helper running again with no tap. The same case on 1.11.0 stays broken.
- The owner's own Mac: only after release, and told to the release thread first, since macOS 27 may ask for the approval again.

## Milestones

- [ ] Review · plan
- [ ] Build · app, setup page, server, tests
- [ ] Proof · hosted repair, review, landing
