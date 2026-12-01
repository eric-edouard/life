# Back up and restore

How-to: keep a daily encrypted copy of everything Life holds, and bring it back on a new install. Backups are optional
and off until you set one up. They need [restic](https://restic.net) (`brew install restic`) and a folder to keep the
snapshots in, for example in iCloud Drive.

A snapshot holds your memory, Life's state and the archive of deleted messages and old note versions. It holds none of
Life's secrets (nor a project's files starting `.env`; a project's secret kept in another file is in it): API keys, the voice server token and paired apps are listed by name, and you give them again after a restore.

## Set it up

The app has no screen for this yet, so it takes a few commands in Terminal and a checkout of Life.

1. Keep the backup's password in the Keychain, and in your password manager too. Without it the backup can't be read.

   ```sh
   security add-generic-password -s "Life backup" -a restic -w
   ```

2. Create the repository:

   ```sh
   export RESTIC_REPOSITORY="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Life backup/restic"
   export RESTIC_PASSWORD_COMMAND='security find-generic-password -s "Life backup" -a restic -w'
   restic init
   ```

3. Ask Life where it is, from the checkout (`LIFE_STATE_DIR` points it at the app's settings):

   ```sh
   LIFE_STATE_DIR="$HOME/Library/Application Support/Life/state" bun life settings set '{"backup":{
     "repository":"~/Library/Mobile Documents/com~apple~CloudDocs/Life backup/restic",
     "password":"security find-generic-password -s \"Life backup\" -a restic -w"}}'
   ```

4. Quit Life from its menu and open it again, so it reads the new setting.

Life backs up once a day, after the night's run or from 09:00, and keeps snapshots as
[Operations](../operations.md#backups-and-exports) describes. A new install sets this up only in a cloud folder you
pick (iCloud Drive, Google Drive or OneDrive), with a password of its own.

Voice backs up into the same repository every day once a backup is set.
The nightly report's Last backup line says when the last one finished.

## Restore

1. List verified complete Life snapshots (with the two variables from step 2 set) and pick the snapshot ID you want:

   ```sh
   restic snapshots --host life --tag daily,life,complete
   ```

   Life and Voice share the same repository under separate hosts (`life` and `voice`) and only complete exit-0 runs get the `complete` tag. Always pick an explicit snapshot ID rather than restoring an unqualified `latest`.
2. Copy that snapshot ID out:

   ```sh
   restic restore <snapshot-id> --target ~/Restore
   ```

   The export lands inside it at its original path, ending in `Library/Application Support/Life/backup-staging`.
3. On a Mac where Life has never been set up, import that `backup-staging` folder as
   [moving to a new Mac](move.md) does (`bun life import`). Life checks every file against the export's list first.
4. Open Life: its setup asks for the secrets again (including your backup key, since `backup.key` is not stored inside the snapshot). Pair your assistants again.

To restore Voice's recordings from the same repository, list complete Voice snapshots with `restic snapshots --host voice --tag daily,voice,complete` and restore the chosen snapshot ID the same way.

An export from `bun life export` restores the same way, from step 3.
