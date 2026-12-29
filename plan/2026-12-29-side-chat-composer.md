# The side chat uses Life's own composer and thread parts [DONE]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/side-chat-composer
Follows: `plan/2026-12-28-plugin-chat.md` (landed, #6388, #6407, #6412)

## Goal

The owner's words (29 Dec 2026): "The composer should retain most of the same behaviors", "dictation and then sending files", "is there a better name for that rather than the ID", "do we properly reuse the same thinking step", "one source of truth", and the composer should be "made up of composable components" so a version for this chat is easy to make.

Done when, on iPhone, the Mac app and Android:

- the side chat's composer is the shared one, with dictation, files, Send and Stop, and the hand-made one is deleted;
- a picture and a PDF reach the model and show in the transcript; Delete removes them too;
- the wait before an answer is the thread's own step line, with lookups named as in the Life chat;
- no raw model id shows anywhere, the placeholder included.

## Facts checked at the pinned T3 and Pi

- T3 already stores files for a chat: `attachments.createUploadUrl`, then a POST of the bytes, then `attachments` on `message.dispatch` or `launch`. The projection's messages carry `attachments`. Life sends `attachments: []` today.
- Pi's adapter sends image attachments to the model as images. Life must declare `input: ["text","image"]` for the model in Pi's `models.json`.
- For every attachment T3 also adds "[Attached … is saved at: <path>]" to the text the model gets. This chat has no file tool, so a non-image file is unreadable that way. The path names the computer's user folder. The host already receives the owner's name.
- T3 caps a message at 120,000 characters, a picture at 10 MB and other files at 50 MB.
- A send copies the upload into the thread. The original stays until T3's sweep, which runs only on a later upload, a day later. Thread deletion cleans the thread's copies in a separate effect (`attachment.cleanup`) from the purge Life checks. So Delete must handle and check both.
- The live model list has `input_modalities` and no names.
- iPhone and Mac: `AskField` is already shared by Life's field and every chat page through `ComposerOwner`. Android's `AskField` is wired to `app.thread`; `ChatComposer` is a second one.

## Approach

### Server

1. **Files go with the send, never before it.** `POST /plugin-chat/send` also takes a multipart body: the JSON it takes today, then the files. Nothing waits on the computer, so there is no upload route, no unsent file to sweep and no tray removal to report. The body is read whole and measured first: at most 10 files, 10 MB each and 40 MB together, within T3's own caps. `server.ts` and `agent-tool-port.ts` both cap a body at 256 KiB today: only this one route gets the larger cap, on both hops, and the route forwards the raw bytes with their content type. Every other route keeps 256 KiB.
2. **What is readable.** Pictures (jpeg, png, webp, gif, told by their bytes, never their name) on models that accept them. UTF-8 text and PDFs through the existing `readPdfText`. Each other class is refused with its own sentence and the draft and files stay in the composer: empty file, too big, too many, picture on a model that takes none, a kind this chat can't read (svg, heic, binary named .txt), a PDF with no text, a computer with no PDF reader (Windows without `pdftotext`).
3. **The message.** A file's text goes in the prefix `chatText` already separates from the owner's words, wrapped by `asDataOf`. The 120,000 limit is checked on the whole message (context, file text, words) before dispatch. Words may be empty when there is a file.
4. **T3 holds the files.** For each file: `attachments.createUploadUrl`, its id saved in `plugin-chat/uploads.json`, then the bytes, then `attachments` on `launch` or `message.dispatch`. Once the send is settled either way, and at the next start after a crash, the originals named there are deleted and the file goes. It is apart from `chat.json`, so a first message that never reached T3 leaves no chat behind.
5. **Reading back.** `messagesOf` adds `files` from T3's rows. `GET /plugin-chat/files/:id` serves bytes only for a file the current chat's messages hold.
6. **Try again** on a message with files sends `again: <message id>`: the server reuses that message's stored text and T3 attachments. No file leaves the phone twice.
7. **Delete.** After the existing purge check, Life deletes the originals in `uploads.json` and any file still named for this thread in T3's attachments folder, sidecars included (a crash in T3 between claim and commit leaves one no row names). The record goes only when none is left; a failure keeps the existing retry.
8. **Steps.** `runChatTurn` stops dropping `thinking`, `compacting` and `working` updates. `state` gains an optional `step: {verb, what}` made by `stepOf`, the main chat's own words, sent as the `{chat}` line installed apps already read. No new line kind: the installed iPhone and Mac apps stop on one. Nothing is stored.
9. **Names.** The display is built from the id each time by one pure function: `{id, name, detail, variant, takesPictures}`. The provider's name wins when it gives one. Otherwise: drop the maker before "/", split on "-", capitalise with a short table of well-known model families, move a build number and common build words (preview, instruct and the like) to a quiet detail, and take the part after ":" as the variant (usual router suffixes read Fastest and Cheapest, any other is capitalised). An id the rules can't split shows whole. Nothing stored changes, and the manifest doesn't either: changing it would need a new approval and end the open chat.

### iPhone and Mac

- `ComposerOwner.pluginChat(id)`: it can send and never continues into another owner. Its dictation is not kept on disk for recovery.
- `PluginChatPage` places `AskField` in its footer as `ChatComposer` does: files, `isWorking`, `stop`; no screen capture, live voice, sparkle or queue. The hand-made text field, Send, Stop and spinner go. Words and files stay in `PluginChatSession`, in memory and the page's temporary files.
- `AskAttachment` keeps one picker and tray. For this owner a picked file is ready at once instead of uploading.
- The wait is `StepsLine`. Sent files are `SentFiles`, given where their bytes come from, so the side chat's never enter the phone's kept copies; `FilePage` holds them in `PageTempFiles`.
- The pill draws name and quiet detail in the row view `MainSessionPill` uses, extracted once. The picker is the system menu: models by name with detail, then the variants that exist for the chosen model.
- The placeholder is "Message or hold to talk".

### Android

- Split today's `AskField` in two: `ComposerField` (words, tray, attach key, dictation, Send, Stop, status bars, passed values and callbacks) and `AskField`, which wires it to Life's thread. The side chat wires the same `ComposerField` to its own model. `ChatComposer` is left alone.
- `ComposerOwner.PluginChat`, with no dictation kept on disk. Its files live in memory or the cache until the send or the page closes, never in `files.waiting` or `files.sent`. The step line, the owner's bubble with files and the answer come from `TurnView.kt`'s parts; the side chat's copies go.

### Docs

`SECURITY.md` (what the plugin's host receives: pictures, text of files, and the saved path T3 adds; what Delete covers), `docs/product.md` and `docs/glossary.md` "Plugin chat", and the plugin pages in `docs-site`.

## Not built

Life's own files, screen capture, voice conversation, message queue, Reply, Word and Excel files, makers' logos.

## Checks that would expose a wrong result

- Real T3 (`plugin-chat.test.ts`, as in version 1): send a picture and a text file, see the image in the request a local fake host receives, delete, and find no file, row or session left. Repeat after a stop between upload and dispatch, with an unnamed file of this thread planted in T3's folder, and with a delete during a reply. A file of another thread stays.
- Each refused class above, and an allowed one beside it. A message just under and just over the limit, with context.
- Route: another agent, a Life connection and a file id from another thread are refused.
- The installed apps' decoders read a `{chat}` line with `step`, `files` and the new model fields.
- Names: made-up ids of each shape, one with no "/" and one with an unknown suffix.
- After a send and after Delete, neither phone holds the file or the dictation.
- Transcript: an attached file's text never shows as the owner's words, including when it contains the marker itself.
- iPhone, Mac and Android pictures of: empty, typing, dictating, a file waiting, a refused file, thinking, a lookup, an answer, failed, light and dark, large text.
- The Life chat's own composer tests pass unchanged on Android after the split.

## Contract

`GET /plugin-chat` and each `{chat}` line, additions only:

```
model, models[]: { id, name, detail?, variant?, family, takesPictures }
messages[].files?: [{ id, name, type, size }]
step?: { verb, what? }        // while a reply is under way and before its words; none reads as thinking
```

`family` is the id without its variant, so an app lists each family once and offers its variants apart.

- `POST /plugin-chat/send`, `application/json`: `{ id, text, model, switches, again? }`, or `multipart/form-data`: one part `message` with that JSON, then one part `files` per file, with its name and type. `text` may be empty with a file or `again`.
- `GET /plugin-chat/files/:id`: the bytes, as a download, else 404.
- A refusal is a 4xx whose text is the sentence to show, as today.

## Order

The contract above is fixed, so the three parts are built together. They land server, then iPhone and Mac, then Android, one PR each. Every server change is an added optional field or body kind, so the installed apps keep working between them. Open PRs #6490, #6491 and #6495 touch the same composer and thread files: builders rebase on them as they land.

## Review

Round 1 (29 Dec 2026): reshape. Taken: the new stream line, upload leaks, copies on the phones, the limit at send, the missing refused classes, and no manifest change. Uploading on pick was dropped for files that go with the send.

Round 2 (29 Dec 2026): reshape, everything else holds. Taken: the larger body cap on both hops for this route alone, and `uploads.json` apart from the chat record.

## Milestones

- [x] Independent plan review · C01
- [x] Server: files, steps, names, delete · C02
- [x] iPhone and Mac on the shared composer · C03
- [x] Android on the shared composer · C04
- [x] Independent review, screens checked, landed · C05

## Outcome

Landed 29 Dec 2026: server #6503, Android #6502, iPhone and Mac #6508. The top pill also shows what is left with the plugin's host, asked the same day: server #6526, Android #6538, iPhone and Mac #6549.

Not shown yet: the Mac window, a real file sent through a live side chat, a PDF on Windows, a live lookup and a live Delete. These are looked at on the owner's computer after the release.
