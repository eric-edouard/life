# New installs are encrypted from the start [PLANNING]

Created: 2027-01-02
Branch: t3/encrypt-new-installs
Builds on [Encrypt Life's folder at rest](2026-12-31-encrypt-host-storage.md). Its decisions stand unless named here.

## Goal

The owner, 2 Jan 2027: any new user gets encryption by default. The one-time card is only for people who already have Life.

**Observable success.** On a clean Mac (macOS 26 or later, administrator account) and a clean Windows PC with EFS, Life's
folder is encrypted before the owner's name or any source is written. No question, copy, spare space or stop. A computer
that can't says so in setup and in Settings. An install that already has files behaves as today.

## Today

- Mac: the first launch makes a plain folder (`OneLife.takeLock`, then the gateway's state). Encryption is a later move.
- Windows: `superviseCommand` makes a plain folder. `storageEncryptionEligibilityOf` waits for a verified backup and a saved key.

## Decisions

### Mac: make the volume at the first launch

In `openThenRun`, before `run`. Only when all hold: the app runs from `/Applications`, macOS is 26 or later, there is no
`volume.json` and no conversion journal, this launch really holds `app.lock` (`.taken`, never `.unusable`), and Life's folder
is absent or a real folder (`lstat`, never a link) holding nothing but `app.lock`. A folder that can't be read, or holds
anything else, is never new. This runs before the early return for an unencrypted folder.

1. Journal, make the volume, save its key in the Keychain and read it back: the existing `make`, without its approval.
2. Take the control lock, remove `app.lock` and the empty folder (`rmdir` takes only an empty one), make the immutable mount
   point, write `volume.json`, mount there, check the UUID. Nothing is renamed aside and no `original` is recorded, so
   Settings never offers "Delete original".
3. Start Life. A crash at any step is undone or finished by the next launch, as for a conversion. Nothing personal exists yet.

If it fails, Life starts on a plain folder, records why, and setup and Settings say so. The card then offers the move later.

Only `make`, `undo` and the journal are shared with the conversion. Its copy, swap, space check, backup gate and relaunch are
not used.

### The administrator password is not needed to encrypt

Making and opening the volume needs none on an administrator account (trials of 31 Dec). Only the `fstab` line does. Without it
Life still opens the volume by itself after a restart, and macOS shows its own dialog, which can be dismissed.

So files are encrypted at once, and the line is added by the approval that exists: on the phone, over the Mac link, right
after pairing. Someone who also turns on Unlock types the password once for both. Skipping it is no dead end: Encryption
says macOS may ask after a restart, and offers the fix only where it can run.

**Not solved yet:** a helper Mac and someone who never pairs a phone can't run that approval, and would see the dialog after every
restart. The volume role trial decides: if a role keeps the dialog away, this whole step goes. If none does, this section
changes before anything is built.

No password field in Life's own Mac window: macOS 27 refuses the line from its own dialog, and teaching people to type an
administrator password into an app window is a bad habit to start.

### The key: Life keeps it, nobody handles it

The owner, 2 Jan 2027: nobody saves a key, or they paste it in their notes. So setup never shows one by default. Life makes one
recovery key, as today for both the files and the backup, and puts the copies away itself.

| Where a copy goes | When | What it needs |
| --- | --- | --- |
| Mac: iCloud Keychain, by Life.app | with the volume, before any phone | a new signing right, below |
| iPhone: iCloud Keychain | by itself at pairing, and at any later connection while the key is unconfirmed | `BackupKeys.swift`, as today |
| Android: Keystore, and Google's Block Store when `isEndToEndEncryptionAvailable()` is true | the same | `play-services-auth-blockstore` |

iCloud Keychain is end-to-end encrypted by Apple. Block Store is Google's silent equivalent: 16 entries of 4 KB, kept over a
reinstall and restored on a new phone if the person has Google's backup on. Without a screen lock the key stays on the phone.

**Making and confirming.** The key is made with the volume (Mac) or at the folder's mark (Windows). `startBackup` reuses it instead
of making another. The unsaved mark counts without a backup. A phone gets a key still unconfirmed through one new
phone-only, Mac-link-only route, keeps it, reads it back, and confirms it by its id with `POST /backup/key-saved`, as today. Only that
clears the mark: macOS can't say whether iCloud Keychain is on, so the Mac's own copy never does. Encryption never waits for it.

**Getting it back.** A Mac reads it from iCloud Keychain. Any computer can get it from the paired phone, over the Mac link,
after Face ID or the fingerprint and a tap on the phone that names the computer. Restoring then pairs the phone first. Typing the key stays as the last way.

**A bug found here.** Life.app 1.x already tries to read synced keys when Life moves (`Keychain.readSyncedBackupKeys`). The
released app is signed with no Keychain group, which Apple requires for synced items (TN3137), and the iPhone writes to its own group. So that
read very likely always finds nothing. Both apps need one shared group, for this key alone (never the phone's own group, which holds its
tokens). Life.app needs a Developer ID profile embedded, as its window has. A wrong profile stops the app from opening, so
the packaged app's launch is checked before any release. The iPhone copies a key it already holds to the shared group and deletes nothing.

**When Life can't keep it alone.** The key page stays for these, never as a step for everyone:

- No phone paired and a backup on: after "Pair later", setup shows the key page. Without a copy elsewhere, a dead computer
  takes the backup with it.
- No phone and no backup: no page. Settings says the key is only on this computer until a phone is paired. A Mac says it
  is in this Mac's Keychain, and on the person's other devices if iCloud Keychain is on.
- Settings can always show it, for a password manager or paper.

**What can still be lost.**

| What is lost | What opens the files |
| --- | --- |
| The phone | the computer, as every day; the next phone gets the key again |
| The computer's own key (Keychain reset, Windows password reset by an administrator) | the copy from the phone or iCloud Keychain |
| The computer | the backup, with that copy. No backup: nothing, encrypted or not |
| The Apple or Google account | the computer; the phone's local copy |
| The computer, and every phone and account holding the key | nothing, unless the person kept the key. Settings says so |

A new phone must get a key that is already confirmed. Each pairing therefore asks once for the key, and the computer answers the
phone app alone. This replaces "then never again" in `docs/SECURITY.md`.

**Why not a passkey.** A passkey can unlock a key (WebAuthn PRF; WhatsApp offers passkeys for its backups). It lives in the same
iCloud Keychain or Google account as Life's own item, so it survives nothing more. It adds a prompt, a web domain tied to the apps and, on
Windows, a recent update. WhatsApp itself says a lost passkey can't open the backup. **Why not 1Password by default:** few people have it, and no app can write
to it silently. It stays a good place for the fallback.

**Waiting on the owner:** the automatic copy to Apple, and to Google as a new recipient. Both are in the list of what leaves the
computer, which changes only with his yes. If Google is a no, Android keeps the key on the phone alone.

Rules to replace in the same PR: `docs/SECURITY.md` ("No automatic phone handoff on pairing", "then never again", "Android uses local
Keystore"), `.claude/rules/acts-and-sends.md` (backup from the phone), `docs/glossary.md`, the public docs.

### Windows: mark the folder before anything is written

`superviseCommand` marks `MACHINE_DIR` with EFS before the setup page is served, when no owner is set up there. New files
inherit it. The existing pass at start sweeps the rest. The backup gate stays for installs that already have an owner.

An administrator resetting a local password loses the EFS key. The EFS certificate is exported, protected by the recovery key,
outside the encrypted folder. It is a file Life writes and reads by itself, built only if the trial proves it opens the files for
an account that never had the key.

Windows shows its own "back up your key" notice at the first EFS use (seen on a hosted Windows, 2 Jan 2027). Installs encrypted
since #6876 get it too. Setup must not let it come as a surprise.

### Computers that can't

One plain line on setup's first page and in Settings, with the reason and what to do: macOS older than 26 (update
macOS), not an administrator, Windows Home, a disk that isn't NTFS. Setup goes on. Never blocked, never silent.

## Trials before building

- [ ] macOS 26 and 27, clean: the volume made at first launch with no dialog, then an unattended restart.
- [ ] Whether an APFS volume role hides the volume from the sign-in dialog without an administrator. If so, drop the password step.
  A first run on disk images proved nothing: the plain control showed no dialog either. Only a real restart can tell.
- [x] Windows: the first EFS use shows Windows' own "back up your key" notice.
- [ ] Windows: the exported certificate opens the files for an account that never had the key. A first run after a password reset
  proved nothing: the files opened before the import too.
- [ ] Life.app signed with a Developer ID profile and the shared group: it opens on a clean Mac, and writes and reads a synced item.
- [ ] That item reaches an iPhone on the same test Apple account, and the other way round.
- [ ] Android: the key is back after an uninstall, and on a second phone. Google tests cloud restore only for an app on Google Play, where
  Life isn't yet. Until it is shown, the app never claims a new phone will have it.

## Checks that would expose a wrong result

- List every file written before the volume is mounted: none personal, none left under the mount point.
- macOS quits and reopens Life in the middle of setup (Screen Recording does): the volume is open before setup reads its
  place, and setup comes back to the same page.
- Kill the app at each step of the first launch: the next one ends with one Life, encrypted or plainly reported.
- After a first launch: no "Life Before Encryption", and Settings offers nothing to delete.
- A folder that is a link, a lock that can't be taken, two launches at once, a folder with one unknown file, an unreadable folder, a parked Mac, a helper Mac: no volume is made over it.
- Keychain item gone: the recovery key opens the files. Backup started later: the same key opens both.
- No phone, a backup on: the key page shows. A phone paired later: the key goes to it and the page never returns.
- The key route answers the phone app over the Mac link alone: never the web address, the Mac app, a connector tool, an agent or another paired app. A phone
  unpaired meanwhile gets nothing. No log, event or error holds the key.
- A phone never sends a key to a computer without Face ID or the fingerprint and a tap naming that computer.
- iCloud Keychain off, Android with no screen lock, no Google Play services: the phone's local copy is kept, and the words say only that.
- Move onto a new computer: the restored Life lands on the volume, sealed again with the key it brings.
- An update and a rollback on an install encrypted from birth.
- Windows Home and a refused EFS: setup finishes and says it is not encrypted.

## Milestones

- [ ] Plan review · First round on 2 Jan: reshape. Its five points are folded in, and the recheck waits for the trials.
- [x] The owner's answer on the recovery key · 2 Jan: nobody should handle one
- [ ] The owner's yes to the automatic copies (Apple, Google)
- [ ] Trials
- [ ] The key: handed to the phone by itself, kept, and given back
- [ ] Windows
- [ ] Mac
- [ ] Setup and Settings words, on iPhone, Mac, Android and Windows
- [ ] `docs/SECURITY.md`, `PRIVACYANDSECURITY.md`, public docs, `docs/product.md`
- [ ] Strict review and clean-machine proof
