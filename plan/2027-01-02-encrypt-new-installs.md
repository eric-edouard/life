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

### The key

One recovery key, as today, for the files and the backup. It is made with the volume, written to `state/backup.key` inside
it, marked unsaved, and seals the volume's key. `startBackup` uses it when it is there instead of making another.

Today `isBackupKeyUnsaved` is false without a backup, and setup skips the `backup` page when there is no cloud folder. So if
everyone saves a key, both change: the unsaved mark counts by itself, and the page shows the key without a folder. Setup must
not jump to the key before that page. If only people with a backup do, the key is made by `startBackup` as today and sealed then.

**Waiting on the owner:** whether setup shows that key to everyone, or only to people who turn on a backup. Recommended: everyone,
once, on the page that exists (`backup`), before pairing. Before it is saved, the login Keychain holds the only usable
key, and what could be lost is what setup has read so far.

### Windows: mark the folder before anything is written

`superviseCommand` marks `MACHINE_DIR` with EFS before the setup page is served, when no owner is set up there. New files
inherit it. The existing pass at start sweeps the rest. The backup gate stays for installs that already have an owner.

An administrator resetting a local password loses the EFS key. The EFS certificate is exported, protected by the recovery key and
outside the encrypted folder, only if everyone saves a key and the trial proves it opens the files again. Otherwise no
export: a backup already covers that loss.

Windows shows its own "back up your key" notice at the first EFS use (seen on a hosted Windows, 2 Jan 2027). Installs encrypted
since #6876 get it too. Setup must not let it come as a surprise.

### Computers that can't

One plain line on setup's first page and in Settings, with the reason and what to do: macOS older than 26 (update
macOS), not an administrator, Windows Home, a disk that isn't NTFS. Setup goes on. Never blocked, never silent.

## Trials before building

- [ ] macOS 26 and 27, clean: the volume made at first launch with no dialog, then an unattended restart.
- [ ] Whether an APFS volume role hides the volume from the sign-in dialog without an administrator. If so, drop the password step.
- [x] Windows: the first EFS use shows Windows' own "back up your key" notice.
- [ ] Windows: the exported certificate opens the files after a forced password reset.

## Checks that would expose a wrong result

- List every file written before the volume is mounted: none personal, none left under the mount point.
- macOS quits and reopens Life in the middle of setup (Screen Recording does): the volume is open before setup reads its
  place, and setup comes back to the same page.
- Kill the app at each step of the first launch: the next one ends with one Life, encrypted or plainly reported.
- After a first launch: no "Life Before Encryption", and Settings offers nothing to delete.
- A folder that is a link, a lock that can't be taken, two launches at once, a folder with one unknown file, an unreadable folder, a parked Mac, a helper Mac: no volume is made over it.
- Keychain item gone: the recovery key opens the files. Backup started later: the same key opens both.
- Key never saved: setup shows it again. Backup refused: the key is still shown, if the owner picks that.
- Move onto a new computer: the restored Life lands on the volume, sealed again with the key it brings.
- An update and a rollback on an install encrypted from birth.
- Windows Home and a refused EFS: setup finishes and says it is not encrypted.

## Milestones

- [ ] Plan review · First round on 2 Jan: reshape. Its five points are folded in, and the recheck waits for the trials.
- [ ] The owner's answer on the recovery key
- [ ] Trials
- [ ] Windows
- [ ] Mac
- [ ] Setup and Settings words, on iPhone, Mac, Android and Windows
- [ ] `docs/SECURITY.md`, `PRIVACYANDSECURITY.md`, public docs, `docs/product.md`
- [ ] Strict review and clean-machine proof
