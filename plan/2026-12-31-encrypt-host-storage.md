# Encrypt Life's folder at rest [IMPLEMENTING]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/encrypt-host-storage
Supersedes the open credential milestone in [Protect host storage](2026-12-29-host-storage.md).

## Goal

Copying Life's files, or reading the disk without the owner's sign-in, does not expose the owner's life. Owner's limits:
no feature regression, no added friction, and restarts stay unattended.

**Observable success.** After an unattended restart every helper runs and Life answers. Without the key, the storage
holds no readable memory, archive, recording, database, Git object or state file. Backup, restore, Move, update and
rollback still pass.

**Not covered.** Software running as the signed-in owner reads what the owner can. On a computer that signs in by itself
with disk encryption off, someone holding the whole disk can recover the sign-in and so the key. Say both plainly in
`docs/SECURITY.md`. Logs in `~/Library/Logs`, system temp files, sources' own stores and personal T3 stay outside.

## Decision: encrypt the volume, not each file

Git, SQLite, restic, bridges, the embedded T3, media tools and agents all open plain paths. Encryption inside Life would
need a key in each and would break those Life does not own. Paths and readers stay as they are.

### Mac: a native encrypted APFS volume mounted at Life's folder

It sits in the same container as the user's data, so both share free space. Trials with synthetic data, 31 Dec 2026:

| Host disk filled, then forced unmount | SQLite intact, all acknowledged rows present |
| --- | --- |
| Plain volume | 3 of 3 |
| Native encrypted volume | 3 of 3 |
| Encrypted sparse bundle | 0 of 3 |

**Rejected: encrypted disk image.** It needs no administrator, but lost data in that trial.

**One owner of the unlock: Life.app.** It takes `app.lock`, opens the volume, and only then reads `MacRole` or starts the
supervisor. Update recovery needs no volume.
A launchd job whose folder is inside a locked volume fails without writing, then starts by itself after the mount (6 s
in the trial). The satellite job gets the same working folder and logs in `~/Library/Logs`.

**A small control folder stays outside the volume**, beside Life's folder, with nothing personal in it:

- `volume.json`, the volume's UUID. Its presence means this install is encrypted, so a locked volume is never mistaken
  for a fresh install.
- `app.lock`, taken before unlocking, so two launches cannot race. Only a lock actually taken lets Life start, on both
  launch paths. Today a lock that cannot be opened lets it start.
- The whole `host-update` folder: versions, times and ids only. Two mirrors of settings, `update-checks-policy.json` and
  `connector-origin.json`, stay in Life's folder. The recovery
  watcher reads `serving.json` to know the new app works: left behind, every update would roll back. Rollback swaps the app with one
  rename, which cannot cross volumes, and must run when Life.app cannot. One function gives this path to the app, the
  watcher and the server: the control folder on an encrypted Mac, today's folder on any other install and on Windows.
  Conversion refuses while a transaction is unreadable or unfinished, or a watcher is loaded, so an armed watcher never
  sees the path change. A finished transaction stays on disk and does not count. A test or worktree state folder never
  resolves to the live control folder.
- The conversion's journal, and the volume key sealed with the backup's recovery key.

**Fail closed.** With `volume.json` present and the volume not mounted there, Life.app starts no helper, takes no role
and says what is wrong. The locked mount point is immutable, so nothing can create a second, empty Life. Covers host,
helper and parked Macs.

**One administrator approval, when encryption is switched on.** Creating and opening the volume needs none on an
administrator account. Keeping macOS away from it does: without an entry in `/etc/fstab`, macOS shows "Enter a password to
unlock the disk" at every sign-in, even though Life.app opens the volume by itself. The entry is
`UUID=<volume> none apfs rw,noauto,nobrowse`; `nobrowse` also hides the volume from Finder.

- Ask through what Life already has: an admin command he approves on his phone.
- Add only Life's own line and keep every other. Check that it is there before copying anything. No approval, no encryption.
- If the line is lost later, Life still opens the volume and only the dialog comes back. Life says so and offers the repair.

**Restart trial**, 31 Dec 2026, disposable macOS 26.6.2 that signs in by itself, FileVault off, a Developer ID app with
Life's Keychain calls started by a login job:

| Setup | Restarts | Opened by itself | macOS dialog |
| --- | --- | --- | --- |
| No `fstab` entry | 2 | 2 | every time |
| Key also saved as macOS's own volume password | 3 | 3 | every time: macOS trusts only an item it made |
| `fstab` entry | 3 | 3, in 1.4 to 2.7 s | none |

The key was read without a dialog after replacing one Developer ID build with another. Life's own updater is
checked before the original is deleted.

**Full app**, 1 Jan 2027, disposable Macs: on macOS 26.6 and 27.2 the move, two unattended restarts, backup, restore and deletion passed
from a phone. On macOS 27.2, macOS refuses the `fstab` line from its own administrator dialog, with or without Full Disk Access, so the
phone is the only approval. On macOS 15, `diskutil mount` asks for an administrator every time, so encryption needs macOS 26. With
40,000 more files, Spotlight reading them made Life give up a good copy: Spotlight's read-only files no longer count as using the folder. The
move then took 41 s, with Spotlight still reading and every file equal.

Creating with `-nomount` leaves the volume owned by root, so create and mount in one step. A launchd user job opened the
volume over an immutable folder, and a wrong key was refused.

**No encryption without a recovery key.** A reset account password, a new computer or a changed signing team can lose the
Keychain item. An install with backups off has no recovery key, so encryption would add a way to lose everything. Both
hosts encrypt once backups are on and one backup has been verified with its key. Until then Life says its files are not
encrypted. When Move or setup replaces the recovery key, seal and verify a new copy before dropping the old one.

### Windows: EFS on Life's folder

New files, atomic replacements, hard links, Git and SQLite journals came out encrypted, with no measured slowdown.
A file moved in from elsewhere on the disk stays plain, so publication must encrypt it (`File.Encrypt` works in place). Another
administrator with full file permissions was refused both read and copy, while a plain control file opened. EFS is absent on Windows Home
and off NTFS: report that truthfully, never as protected.

EFS leaves file and folder names readable, and some names carry a person or project. Resetting the account's password as
administrator, or reinstalling Windows, loses the key: restore from backup. Say both in `docs/SECURITY.md`.

### Restore and Move on both hosts

They unpack the whole memory and recordings into the system's temporary folder, where a crash leaves them readable. Stage
them inside Life's folder instead.

## Conversion

Needs the owner's yes on evidence from a copy, because it moves the only live archive.

- **The original stays whole until a restart has passed.** Copy everything to the new volume, compare every file's hash
  and metadata, then swap by renaming the original aside and mounting in its place. Never delete entry by entry.
- Refuse without room for the full copy and a margin. About 27 GB on the owner's host is release builds, debug symbols
  and downloadable models. Move the release output out of Life's folder first.
- Before copying: a verified backup less than 48 hours old that the owner's own copy of the recovery key opens, and no active
  update or Move. Record each launchd job's state in the journal, then disable the jobs, not only stop them, so a restart
  cannot start them.
- Swap in this order: rename the original aside, create the immutable mount point, mount, check the mounted UUID, restore
  each job to its recorded state. With an open journal, Life.app finishes or undoes the conversion before anything else.
- **Undo.** Before the swap, drop the new volume. After it and before new writes, rename back. Once Life has written to
  the volume the original is stale: keep it as a dated copy, never start it, and repair forward.
- The original is readable and holds `backup.key`, which opens the sealed key. Claim no protection until it is gone.
- Delete the original after an unattended restart, a verified backup from the new volume and the owner's yes.
- Deleting it does not erase old blocks or local snapshots. Say so.
- The key is random and never in arguments, logs or settings.
- An older app cannot open the volume after a restart. Add the unlock code to `rollback-shape.ts`, and convert only when
  the installed app and the copy that rollback would restore both can. Check those binaries, not the release number.

## The switch

The owner's pick, 31 Dec 2026: `docs/design/2026-12-31-encryption/visual.html`, with Life asking once. One **Encryption** row
under Backup on the Computer page, its sheet, and one request from Life. Same on iPhone, Mac and Android.

- **One status, read and never guessed:** `storageEncryption` from #6876, also in `read_settings` and never cached there. On a Mac
  it comes from the control folder: `off` with its reason (and the bytes missing, when it is space), `encrypting`, `on`, and `on` with the
  original's size, recorded at the swap. Windows keeps its own states and shows no button: it encrypts by itself.
- **The tap.** Only the owner's paired phone may ask. Life never does it alone, and no connector tool can. The server
  checks that this is a Mac host with a proven recovery key, then writes one request with a fresh `id`
  into the control folder. Life.app picks it up and runs `prepare` while Life still works, puts the `id` in the journal, then starts itself
  again, and that launch copies and swaps.
- **The one approval, on the phone.** macOS refuses it from a dialog on the Mac (see the full app trial):
  - Face ID or fingerprint and the computer's password, over the Mac link only. The server takes the same single-run lock as an
    administrator card and checks `adminRunProblem` and the password before it writes the request. It waits at most 60 s for the journal
    with that `id`, checks that the volume exists and has a valid UUID, and adds Life's fixed `fstab` line through `run-admin-command.ts`. Nothing in
    that command comes from a caller. The password is dropped however it ends. Life.app waits for the line, two minutes at most.
  - A window on the Mac shows the state and points to the phone. It can only delete the original.
  - `.claude/rules/acts-and-sends.md` and `docs/SECURITY.md` name this second user of the administrator runner in the same PR.
- **Nothing else moves meanwhile.** `prepare` refuses while an update is active, and no update starts while it runs. Quitting ends it. If
  Life.app can't start itself again after `ready`, it undoes the empty volume and records why, so no journal waits for a surprise launch.
- **While it copies** Life answers nothing. An app says "Encrypting" in place of "Not connected" only after it has read `encrypting`, for an
  hour at most, and stops at the first fresh answer that says otherwise. A refused tap shows its reason at once.
- **Life asks once:** a fixed card only the server can make, when a Mac could encrypt and has not. "Encrypt" opens the sheet and
  answers nothing by itself; "Not now", or encrypting, settles it for good. The request log is the only memory of it.
- **Delete original** cannot be undone, and it is the only other copy of the archive. The swap records `swappedAt` and the Mac's boot session. The
  server offers it only when a memory backup and, where recordings exist, a voice backup were both verified by this computer after
  `swappedAt` with no error since, read by the same gate as Windows. Then only the owner's tap, confirmed once. Life.app itself, right before deleting, checks again: another boot
  session in which it opened the volume, the volume mounted at Life's folder with the recorded UUID, no unfinished journal, no update, the
  original a real folder (not a link, not a mount point) at exactly the recorded path. It deletes that folder only and reports the space that came back.
- A refusal shows its one reason in plain words and Try again.

## Build notes

- The volume key has its own Keychain service. `Keychain.all()` puts everything under `Life` into every helper's environment.
- Encryption waits for a verified backup and for the owner to have saved the recovery key (`isBackupKeyUnsaved`).
- Life.app reseals the key when Move replaces the recovery key: the old one may be gone.
- Conversion disables helper jobs, never Life.app's own login item, which has to finish or undo it.
- `OneLife.step` also starts Life after 50 looks at a held lock. It must quit instead.
- Four staging folders move, two of them carry secrets: `move-restore.ts`, `move.ts`, `move-handoff.ts` twice. Sweep what a
  crash left.
- If the administrator approval is declined, delete the empty volume and its Keychain item, or macOS asks for its password.

## Checks that would expose a wrong result

- Rollback of an update on a real mounted volume, with a restart in the middle and Life.app missing.
- Host, helper and parked roles with the volume locked: no helper starts, no file is written, no role is taken.
- A crash and restart between every conversion step: one Life, one set of writers, every hash equal, every job back.
- After every restart, a picture of the screen: no password dialog. A process list alone missed it in the trial.
- The Keychain item gone: the owner's recovery key opens the volume, also after Move replaced that key.
- A crash while restore or Move unpacks: nothing readable outside Life's folder.
- Windows: after backup, restore, Move and import, every file under Life's folder has the encrypted attribute.
- Disk filled while Life writes: every store passes its integrity check.

## Milestones

- [x] Platform trials · Full disk, internal-disk privileges, login-job unlock, EFS against another account.
- [x] Restart trial · Opens by itself. Needs one `fstab` line to stop macOS asking for a password.
- [x] Plan review · Passed on 31 Dec after two reshapes. Its notes are under Build notes.
- [x] Control folder · `app.lock` and `host-update` outside Life's folder, satellite job, release output moved out.
- [x] Mac storage · Create, unlock before any helper, fail closed, fresh install, sealed key copy.
- [x] Windows storage · EFS, moved files, truthful status on Home. Merged as #6876. Not run on a physical Windows Home PC.
- [x] Conversion · Whole copy, swap and undo, on made-up data in disposable Macs (macOS 26 and 27).
- [x] The switch · Status, tap, approval on the phone, one request, deletion of the original, on three apps. Merged as #6886.
- [ ] Recovery · Backup, restore, update and rollback passed. Left: an update between two signed builds on an encrypted Mac, before the owner's conversion.
- [ ] Live · Owner's yes, conversion, unattended restart, readings before and after.
- [x] Docs · `PRIVACYANDSECURITY.md`, `docs/SECURITY.md` and both plans match what shipped.
