# Files of any size, with real progress [AGREED]

Created: 2026-12-22
Branch: ios/any-size-files

Goal (the owner, 22 Dec 2026): "As long as we have nice progress bars for all of these things then it's not a problem.
People own their own machine. We shouldn't have no say about deterministic arbitrary values." He attaches or shares a
file of any size and any number of them, sees how far each upload is, and the only refusals are real ones.

## Now

- 25 MB is an agent's choice (#2305), checked four times: `AskAttachment.largest`, `SharedInbox.largest`, the 413 words
  in `MCPClient`, `MAX_ASK_FILE_BYTES`. Ten items: `AskAttachment.most`, `SharedInbox.most`, `MAX_ASK_FILES`, `MAX_FILES`.
- Behind them, Bun refuses any request body over 128 MB by default, and no listener of the public port sets it.
- The phone holds each file whole in memory (`Data`), then again as the kept copy; the Mac reads the body whole
  (`arrayBuffer`). An upload has 60 s, whatever its size. The tile shows a spinner, no progress.
- Hidden time limits: Bun drops a connection idle for 60 s (`PUBLIC_IDLE_S`); `URLSession` ends an upload over the Mac
  link after its timeout even while bytes move, as it hears nothing until the answer; reading a file back has 10 s.
- A refusal sent before the body is whole (401, 507) reaches the phone as "connection lost": it reads no answer until
  every byte is written.
- A draft's files have a third cap, 100 MB in all (`FILE_MAX`, `draft-ask.ts`), and are read whole to stamp and to show.
- Already right: the Mac link pipes a body stream 64 KB at a time (`MacLinkExchange.pipe`); the Mac keeps bytes by
  sha256, written as a part and renamed; the agent gets a path, never the bytes.

## Shape

1. **Mac.** `POST /files` streams the body to its `.part` while hashing it, then renames it. No cap of its own. It
   refuses an empty body, a body shorter than its `Content-Length`, and a full disk (507, "The Mac's disk is full").
   Any failure or a phone that goes away removes the part. The route turns off Bun's idle limit for its request, as
   `voice-forward.ts` does, and gives up itself when no byte came for 60 s; reading a file back turns it off too. The
   public and web listeners raise Bun's body cap; every other route keeps its own `bodyLimit`. Only his own app's token
   reaches the route, checked before a byte is read, as now. The sweep skips a part that goes while it looks.
2. **The link.** When writing the body fails, `MacLinkExchange` reads the answer before calling the connection lost, so
   a 401 is renewed and a 507 is said in the Mac's words. On the Mac, `mac-link.ts` lets the answer drain when Bun stops
   taking the body, instead of destroying the socket and resetting the stream; only a lost phone destroys it. Each write and read fails when it moves nothing for 60 s and ends at once on
   cancel; the request's own timeout no longer counts for an upload
   over the link, and stays the idle limit without it. `pipe` reports bytes written; a pairing without the
   link reports `URLSession`'s own count.
3. **Phone.** An attachment holds a file on disk, not `Data`: a picked photo's JPEG, or a copy of the file (a clone on
   the same volume, so free). One small `Uploads`, owned by `LifeStore`, holds the queue (three at once), each task, its
   progress, iOS's short background time and the restart. The composer only shows it, so leaving a page stops nothing.
   Once sent, the file moves to where the thread keeps its copy, or is deleted for a chat. Removing a tile, emptying a
   composer or a new pairing cancels its uploads and deletes their files; what a killed app left goes at the next
   launch.
4. **Progress.** A ring in the spinner's place, its share as the accessibility value. Read by its tile alone, at most
   ten times a second, so the composer never moves with it.
5. **Leaving Life.** An upload cut by leaving starts again by itself when he is back, from the beginning. `shortcut:`
   resuming from the last byte comes if real use shows large files being cut.
   Reading a file back (`readFile`, `readCardFile`) goes to disk, with the same 60 s idle limit instead of 10 s.
6. **Drafts, a second PR.** `Outgoing`'s files carry `size`, which Gmail's and the networks' refusals read instead of
   `bytes.length`, so they still refuse when the card is asked. `FILE_MAX` goes from `draft-ask.ts`; a draft's files are stamped and checked by streaming their hash,
   served from disk, and copied without holding the server (a clone where the disk can).
   `shortcut:` the send itself still reads the file whole; the networks' own limits bound it.
7. **Count.** The ten-item limits go: phone, share sheet and ask, then the draft's with 6. The share's slots sort by number. A picture
   from Files gets its tile picture without being decoded whole.
8. **Kept: limits that are not Life's.** Gmail's own message limit, and each chat network's, with their own words at the
   send.

## Checks

- Mac tests: 200 MB (over Bun's default) stored whole with the right hash while the process grows by less than 50 MB;
  short, empty, cut, stalled and disk-full bodies leave no part; an upload slower than 60 s in all lands; every other
  route still refuses its limit, with a length and chunked.
- Kit tests: progress rises to the whole, a stalled stream fails at 60 s and a slow one does not, cancel stops at once; a 401 and a
  507 sent mid-body come back as themselves; leaving a page keeps its upload; removing deletes the file.
- Mac link test: a refusal sent mid-body reaches the phone's side whole. Draft tests: a file over Gmail's limit and one
  over a network's are refused when asked, without reading them.
- Simulator: a 500 MB file from Files and from the share sheet, its ring moving; twelve photos; remove midway; leave
  and come back midway. Memory of the app and the share extension read during the first.
- `SECURITY.md` and `acts-and-sends.md` where they name the cap.

## Not in it

Compressing movies, resuming from the last byte, uploading with Life closed.
