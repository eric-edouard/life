# Move to a new Mac

How-to: take your Life, with its memory and its archive of deleted messages, to another Mac. Only one Mac should run
your Life at a time: two would read the same sources twice and hand your agent every request twice.

Life.app has no button for this yet (life#1679): it runs from a checkout, pointed at Life.app's folders, on each Mac:

```sh
export LIFE_STATE_DIR="$HOME/Library/Application Support/Life/state"
export LIFE_OWNER_DATA_DIR="$HOME/Library/Application Support/Life/data"
```

## On the old Mac

1. Run `bun life export <folder>`, a new folder on a drive the new Mac can read.
   The export holds your memory, Life's state, the archive and a list of every file with its checksum. It leaves out
   Life's secrets and any project file starting `.env`; the list names the secrets you will give again.
2. Quit Life from its menu, and remove it from System Settings, General, Login Items, so it doesn't start again.

## On the new Mac

1. Install Life as in the [install guide](install.md), without opening it.
2. Run `bun life import <the export folder>`. Life checks every file against the list, copies everything in, and
   counts it again. It refuses to import over an install that has already started. Then open Life.
3. Allow Life in Full Disk Access again. Your settings came with the export; check the sources you want are on.
4. Give the secrets again: setup asks for the AI sign-in and voice's ElevenLabs key.
5. Reach Life the same way as before ([connect](connect.md)). The new Mac has a new web address (or a new Tailscale
   name): its keys never leave the old one. [Update the connector's address](connect.md) in Claude or ChatGPT and pair
   them again.

A message deleted for everyone while neither Mac's Life is running is not kept, so keep the gap between the two short.
The first night on the new Mac reads the last 7 days again.

Next: [set up a backup](backup.md) on the new Mac, if you had one.
