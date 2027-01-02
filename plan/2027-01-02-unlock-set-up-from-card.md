# A phone that doesn't hold the computer's password sets it up where Unlock is tapped [IMPLEMENTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/new-phone-unlock-setup

## Goal

The owner moved to a new iPhone. The computer's password stayed on the old one, by design. On the new one an "Unlock your
computer" card offered its button, and the tap ended on a red "Not set up", with no way on.

1. Unlock never ends on a dead button. On a phone that keeps no password the card says so before the tap, the tap asks
   for the password there and then, and the unlock and the card's answer go on from it.
2. Someone on a new phone is asked for what stayed behind during setup, before they need it.
3. iPhone and Android alike. Nothing on screen moves. The Mac app is unchanged: unlocking is phone-only.

Cause, read in code and not reproduced: `LifeStore.answerTapped` > `unlockHostOutcome` > `UnlockStore.run`, whose first
guard answers any state but `.ready` with `state.summary`, a settings row's label. Nothing opens the password sheet.
That the card's owner reached this through a transfer is inferred: the computer received no attempt.

## What stays the same

The password is typed only in the existing sheet or page, kept only by `MacPassword` (this device only, biometric), sealed
only to the computer. It enters no new type, log, record, backup or argument. Saving and unlocking each keep their own
biometric check, so a first unlock asks twice. No new send, tool or server change.

## Decisions

1. **The one door asks.** In `unlockHostOutcome` (iOS, phone only) and `Store.unlockHost` (Android), when the computer is in
   reach and the state is `.off` or `.noPassword`, show the existing sheet or page, wait until it is left, and go on only
   if a password is kept then, else `.cancelled`, which already sends nothing. Cards and the screen's notice get it; the
   computer's page and its alert open the sheet themselves already.
   - iOS: `RootView` gives `LifeStore` the closure that opens `.computerUnlock`; the door's `closed:` runs exactly once
     however it goes. The sheet closes itself once the password is kept while something waits.
   - Android: `App` gives `Store` the closure, as `showInFront`, taken back in `onCleared`. It waits while `UnlockPage` is
     on top, so a tab switch, Back, a link, another pairing or the app's end all end it. Nothing is stored, so nothing
     can stay locked.
2. **The card suggests it first.** Under the Unlock pill, one muted line from the first frame, from what the phone alone
   knows (no password kept, biometrics there), never from a settings read: "Set up Unlock on this iPhone first. You type
   your computer’s password once." A failure shows under the pills. Once the password is kept it fades and keeps its room.
   On the Mac app the pill gives way to "Unlock it from Life on your phone.", as Run once does.
3. **Failures are sentences with a way on.** Out of reach is checked before the state. `.unknown`, `.noBiometry`, `.off`
   from the computer and `.allowTyping` get plain sentences; a try under way is `.cancelled`.
   The iPhone's root, no longer only the computer's page, opens the sheet for `gate` (allow typing); on Android a card does.
4. **The screen's notice** offers Unlock in the settable states too.
5. **A moved iPhone runs setup again.** A transfer carries the finished `Onboarding` record, never Keychain items, so setup
   stayed silent. The record gets `phone`, the stamp `PendantStamp` already keeps in the Keychain. At a pairing
   (`Onboarding.begin`) a record stamped by another phone, or by none, reopens the flow: `hasCompletedFlow`, `page`,
   `laterPages` and skipped accesses go; the interview, "no pendant" and recording privacy answers stay. At launch a phone
   paired now stamps an unstamped record, so an existing phone never sees setup again; the stamp is made when the Keychain has none, pendant or not, and `begin` writes it on the
   record it reopens. An unreadable Keychain changes nothing.
   Android keeps nothing across phones, so its setup already runs.
6. **Setup gets an Unlock page**, both phones, after saved logins: open only when the computer's switch is on and this phone
   keeps no password; absent with the switch off, unknown, without biometrics, or on the Mac app. Its button opens the same
   sheet, "Not now" leaves it for later, and "Set up your phone" in Settings counts it. On Android `UnlockPage` shows over
   setup, and `SetupRow` counts it beside its steps. Settings read late, on the last page, bring it back.
7. No new design pick is asked: the sheet, pill, muted line and setup page are all existing parts. The report names them.

Not built: one biometric check for save and unlock together (it would change the protection); moving the password between
phones (refused by design); a notice listing everything left behind (setup asks each in turn).

## Input classes

| Arrives at Unlock | Result |
| --- | --- |
| Ready | as today |
| Off, no password, forgotten (wrong, biometrics changed) | asks, then unlocks; closed: nothing sent, card still open |
| Saved, then the unlock fails | the card shows why, and is not answered |
| Out of reach, unknown, no biometrics, Windows | a sentence, no sheet |
| Another computer paired while asking; a second tap | cancelled, nothing sent |

| Pairing meets a record | Setup |
| --- | --- |
| same phone, same computer | stays finished |
| other phone or no stamp, same computer | runs again, answers kept |
| another computer | starts over, as today |
| stamp unreadable | as today |

## Checks

- Kit: `UnlockStoreTests` (wait, kept, closed, pairing change, second tap, each sentence), `UnlockStateTests`,
  `OnboardingTests` (the table above), `SetupWalkTests`. Android: `UnlockStoreTest`, `SetupWalkTest`.
- The flow on an iPhone simulator with a made-up computer: card, line, tap, sheet, save, unlock, answered; and closed.
  Android pictures of the card and the setup page.
- Android: the wait ends on a tab switch and on Back; the page shows over setup.
- The card opened cold (no settings read yet) already has its line, and nothing moves as it fades.
- After release: the version on the owner's iPhone is checked before he is asked for anything.

## Review

Independent review of b58b90ca93 asked for a reshape: a wait that could hang on Android, `UnlockPage` hidden behind setup,
the Mac app, the line's first frame, late settings on setup's last page, a stamp without a pendant. All are folded in above.

## Milestones

- [x] Plan review · U01
- [x] Unlock asks and goes on, iPhone and Android · U02
- [x] Setup after a move, iPhone and Android · U03
- [ ] Proof, review, landed · U04
- [ ] Installed on the iPhone · U05
