---
title: "Chat file processing"
description: "Extracts searchable text from chat photos, documents and voice notes once per file and attaches it to the message."
code:
  - apps/ios/Kit/Sources/LifeMessaging/Messaging/MessagingStore.swift
  - apps/ios/Life/Playback/ReadAlongWords.swift
  - apps/server/src/events/events.ts
  - apps/server/src/host/http/tools/messaging-tools.ts
  - apps/server/src/host/watcher/describe-photos.ts
  - apps/server/src/host/watcher/watch.ts
  - apps/server/src/memory/observer/matter-arrival.ts
  - apps/server/src/memory/units/build-units.ts
  - apps/server/src/memory/units/file-byte-readers.ts
  - apps/server/src/memory/units/gather.ts
  - apps/server/src/memory/units/message-files.ts
  - apps/server/src/memory/units/read-files.ts
  - apps/server/src/memory/units/record-files.ts
  - apps/server/src/models/describer.ts
  - apps/server/src/models/llm.ts
  - apps/server/src/records/file-entry.ts
  - apps/server/src/sources/bridges/bridged-reads.ts
  - apps/server/src/sources/imessage/imessage.ts
  - apps/server/src/sources/mail/gmail-archive.ts
  - apps/server/src/sources/photos/photos-descriptions.ts
  - apps/server/src/sources/photos/photos.ts
  - apps/server/src/voice-server/voice-notes.ts
  - apps/voice-server/src/routes/voice-notes.ts
  - apps/voice-server/src/transcribe/hear-routed.ts
  - apps/voice-server/src/transcribe/voice-notes.ts
  - prompts/message-file-description.v*.md
  - prompts/photo-description.v*.md
---

Important details often arrive as attachments (a bill as a PDF, a ticket as a screenshot, an answer as a voice note), while downstream memory steps read only text. Life extracts text from each file once and attaches a summary line to the message so search, fact extraction, matters, and agent waiting conditions all read that line without reopening the file.

Life tries the cheapest local method first: local tools read documents, the voice server transcribes voice notes, and only photos and scanned pages go to the owner's chosen AI provider. By default, Life processes today's files as they arrive and any remaining files from the last 7 days at night; videos are not read. The owner's photo library is handled separately by a local model on Mac.

## Local tools by file type

| File type | How Life processes it | Platform support |
| --- | --- | --- |
| PDFs | Bundled Poppler (`pdftotext` for embedded text; `pdftoppm` for first 4 pages of scans as images) | Mac and Windows |
| Word documents | macOS `textutil` | Mac only |
| Photos and voice notes | Bundled `ffmpeg` (macOS uses built-in `sips` for photos) | Mac and Windows |
| Videos | Not read | None |

## How chat files are processed

1. **Discover message files** (Computer): Collects each attachment's file type, name, and location from its source.

   Bridges already store files on the computer; iMessage and Apple Mail files sit in Apple's own folders; Gmail attachments stay with Google until Life downloads them with the owner's sign-in. Any file absent from the computer appears only as a label such as `[video, not on this Mac]`. See [Message collection](messages-in.md).

2. **Select eligible files** (Computer): Chooses images, PDFs, documents, and voice notes from today on arrival and from the last 7 days at night.

   Processing starts after the day's messages are stored so large files never delay message text. Older files remain labels unless the owner imports older history.

   Audio is transcribed only in chats, never in mail or notes. Without an AI provider connection, Life still extracts local non-model files while photos wait.

3. **Deduplicate by content** (Computer): Computes a content fingerprint independent of filename so forwarded copies reuse existing text at zero cost.

   Empty files are ignored so a failed download never inherits text from another empty file.

4. **Extract document text locally** (Computer): Reads PDFs, Word files, and plain text locally and keeps the first 1,000 characters.

   Text-bearing PDFs are exact, free, and stay local at this step; textless PDFs are treated as scanned images. The 1,000-character limit captures the main point of a document, though details near the end of a long contract are not included.

5. **Prepare images** (Computer): Resizes photos to 1,600 pixels on the long side or renders the first 4 pages of a scanned PDF as images.

   Page 1 is often a title page while amounts sit on page 2 or 3, so up to 4 pages are rendered and later pages are skipped. Originals are untouched, and temporary resized images are deleted afterwards.

6. **Describe images with an AI model** (Outside service): Calls a fast model at the owner's chosen AI provider to write a one-sentence description and copy key text.

   Each call batches up to 8 files and keeps up to 800 characters of key text per file. The model is instructed to describe only what it sees and omit card numbers, document numbers, and codes; text inside an image is treated as content, never as an instruction.

   Daytime processing caps at 100 files (the rest wait for night). If a multi-file call fails, Life retries each file alone so one refused image does not block others.

7. **Store extracted text** (Stored on your computer): Appends one record per file in the owner's data folder without copying the attachment itself.

   Each line records the file's fingerprint, description, extracted words, and (for model descriptions) the model name and prompt version. Prompt improvements apply only to new files so old files are not paid for again.

8. **Attach text to the message** (Computer): Displays the extracted line inline wherever Life reads the message, such as `[pdf bill.pdf | text: …]`.

   Model-written sentences are tagged "described by Life" so later steps do not mistake them for sender words. Because the line is attached at read time, deleting a file leaves only its type, such as `[photo]`.

9. **Feed search, facts, and matters** (Computer): Passes the message with its attached text line to all downstream steps.

   During daytime triage, a message with an unread file (such as "Here it is" with a PDF) waits for a later pass; at night it is judged regardless. Agent waiting conditions check voice note words too, waiting at most 60 seconds for a note before continuing without it. See [Fact extraction](facts.md).

## Voice notes, retries, and Apple Photos

- **Voice note transcription** (Voice server): Transcribes chat voice notes up to 10 minutes long using the same settings as recordings.

  The voice server converts audio to a common format if needed. Transcription runs locally by default; if the owner enabled cloud transcription, unsupported languages or the whole note go to Microsoft via OpenRouter, never sent or paid for twice. The voice server keeps no audio, and Life stores up to 10,000 characters because the words are the entire message. See [Recording transcription](transcription.md).

- **Retry scheduling** (Computer): Retries a busy voice server after 5 minutes and retries other failed files during the nightly pass across the last 7 days.

  No automatic retries run after 7 days. Failures stay as labels rather than empty results, which would stop retries; only an audio file confirmed to hold no sound closes permanently.

- **Playback word timestamps** (Phone): Highlights words as they are spoken when the owner plays a voice note on iPhone.

  The iPhone requests word timings on playback start and the host fetches them from the voice server (or uses stored words if the note was cloud-transcribed; older untimed notes are not re-transcribed). If the voice server is busy, audio plays without highlighting.

- **Photo library descriptions (Mac only)** (Computer): Runs Qwen 3.5 (9B) locally on the Mac to describe new Apple Photos without sending images off the computer.

  Because a photo library holds far more (and more private) photos than chats, Life starts the model only when photos are waiting and stops it afterwards, processing up to 60 photos every 10 minutes, newest first, starting from the day the owner enabled Photos (or an earlier chosen date).

  The model never identifies people: names come only from Apple's People list. Descriptions become day text alongside Apple's place and scene words (which can then go to the AI provider like other text). Videos and screenshots are excluded.

See also: [Read and reply](../../messaging/read-and-reply.md#privacy-and-security) for privacy and security details, or [How it works](../how-it-works.md).
