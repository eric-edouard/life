# A picture an agent makes shows in the Life thread [IMPLEMENTING]

Created: 2026-12-23
Updated: 2026-12-23
Branch: t3/pictures-in-thread
Issue: #5140

## Goal

The owner asks for a picture and sees it in the main thread, large, as part of Life's answer. His words of 23 Dec 2026:
"we would definitely want them to generate like an image and the image should be pushed to the main thread directly".
Seen live that day: the main session made the picture, found no way to show it and published it on a claude.ai page.

## What exists

- `ask-files.ts` keeps the owner's attached files by sha256 beside the agent service's store; `GET /files/<id>` serves one to
  his own app's token while a live thread entry holds it; `sweepAskFiles` removes the rest.
- The phone draws an attached photo and opens it full screen (`AskAttachment.swift`, `.ask(file)`).
- The `pictures` answer block takes `life:file:` refs on the server, but the phone's `PicturesBlock` draws faces of people
  by ref, so a photo there shows nothing. `thread_entry.refs` already keeps an answer's refs.

## Approach

1. **One agent tool, `keep_picture`** (`main` and `worker`, full turns; never `reader`): `path` of an image on this computer.
   Life reads the bytes, accepts only a real PNG, JPEG, WebP, HEIC or GIF by its content, stores them with
   `storeAskFile` and returns `life:file:file_<sha256>` with the words "put it in a `pictures` block". It publishes nothing.
2. **The `pictures` block accepts that ref** when its bytes are kept. Its guide says: photos Life holds or pictures just made.
3. **Serving and keeping:** `liveAskFileOf` and `sweepAskFiles` also count a live entry whose `refs` hold the picture. No new
   table or column. Deleting that answer removes the bytes as deleting an ask does.
4. **Phone:** `PicturesBlock` draws such a ref as a large photo, full width at its own aspect ratio, tap for the existing full-screen viewer;
   loading and "no longer here" states as attached photos have. People's refs keep drawing faces.
5. **A worker** puts the same block in its published result, through the same block check.
6. `SECURITY.md`, `docs/glossary.md`, `docs/SCHEMA.md` if it lists refs, and the `agent-service.md` rule: one line each.

Not here: denying provider-native publishing tools (the thread "Life always on context" owns it), Android's block (its
parity list gets a line), video, editing pictures.

## Decisions

- Reuse `pictures`, not a new block: its server contract already says photos. No compatibility path for older phones.
- The path may be any image the agent can read: a full turn already reads the disk, and the picture goes only to the owner's
  own phone. The tool refuses everything that is not an image, so it is no general file door.
- Tool texts stay within the main session's existing 8,770-character budget; the ceiling is not raised.

## Checks

- Tool: an image is kept and its ref opens; a text file named `.png`, a missing path, a folder and a `reader` turn are refused.
- Route: his app's token gets the bytes only while a live answer holds the ref; an agent's token never; gone after deletion and sweep.
- Block: a made picture's ref passes, an invented one is dropped, and a replay shows it again.
- Model case (live, made-up owner): "make a picture and show it here" ends with `keep_picture` and a `pictures` block, no outside page.
- Phone: a preview and one simulator picture, light and dark.
- Live: the same ask on the owner's Life shows the photo in his thread.

## Amended after the plan review (23 Dec 2026)

The review of 2378887056 blocked on 1 to 3; each fix below is the reviewer's own, so the PR review checks them.

1. **While the answer streams:** the picture's ref is written on the open entry just before its block is said, so `GET /files/<id>`
   serves it at once. Settling overwrites `refs`; a failed turn resets them. A route check fetches between block and settle.
2. **On the phone:** one helper gives an entry's files plus the `file_<sha256>` refs of its answer's `pictures` blocks, live parts
   included. `holdsFile` and `forgetDeleted` both use it: the picture loads while streaming and its cached copy goes on deletion.
3. **A worker's waiting result:** `sweepAskFiles` also holds ids named in `work:*` cursor values (a result waiting on a card or on
   the assignment it reports to). Checked with the clock two days ahead.
4. **Deletion:** `refs` are not blanked, `deleted_at` is set; the sweep computes `deletedAt` from deleted entries' refs too, so the
   bytes go at the next tick.
5. **Name and type** come from the same content sniffer when serving, with one fixed name on both sides.
6. **Block check:** `readBlockCheck` handles `file:file_<64 hex>` for `pictures` only; `memory/` never imports the ask-file store.
7. **The tool:** absolute path, regular file, checked before it is opened; `access: "write"`; only on the owner's own Life; its
   reply says to put the block in the final answer, after the last tool call.
8. **No prompt version bump:** the tool's text and the block's guide say when to use it. If the live case shows the main prompt's line
   on generated visuals winning, stop and ask the owner before a bump.
9. `SECURITY.md` says these bytes stay on this computer, go to the owner's own app, and are in the owner's own exports like attached files.

## Milestones

- [x] Plan reviewed, findings taken in · P01
- [x] Server, tool and block · P02
- [x] Phone photo · P03
- [ ] Reviewed and landed · P04
- [ ] Seen live · P05
