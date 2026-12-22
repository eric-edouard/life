# Files of any size, with real progress [DRAFT]

Created: 2026-12-22
Branch: ios/any-size-files (on ios/life-in-share-sheet, #4626)

Goal (the owner, 22 Dec 2026): "As long as we have nice progress bars for all of these things then it's not a problem.
People own their own machine. We shouldn't have no say about deterministic arbitrary values." He attaches or shares a
file of any size and any number of them, sees how far each upload is, and the only refusals are real ones.

## Now

- 25 MB is an agent's choice (#2305), checked four times: `AskAttachment.largest`, `SharedInbox.largest`, the 413 words
  in `MCPClient`, `MAX_ASK_FILE_BYTES`. Ten items: `AskAttachment.most`, `SharedInbox.most`, `MAX_ASK_FILES`, `MAX_FILES`.
- Behind them, Bun refuses any request body over 128 MB by default, and no listener of the public port sets it.
- The phone holds each file whole in memory (`Data`), then again as the kept copy; the Mac reads the body whole
  (`arrayBuffer`). An upload has 60 s, whatever its size. The tile shows a spinner, no progress.
- Already right: the Mac link pipes a body stream 64 KB at a time (`MacLinkExchange.pipe`); the Mac keeps bytes by
  sha256, written as a part and renamed; the agent gets a path, never the bytes.

## Shape

1. **Mac.** `POST /files` streams the body to its `.part` while hashing it, then renames it. No cap of its own. It
   refuses an empty body, a body shorter than its `Content-Length`, and a full disk (`ENOSPC`: 507, "The Mac's disk is
   full"). Any failure or a phone that goes away removes the part. The public and web listeners raise Bun's body cap;
   every other route keeps its 256 KiB `bodyLimit`, and a test sends each kind of route a larger body. Only his own
   app's token reaches the route, checked before a byte is read, as now.
2. **Phone.** An attachment holds a file on disk, not `Data`: a picked photo's JPEG, or a copy of the file (a clone on
   the same volume, so free). The upload sends that file as a stream. Once sent, the same file moves to where the
   thread keeps its copy, or is deleted for a chat. Removing a tile cancels its upload and deletes its file; what an
   app killed midway left is deleted at the next launch.
3. **Progress.** `MacLinkExchange.pipe` reports bytes written; the tile draws them as a ring in the spinner's place,
   with the share as its accessibility value. Written means handed to the link, which holds at most its flow window.
4. **Time.** No total limit. An upload fails only when no byte moved for 60 s.
5. **Leaving Life.** iOS stops the link soon after he leaves. The upload asks for iOS's short background time, and one
   cut by leaving starts again by itself when he is back, from the beginning. `shortcut:` resuming from the last byte
   comes if real use shows large files being cut.
6. **Count.** The ten-item limits go, on the phone, in the ask and in a draft. At most three uploads run at once: one
   link, so more would only slow each. The share sheet keeps handing over one file at a time.
7. **Kept: limits that are not Life's.** Gmail's own message limit, and each chat network's, with their own words at the
   send. Reading a file back on the phone goes to disk rather than memory.

## Checks

- Mac tests: 200 MB (over Bun's default) stored whole with the right hash while the process grows by less than 50 MB;
  short, empty, cut and disk-full bodies leave no part; every other route still refuses over 256 KiB.
- Kit tests: progress rises to the whole, a stalled stream fails at 60 s and a slow one does not, cancel stops reading.
- Simulator: a 500 MB file from Files and from the share sheet, its ring moving; twelve photos; remove midway; leave
  and come back midway. Memory of the app and the share extension read during the first.
- `SECURITY.md` and `acts-and-sends.md` where they name the cap.

## Not in it

Compressing movies, resuming from the last byte, uploading with Life closed.
