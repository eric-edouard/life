# The side chat uses Life's own composer and thread parts [REVIEWING]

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

1. **Upload.** `POST /plugin-chat/files` (the owner's paired apps only, like the other routes) streams the body to the agent service, which hands it to T3 and answers `{id, name, type, size}`. Life keeps no copy. Refused before the send, each in one sentence: over T3's size, a kind this chat can't read, a file with no text in it, too much text for one message.
2. **What is readable.** Pictures (jpeg, png, webp, gif) on models that accept them. Text files, and PDFs through the existing `readPdfText`. Nothing else in this version.
3. **Send** takes optional `files: [id]`, and words may be empty when there is a file. The file's text goes in the prefix `chatText` already separates from the owner's words, wrapped by `asDataOf`, so the transcript never shows it. The file itself is a T3 attachment, so T3 is the only list of what was sent. Changing to a model that can't take a waiting picture blocks that send with the reason.
4. **Reading back.** `messagesOf` adds `files` from T3's rows. `GET /plugin-chat/files/:id` serves bytes only for an attachment the current chat's messages hold.
5. **Delete.** Life records upload ids in the chat record, or in `plugin-chat/uploads.json` before a first message. After a send is accepted it removes the originals (`attachments.delete`). Delete removes waiting uploads, and is finished only when T3's purge is done and no file of the thread or of those ids is left on disk. A failure keeps the existing retry.
6. **Steps.** `runChatTurn` stops dropping `thinking`, `compacting` and `working` updates. The stream sends `{step: {verb, what}}` lines made by `stepOf`, the main chat's own words. Nothing is stored.
7. **Names.** `ChatModel` becomes `{id, name, detail, variant, takesPictures}`, made in one pure function. The provider's name wins when it gives one. Otherwise: drop the maker before "/", split on "-", capitalise, keep version numbers. A new optional `chat.words` in the plugin's manifest maps a word of an id to how it reads (`{"examplelm": "ExampleLM", "turbo": {"variant": "Fastest"}, "tuned": {"detail": "Tuned"}}`), because only the plugin knows its provider's vocabulary; no provider's words are in Life's code. A trailing build number is detail. The part after ":" is the variant. An id the rules can't split shows whole. Records kept from version 1 hold `{id, name}`: `state` always rebuilds the display from the id, so nothing stored needs converting.

### iPhone and Mac

- `ComposerOwner.pluginChat(id)`: it can send, never continues into another owner, and has its own dictation recovery key.
- `PluginChatPage` places `AskField` in its footer as `ChatComposer` does: `canAttach`, `isWorking`, `stop`, no live voice, sparkle or queue. The hand-made text field, Send, Stop and spinner go. Draft words stay in `PluginChatSession`.
- `AskField` gets one `upload` seam chosen by owner, not a second picker or tray. The side chat's uploads keep no copy on the phone.
- The wait is `StepsLine`. Sent files are `SentFiles`, opened through `FilePage` with a side-chat source that keeps its bytes only while the page is open.
- The pill draws name and quiet detail in the same row view `MainSessionPill` uses, extracted once. The picker is the system menu: models by name with detail, then the variants that exist for the chosen model.
- The placeholder is "Message or hold to talk".

### Android

- Split today's `AskField` in two: `ComposerField` (words, tray, attach key, dictation, Send, Stop, status bars, passed values and callbacks) and `AskField`, which wires it to Life's thread. The side chat wires the same `ComposerField` to its own model. `ChatComposer` is left alone.
- `ComposerOwner.PluginChat`. The step line, the owner's bubble with files and the answer come from `TurnView.kt`'s parts; the side chat's copies go.
- `FileTray` takes where a subject's files go up, so side-chat files never pass through `POST /files`.

### Docs

`SECURITY.md` (what the plugin's host receives: pictures, text of files, and the saved path T3 adds; what Delete covers), `docs/product.md` and `docs/glossary.md` "Plugin chat", and the plugin pages in `docs-site`.

## Not built

Life's own files, screen capture, voice conversation, message queue, Reply, Word and Excel files, makers' logos.

## Checks that would expose a wrong result

- Real T3 (`plugin-chat.test.ts`, as in version 1): send a picture and a text file, see the image in the request a local fake host receives, delete, and find no file, no row and no session left. Repeat with a waiting upload that was never sent, and with a delete during a reply.
- Route: another agent, a Life connection and a file id from another thread are refused.
- Names: made-up ids of each shape, with and without `chat.words`, plus an id with no "/" and one with an unknown suffix.
- Transcript: an attached file's text never shows as the owner's words, including when it contains the marker itself.
- iPhone, Mac and Android pictures of: empty, typing, dictating, a file waiting, a refused file, thinking, a lookup, an answer, failed, light and dark, large text.
- The Life chat's own composer tests pass unchanged on Android after the split.

## Order

Server first with its wire fixtures, then iPhone/Mac and Android together against them. Open PRs #6490, #6491 and #6495 touch the same composer and thread files: builders rebase on them as they land and take their version of a shared line.

One PR per part, landed in that order. Optional fields keep the installed apps working between them.

## Milestones

- [ ] Independent plan review · C01
- [ ] Server: files, steps, names, delete · C02
- [ ] iPhone and Mac on the shared composer · C03
- [ ] Android on the shared composer · C04
- [ ] Independent review, screens checked, landed · C05
