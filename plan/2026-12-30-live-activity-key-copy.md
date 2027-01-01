# Live Activities open on a real iPhone [IMPLEMENTING]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/live-activity-dismissed

Work-Outcome: an encrypted Live Activity stays on the owner's Lock Screen and updates until its answer

## Problem

On a signed iPhone every encrypted Live Activity disappears in the second it starts, whether the phone or a push
started it. The app opens the content. The process that draws it cannot:

- `ActivityKeys.transact` opens `activity-key.lock` for writing. Apple: "Widget extensions can read from a shared
  container but they can't write to it", by design (https://developer.apple.com/forums/thread/796181).
- It then reads the Keychain. On devices the drawing process gets `errSecNotAvailable` (-25291), although an ordinary
  widget in the same extension can read it (https://developer.apple.com/forums/thread/857673). Two other apps measured
  this on iPhones and read a protected App Group file instead: one keeps the raw key there
  (https://github.com/kccarlos/herdr-sheepdog/pull/1214), the other a Secure Enclave key's handle, verified on a locked
  iPhone (https://github.com/sheprd-labs/sheprd/pull/1483).

The simulator enforces neither. There, denying only the widget its key reproduces the phone exactly: dismissed after
1 s, no update token. Holding the lock instead makes the start itself fail, which the phone does not show.
Not yet seen in a log from the owner's phone. The proof is the installed build (below).

## Change

`apps/ios/Kit/Sources/Glance/ActivityKeys.swift` only, plus entitlement, gate, tests and docs.

1. **App.** The Keychain item stays the only authority, under the same lock, with the same generations and receipts.
   In the same transaction, when the saved copy differs or is missing, the app writes the drawing copy for that account
   (`local`, `remote`) to `activity-keys/<account>` in the App Group: atomic, readable after first unlock, in a folder
   excluded from backup (if that exclusion fails, nothing is written). It holds generation, key and the full receipts
   (sequence, event, digest, time) of *ended* activities only. No owner id.
   A binding with a key: Keychain, then copy. A failed copy fails the transaction, and the next one repairs it, also
   when the binding itself did not change. A binding without a key, or none (disabled, forgotten, unpaired): the copy is
   deleted *before* the Keychain changes, so a failure can never leave a withdrawn key where the widget reads it. The
   copy is compared decoded, not byte by byte. An install upgraded with a key already in its Keychain gets
   its copy at the first transaction (registration at launch, or a local start).
2. **Widget** (main bundle is an `.appex`). `ActivityKeys.device` reads that copy and runs the same `open` on it. No
   lock, no write, no Keychain. It still requires the exact generation, AES-GCM authentication, the 12 h age limit and
   no reopening of an activity the app saw end. Any failure still refuses to draw.
3. **Entitlement.** The widget loses the `live-activity` Keychain group it cannot use (`project.yml`,
   `Widgets.entitlements`) and its unused `LifeActivityKeyGroup`. The gate then requires their absence.
4. **SECURITY.md and the two notification privacy pages** name the copy and who can read it.

## What gets weaker, on purpose

- The key is also in a file that only Life and all its App Group extensions (widgets, notifications, share) can open, rather than only in the Keychain. Same lock-state
  class (after first unlock), no backup, no other device. A forensic read of an unlocked phone's file system gets it
  more easily. It opens only Live Activity snapshots already on this phone or in transit to it.
- The widget cannot save replay receipts. Whoever controls the relay or Apple's delivery could redraw an older
  snapshot, under 12 h, of an activity that has not ended for the app. No new words are exposed and none can be forged.
  The app still records and refuses. Skipping order checks for live activities in the widget is deliberate: the app can
  accept update 5 before the widget draws update 4, and refusing 4 could dismiss a healthy activity.

Rejected: wrapping the copy with a Secure Enclave key (whoever can read this file on an unlocked phone can also read the
drawn snapshots it opens, so it buys little for more code), a lock-free Keychain read in the widget (measured refused by others), sending clear content, a flag or
fallback to the old path.

## Checks

- Unit: with a read-only folder and no Keychain group in the bundle, the widget reader opens a local and a remote
  packet. It refuses: missing copy, damaged copy, other generation, tampered box, older than 12 h, disabled or
  forgotten binding, reopening an ended activity. It draws update 4 after the app accepted 5, and the exact `end`
  packet after the app recorded that end. The folder is excluded from backup, the copy contains no owner, and it is
  written with `completeFileProtectionUntilFirstUserAuthentication` (the simulator and Mac report no class, so the
  option itself is asserted).
- Unit: a copy missing or older than the Keychain is repaired by a transaction that changes nothing. A failed write
  fails it. Disable and forget delete the copy, and do so before the Keychain step, even when that step then fails.
- Simulator, signed widget without the Keychain group (today's failing case B): the activity stays, gets its token,
  updates and ends.
- Gate: entitlements as above. Static check. Independent PR review.
- After delivery, on the owner's iPhone: one typed ask, and one spoken ask **with the iPhone locked**. Both must stay visible, `life_activity`
  events must show an activity token, encrypted updates and an end, with no `dismissed_by_user` at the start.

Rollback: the previous app ignores the file. The Keychain item's format is unchanged. No host, relay or wire change.

## Milestones

- [x] Independent plan review · A01
- [x] App writes the copy, widget reads it · A02
- [x] Simulator proof with the Keychain denied · A03
- [ ] PR review, merge, phone build · A04
- [ ] Owner's iPhone · A05
