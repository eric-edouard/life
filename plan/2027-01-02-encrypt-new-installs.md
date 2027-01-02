# New installs are encrypted from the start [IN PROGRESS]

Created: 2027-01-02
Branch: t3/encrypt-new-mac-installs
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

**Built, 2 Jan.** Encryption says macOS may show its window after a restart and that it can be closed. With a phone paired, one card
offers Stop asking. The approval adds the line to the volume Life already uses. Nothing in Life waits for it.

**The limit that stays:** a helper Mac, or someone who never pairs a phone, keeps macOS's window after each restart. Life opens its
files without it.

**No volume role instead.** Without an administrator, macOS 15 and 26 accept only Backup, Time Machine Sidecar and Enterprise Data
(hosted Macs, 2 Jan). Those are Apple's own, and Time Machine or a managed account could act on them.

No password field in Life's own Mac window: macOS 27 refuses the line from its own dialog, and teaching people to type an
administrator password into an app window is a bad habit to start.

### The key: Life keeps it, nobody handles it

The owner, 2 Jan 2027: nobody saves a key, or they paste it in their notes. So setup never shows one by default. Life makes one
recovery key, as today for both the files and the backup, and puts the copies away itself.

| Where a copy goes | When | What it needs |
| --- | --- | --- |
| Mac: iCloud Keychain, by Life.app | with the volume, before any phone | a new signing right, below |
| iPhone: iCloud Keychain | by itself at pairing, and at any later connection until that phone confirms it | `BackupKeys.swift`, as today |
| Android: Keystore, on that phone | the same | nothing new |

iCloud Keychain is end-to-end encrypted by Apple.

**Later: a copy of Android's key that outlives the phone.** Google's Block Store does it silently and end-to-end encrypted when the phone has a screen lock.
Google tests cloud restore only for an app on Google Play, where Life isn't yet, and Google would be a new recipient. So it is its own change, with
the owner's yes, once Life is on Google Play. It must store the key itself, never the Keystore-sealed bytes, which no other phone can open.

**Making and confirming.** The key is made with the volume (Mac) or at the folder's mark (Windows). `startBackup` reuses it instead
of making another. The phone keeps it, reads it back and confirms it by its id with `POST /backup/key-saved`, as today. Only that clears
the unsaved mark: macOS can't say whether iCloud Keychain is on, so the Mac's own copy never does. Encryption never waits for it.

Two questions are one today and must be split, or "Start backup" would answer the key and never start one
(`startFromPhone` in `backup-routes.ts`):

- *Has a phone kept the key?* The mark alone, with or without a backup: `readUnsavedKey`, `storage-encryption-gate.ts`.
  `GET /backup` keeps the other question until the handoff: both phones would say "Save recovery key" over a button that starts a backup.
- *Must setup show the key page?* (`mustSetupShowKey`) Only with a backup on, the mark still there and no phone about to keep the key: not
  while setup still has one to pair (`backup start --until-paired`), nor while a paired one is due it. A phone paired before phones kept
  the key never takes it, so for that person the page stays.

`startFromPhone` starts a backup whenever none is set. `foldersToOffer` keeps asking first whether one is set.

**Who can be told the key.** One new route, for the phone's app over the Mac link alone. Pairing a phone gives that pairing one grant: it can
ask until it confirms, then never again. A phone away for a week still gets it, so the grant has no end date, but it dies with the pairing.
The grant is kept by the pairing's client id. `POST /backup/key-saved` checks and ends the caller's own grant, not only the computer's one mark, and clears that mark
too. Otherwise a second phone could never confirm, and could ask forever. An older pairing, an unpaired phone and the Mac app get nothing. This is how a new phone gets a key an old one already confirmed.
It replaces "then never again" in `docs/SECURITY.md`. A paired phone can already read all of Life and control the computer, so the grant adds one thing: the key still
opens an old backup after that phone is unpaired. The computer's Settings say which phones were given it.

**Getting it back.** A Mac reads it from iCloud Keychain. Typing the key, read from the phone, stays as today.

Next, in its own PR with its own review: the phone hands it to a new computer, so Windows and Android need no typing either. Only to
the computer it is paired with now, whose link key came from the code scanned on that computer's screen, never by a name the computer gives itself.
Face ID or the fingerprint and a tap each time.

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
| The phone | the computer, as every day; the next phone paired is given the key again |
| The computer's own key (Keychain reset, Windows password reset by an administrator) | the copy from the phone or iCloud Keychain |
| The computer | the backup, with that copy. No backup: nothing, encrypted or not |
| The Apple or Google account | the computer; the phone's local copy |
| The computer, and every phone and account holding the key | nothing, unless the person kept the key. Settings says so |

**Why not a passkey.** A passkey can unlock a key (WebAuthn PRF; WhatsApp offers passkeys for its backups). It lives in the same
iCloud Keychain as Life's own item, so it survives nothing more. It adds a prompt, a web domain tied to the apps and, on
Windows, a recent update. WhatsApp itself says a lost passkey can't open the backup. **Why not 1Password by default:** few people have it, and no app can write
to it silently. It stays a good place for the fallback.

**The owner's yes, 2 Jan 2027:** automatic copies to iCloud Keychain and to each newly paired phone.

Rules to replace in the same PR: `docs/SECURITY.md` ("No automatic phone handoff on pairing", "then never again"), `.claude/rules/acts-and-sends.md` (backup from the phone), `docs/glossary.md`, the public docs.

### Windows: mark the folder before anything is written

`superviseCommand` marks `MACHINE_DIR` with EFS before the setup page is served, when no owner is set up there. New files
inherit it. The existing pass at start sweeps the rest. The backup gate stays for installs that already have an owner.

An administrator resetting a local password loses the EFS key. The EFS certificate is exported, protected by the recovery key,
outside the encrypted folder (`%LOCALAPPDATA%\Life Storage`, named by the key's and the certificate's ids). The trial below shows it opens the files again.
The folder is marked last: Windows makes its certificate on an empty throwaway file, Life exports it and reads the copy back, then marks.
So nothing needs undoing. If the export fails the folder stays plain, and setup says the files aren't encrypted, as for a refused EFS.
A restore brings another key, or Windows renews the certificate: the next start makes a copy for it.

This ships only with or after the phone's handoff: until then a password reset would lose files that only that key can open.

Windows shows its own "back up your key" notice at the first EFS use (seen on a hosted Windows, 2 Jan 2027). Installs encrypted
since #6876 get it too. Setup must not let it come as a surprise.

### Computers that can't

One plain line on setup's first page and in Settings, with the reason and what to do: macOS older than 26 (update
macOS), not an administrator, Windows Home, a disk that isn't NTFS. Setup goes on. Never blocked, never silent.

## Trials before building

- [ ] macOS 26 and 27, clean: the volume made at first launch with no dialog, then an unattended restart.
- [x] Whether an APFS volume role hides the volume from the sign-in dialog without an administrator. Dropped: see "No volume role instead".
  A hosted Mac shows no dialog even for a plain volume when its disks are read again. Only a real restart can tell.
- [x] Windows: the first EFS use shows Windows' own "back up your key" notice.
- [x] Windows: the exported certificate opens the files for an account that never had the key. Refused before the import, refused with a
  wrong password, readable after (hosted Windows, 2 Jan 2027).
- [ ] Life.app signed with a Developer ID profile and the shared group: it opens on a clean Mac, and writes and reads a synced item.
- [ ] That item reaches an iPhone on the same test Apple account, and the other way round.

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
- A grant already used, of an older pairing or of an unpaired phone gets nothing.
- iCloud Keychain off, or Android: the key is on that phone alone, and the words say only that.
- Start a backup with a key already made: a backup starts, with that key. No backup: setup never opens the key page.
- The same key in the iPhone's old and shared groups shows once.
- Move onto a new computer: the restored Life lands on the volume, sealed again with the key it brings.
- An update and a rollback on an install encrypted from birth.
- Windows Home and a refused EFS: setup finishes and says it is not encrypted.

## Milestones

- [x] Plan review · Third round on 2 Jan: pass with two changes, both folded in.
- [x] The owner's answer on the recovery key · 2 Jan: nobody should handle one
- [x] The owner's yes to the automatic copies · 2 Jan: Automatic
- [ ] Trials
- [x] The key: made once, reused by the backup, given to each paired phone by itself · #6967; setup hides it then
- [ ] Life.app's own copy in iCloud Keychain, after its trial
- [x] Windows · #6969
- [x] Mac · first launch, Stop asking · #6992
- [ ] The phone hands the key to a new computer (own PR)
- [x] Setup and Settings words, on iPhone, Mac, Android and Windows · #6992
- [x] `docs/SECURITY.md`, `PRIVACYANDSECURITY.md`, public docs, `docs/product.md`
- [ ] Strict review and clean-machine proof
