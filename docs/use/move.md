# Move Life to another computer

How-to: move your Life, with its memory, archive of deleted messages and voice recordings, to another Mac or Windows PC.
Only one computer should run your Life at a time: two would read the same sources twice and hand your agents every request twice.

Moving uses your encrypted [backup](backup.md) so the two computers never need to be on at the same time.

## On your old computer

1. Make sure you have an encrypted backup set up in a cloud folder (iCloud Drive, Google Drive or OneDrive) or on an external drive.
2. Open the Life menu (menu bar on Mac, system tray on Windows) and choose **Move to another computer…**.
3. Click **Prepare to move**. Life stops its background services, saves a fresh encrypted snapshot of your memory, message archive and voice recordings, and parks this computer so it stays quiet.
4. Keep this computer on until your cloud drive finishes uploading. On Mac, the resting screen shows when iCloud Drive has finished syncing.

If you change your mind before activating another computer, click **Resume on this Mac** (or **Resume on this PC**) on the resting screen.

## On your new computer

1. Install and open Life on the new computer ([install guide](install.md)).
2. If your synced backup folder is already on disk, Welcome offers **Move your existing Life here** alongside **Start a new Life**. Otherwise click **I already have a Life** at the bottom of Welcome.
3. Choose the backup folder (or pick an external drive). If the old computer is still running, park it first; the screen refreshes automatically once it finishes, or click **Check again**. If the old computer is gone, choose **My old computer is gone**.
4. If the field is empty, enter your recovery key or, on a Mac, click **Use key from iCloud Keychain**. Then click **Move Life here**.
5. Once restore finishes, Life lists what is left to reconnect: only what you used, such as Google, each messaging app, your AI, your phone and, on a Mac, its permissions. Most lines have a button that opens the right page; 1Password and connected Lives are reconnected in **Settings** on your phone, and plugin keys are added again in Terminal ([how](plugins.md)). A line ticks once it works here; for plugins you left on, once the keys they had are here and they start (only the plugin itself can try its keys). A line says so when something didn't come over, or when Life can't tell. Click **Finish later** to stop: the list stays under **Finish setup** (the **L** menu on Mac, the setup page on Windows) until everything Life knows you used works and you click **Done**.
6. If you still work on your old Mac, click **Add a computer** under that list (or in the **L** menu) to copy a one-time key, then click **Connect to your main Mac** on your old Mac to keep sending its photos and screen words.

A message deleted for everyone while neither computer's Life is running cannot be kept, so keep the gap between the two short.

## From the command line (advanced)

The same flow is available from the CLI:

- `bun life move prepare` saves the final encrypted snapshots and parks this computer.
- `bun life move resume` unparks this computer if another computer has not taken over.
- `bun life move discover [folders...]` lists detected backup repositories and whether another computer is active or parked.
- `bun life move summary` lists what is left to reconnect after a move, and `bun life move finish` ends that list.
- `bun life move restore <folder> --key-stdin` restores from a backup folder onto a fresh or parked install (pass `--takeover` if the old computer is gone).
