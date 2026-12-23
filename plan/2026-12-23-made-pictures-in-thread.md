# A picture an agent makes shows in the Life thread [DRAFTING]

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

## Milestones

- [ ] Plan cleared · P01
- [ ] Server, tool and block · P02
- [ ] Phone photo · P03
- [ ] Reviewed and landed · P04
- [ ] Seen live · P05
