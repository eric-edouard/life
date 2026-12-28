# Export format: lifelog-export v1

The backup format, written and read by `apps/ios/Kit/Sources/Export`. Since PR 595 the phone no longer exports a
conversation as text or audio; only the backup remains.

## Times

- **Capture time** is Unix milliseconds of original capture (Pendant clock, drift-corrected). Never the time
  audio arrived on the phone.
- An item covers exactly its requested range: a whole conversation or part of one. Words, edits and
  location fixes are included when they start inside it; anything crossing an edge is cut at the edge.
- **Audio time** is milliseconds into the item's audio. Both audio files start at the range start and run
  linearly to its end. Stretches the Pendant did not record are silence and listed under `unrecorded`. So
  `audioMs = captureMs - start.captureMs`, always. Silence skipped for transcription is never cut from exports.
- "Did not record" means no playback file covers the stretch. Audio not yet derived counts too, so export once
  processing has caught up.
- SRT and VTT cues use audio time, so they play alongside the audio. The VTT note gives the UTC start.
- TXT and Markdown show local wall-clock times in the time zone named in the header.

## Conversation ids

A conversation's id is the capture instant it started at when it was first seen (its anchor, Unix milliseconds). A
later grouping run keeps the id while the conversation still covers that instant, or starts at most 2 s after it, so
titles and edits stay attached (`grouping.ts`). A split keeps the id on the part that holds the anchor; a merge keeps
the earliest anchor it covers.

The id is a UUID with the anchor's milliseconds in the last 48 bits of an otherwise zero UUID, with version and
variant 8: `00000000-0000-8000-8000-` followed by 12 hex digits of milliseconds (`anchorId` in `grouping.ts`). The
server reads the anchor back from it to keep ids stable. Conversations from before the rebuild keep the ids the
phone gave them in the same form (`ConversationID.serverID`).

## The time map

What is uploaded for transcription is not the raw recording. Each fragment keeps only the capture intervals worth
sending (speech, minus the quiet ranges), played back to back with a short silence between them, the separator: 400 ms
today (`TimeMap.swift`). A transcript's times are seconds into that prepared audio.

- Each speech fragment goes to the server with its time map: its kept intervals in order (`[start, end)` in Unix
  milliseconds) and `separatorMs` (`PUT /sources/{id}/speech/{firstPage}`); the server joins a block's fragments and
  their maps. A job from before the rebuild keeps the map copied from its part; one the phone uploaded whole, before
  the server cut blocks, has its own.
- Capture time of a prepared position: walk the intervals, each followed by one separator. A position inside an
  interval maps linearly into it.
- A turn's start inside a separator moves forward to the next interval; it ends with its last word, so a turn never
  starts or ends in cut-out silence. A turn may span several intervals.
- A word always lands inside one interval, the one it starts in, and its end is cut at that interval's end: the
  provider stretches a word over the separators and silence after it (a short word has lasted 94 s).
- Past the last interval there is no capture time.
- A fragment the server cut from a thin phone's pages (`page-audio.ts` `fragmentAudio`) is the Pendant's own Opus
  packets with no pre-skip, each interval narrowed to whole 20 ms packets and split where packets don't follow each
  other; its separator is 0.4 s of CELT silence frames.
- A job whose audio the server joined from speech fragments (`audio.ts` `joinOggOpus`, `cutter.ts`) has
  `starts` in its map: where each interval begins in the joined audio, in ms, from packet counts and pre-skips. Each
  fragment's encoder delay and padding put a seam a few tens of ms past the uniform rule. With `starts`, an
  interval begins there, not one separator after the one before; everything else above holds
  (`transcript.ts` `startsOf`). `fixtures/fragments` holds a joined file the phone's tests decode.

- The prepared audio is kept as the job's audio in the audio store (`GET /transcripts/{jobId}/audio`). Only inside one
  interval do its time and capture time run together, so a "Who's this?" clip cut from it stops at the end of the
  interval it starts in (`transcript.ts` `keptAt`). The phone opens that Ogg file with precise timing: without it
  AVFoundation guesses a position from the average bitrate, and a clip 15 minutes in played 30 s early.

The phone (`TimeMap`) and the server (`transcript.ts` `captureMillis`, `keptAt` the other way) both map this way.

## manifest.json

| Field                     | Meaning                                                                                                         |
| ------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `format`, `version`       | `"lifelog-export"`, `1`.                                                                                        |
| `kind`                    | `backup`.                                                                                                       |
| `appVersion`, `createdAt` | Who wrote it and when (ISO 8601).                                                                               |
| `files[]`                 | Every file except the manifest, same shape.                                                                     |
| `unsupported[]`           | `item`, `what`, `reason`: anything requested but not included, such as a conversation no longer in the library. |

## Full private backup

A separate feature (Settings, Backup & restore). It copies the app's stores as they are, so nothing is lost:

```
manifest.json                         kind: "backup", no items
sources.json                          device, page range and path of each raw pack
stores/                               the app's Application Support/lifelog folder
  source/source.sqlite                receipts, gaps, clock syncs, incidents
  source/packs/1.pack …               raw Pendant pages
  library/library.sqlite              the feed's cache, the outbox, location history; the old pipeline's tables
  timeline.sqlite                     the scanned timeline; the old pipeline's parts
  derived/<device>/*.json             playback sidecars: analyzer labels and decode gaps
```

Every file is in the manifest with its size and SHA-256. Databases are copied first as consistent snapshots
(`VACUUM INTO`) while capture keeps running; packs only grow, so every receipt points at bytes already copied.
Derived audio is left out: it is rebuilt from the packs. So is `upload/upload.sqlite`: its cursor starts over at the page
holding the source's `sentThrough`, around what `GET /sources/{id}/blocks` holds. Voice embeddings are never exported, in any kind: the
library does not hold them.

## Raw backup in the audio store

The server keeps the phone's raw data so the archive survives losing the phone. Everything is under `raw/`:

```
raw/<sourceId>/<packName>-<sha256>.pack            a sealed raw pack, as the phone holds it
raw/<sourceId>/source-db/<yyyy-mm-dd>-<sha256>.sqlite   a VACUUM INTO snapshot of source.sqlite
```

A pack is uploaded once with `PUT /backup/packs/{sourceId}/{packName}` (at most 64 MB, `X-Content-Sha256` set and
checked). `GET /backup/{sourceId}` streams each pack and source snapshot through SHA-256 in the store.
Only files matching their receipts count as held. A verified retry replaces a damaged file atomically. The snapshot holds the receipts
that say how to read the packs; the server keeps one per UTC date, the last 7. Packs hold everything the Pendant
heard: they are stored and never sent to MAI, `apps/voice-identity` or a model, and
no server code but `backup.ts` knows these keys. Speech audio of transcribed jobs is separate: a job's audio is under
`blocks/`, or `jobs/<sha256>.ogg` for jobs from before blocks.

### The phone's side

`Uploader.backUp` (`Kit/Sources/Upload/Uploader+Backup.swift`) runs in a lane of its own beside the driver's runs,
one round at a time, only on Wi-Fi, a wire or while charging: an item can take minutes, and fragments never wait for it.
A round goes until nothing is owed, the server can't take more, or the connection drops; the next run starts the
next. In order:

1. **Today's snapshot**, once per UTC date: `VACUUM INTO` from a connection of its own, as the full private backup does.
2. **Sealed packs**, oldest first.

A pack is sealed once the store has rolled to a newer one (any but the highest-numbered `source/packs/<n>.pack`); the
open one waits. Its name is `<n>`. The phone memory-maps each pending pack and compares its hash with
all the hashes held for that name before sending. A size change reopens a pack. When a snapshot or pack is due,
the phone also reopens receipts whose hash the server no longer holds. For inventory only, the server
reuses a verified hash in memory while the file identity, size, change time and modification time match.
Uploads and archive transfers verify the bytes independently.

Progress is the `backup` table of `upload.sqlite`: one row per pack or snapshot date, with its outcome (`sent`,
`held` when `GET /backup/{sourceId}` already had it, or `skipped: <why>` after a 4xx). A 5xx or 429 stops
the round and the item goes next run; no connection stops the driver's run. The server's page in Settings shows what is left.
The backup reads the store's files only, but for the step below. Nothing it does reaches `PageSink.ackableIndex`.

### Raw audio he doesn't keep

When the owner chose to keep less than everything, `GET /backup/{sourceId}` names those times (`keptLess`). It is absent
otherwise, and none of this runs. Before sending, the phone (`Uploader+Release.swift`) then lets go of each page captured in them
that came over a day ago and whose speech was sent: it overwrites the page's bytes in its pack, deletes the playback files made of it,
and deletes a sealed pack left empty. The receipt stays, marked `released`, so the ACK reads as before. A page the clock is anchored by stays until the next anchor.
A pack that still holds such a page waits. The snapshot goes without the bytes kept as evidence of damage recorded in those times or the 7 days after.
Pages of a pendant replaced since are treated the same, and go after 7 days even unsent: nothing sends them any more.

Once every old job is sent, the old pipeline's `parts` (in `timeline.sqlite`) are read by nothing and can go. The
library's old tables went after the cutover.

## Import

Only a backup is read back (Restore, below). The checker only reads its input. It fails closed on a manifest it does
not understand (wrong `format`, or any `version` but 1), on a missing file, on a size or SHA-256 mismatch, and on a
path that leaves the folder. Files not in the manifest are reported and ignored.

## Restore

Restore takes a backup and **never touches the live library**. It restores into a new folder,
`Application Support/lifelog-restores/backup-<first 16 hex of the manifest's SHA-256>`, laid out like the live
one. Merging into the live stores was rejected: raw receipts gate ACK, which is destructive, and owner data would
need conflict rules; a fresh folder cannot hurt anything.

1. Plan the backup as above (version, every hash, paths). Only listed files under `stores/` are copied, into a
   hidden staging folder.
2. Open the staged stores as the app would. Newer schemas fail closed. Every raw page is read and checked against
   its receipt's SHA-256; every cached conversation and sidecar decodes.
3. Only then rename the staging folder into place, so a restore folder exists only when complete.

A replay of the same backup finds its folder and writes nothing. The input is only read. Unsupported items
(conversation folders in a backup, unlisted files) are reported.

### Using a restored library

The owner chooses it in Backup & restore, after a confirmation that says what happens. Choosing queues, in the
restored source store, a rebuild of every playback file whose sidecar came back without its audio (the worker
rebuilds a sidecar without audio instead of skipping it; files evicted to save space wait until they are played), and schedules the switch. At the next launch, before
any store opens:

1. The live folder `lifelog` moves aside to `lifelog-previous-<unix time>`. It is never deleted.
2. The restored folder moves into its place.

If a step fails, the live folder is put back and the owner reads why in Backup & restore. The schedule is
consumed either way, so a failing switch does not retry at every launch.

## Old app

The old app's recordings were imported once, before the rebuild: each became a conversation marked `imported` with
its audio in `library/imported/<id>.m4a`, kept in backups. The cutover sent them as conversations of source
`import:<old id>`, and the old pipeline sent their jobs' audio to the server's audio store; the import itself is gone.
After a backup round, once per build (owner's approval, 19 Dec 2026), the phone asks
`GET /imported-recordings/{oldId}/audio` what the server holds of each recording: its jobs whose stored audio still
hashes to theirs. A file and its rows go only when, for every row naming it, those jobs' stretches cover every run,
each gap at most one 20 ms frame (`dropImportedAudioTheServerHolds`); the rest stay, and a build without an answer
asks again next launch. The server's copy is speech-quality Opus, lowered by tiering. The event
`importedAudio.cleanup` counts `deleted`, `notHeld` and `unanswered`. Once a release reports none left, the cleanup,
the route and the table go.

## Versioning

A new field that old readers can ignore keeps v1. Anything else is v2, and v1 readers refuse it.
