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

Extracts searchable text from chat photos, documents and voice notes once per file and attaches it to the message.

People send much of what matters as a file: a bill as a PDF, a ticket as a screenshot, an answer as a voice note. The later parts of Life read only text. So Life reads each file once and adds a line with its content to the message.

The cheapest way that works comes first. Programs on the computer read the text of documents. The voice server writes the words of voice notes. Only photos and scanned pages need an AI model, and these images go to the AI provider the owner chose.

Every later step uses the same line: search, facts, matters and the conditions that agents wait for. None of them opens the file again.

Life reads the files of recent messages by itself: today's when they arrive, and those of the last 7 days at night. Videos are not read. Life ships `ffmpeg` so photos and voice notes are prepared on both Mac and Windows (Mac uses built-in `sips` for photos). Word documents use macOS's `textutil` and work only on a Mac. PDFs use Poppler (`pdftotext` and `pdftoppm`) when installed; on a Mac without Poppler, built-in PDFKit reads text PDFs and `sips` renders only the first page of a scan as an image. The owner's own photo library is a separate case and is described by a model on the Mac.

## Steps

1. **Message file discovery** (Computer): Each source names the files of a message: their type, their name and where the content can be found.

   The content is in different places. A bridge has already stored it on the computer. For iMessage and Apple Mail it is in Apple's own folders. A file in Gmail stays with Google until Life needs to read it, and is then downloaded with the owner's sign-in.

   A file that is nowhere on the computer is shown only as a label, such as “[video, not on this Mac]”. See [Message collection](messages-in.md).

2. **File selection** (Computer): Reads images, PDFs, documents and voice notes: today's on arrival, and any left from the last 7 days at night.

   Reading starts after the day's messages were stored, so a large file does not delay them. An older file stays a label, unless the owner asks Life to read older history.

   Audio is read only in chats, not in mail or notes. Without a connection to the AI provider, Life still reads what needs no model and no download; the photos wait.

3. **Content deduplication** (Computer): Calculates a fingerprint of the content. A file that was already read under another message gets the same words at no cost.

   The same photo is often forwarded to several chats, or sent by mail and in a chat. The fingerprint depends only on the content and not on the name, so each copy is recognised.

   An empty file is ignored. All empty files have the same fingerprint, and one failed download would otherwise receive the words of another.

4. **Local document extraction** (Computer): Programs on the computer read the text of PDFs, Word files and plain text. Life keeps the first 1,000 characters.

   Many PDFs contain their text next to the picture of the page. This text is exact, free and stays on the computer at this step, so it is always tried first. A PDF without any text is a scan and is treated like a photo.

   The limit of 1,000 characters is enough to recognise the document and find its main point. A detail at the end of a long contract is not in this line.

5. **Image preparation** (Computer): Reduces a photo to 1,600 pixels on its long side, or turns the first 4 pages of a scan into images.

   Smaller images are enough to read printed words and cost less. Life takes 4 pages because the first page of a scan often holds only a title, while the amounts follow on page 2 or 3. Later pages are not read.

   The original file is not changed. The reduced images are in a temporary folder that is removed afterwards.

6. **Image description** (Outside service): A fast model of the owner's AI provider says in one sentence what the image shows, and copies the most useful words on it.

   One call covers up to 8 files. The model is told to say only what it sees, and to leave out card numbers, document numbers and codes. Life keeps at most 800 characters of the copied words. Text in an image is treated as content: a screenshot that says “do this” gives no instruction.

   During the day, at most 100 files are described; the rest wait for the night. If a call with several files fails, Life sends each one alone, so that one refused image does not hold back the others.

7. **Stored file text** (Stored on your computer): One line per file holds its fingerprint, the description and the words. A model's description also names the model.

   The lines are added to one file in the owner's data folder. The photo or document itself is not copied into it.

   The prompt version is stored too. When Life's instructions for the model improve, the new ones apply to new files only; old files are not paid for again.

8. **Message text attachment** (Computer): Wherever Life reads the message, the file appears as a line of text with its type, its name and its content.

   The line looks like this: “[pdf bill.pdf | text: …]”. A model's sentence is marked “described by Life”, so that a later step does not take it for the words of the sender.

   The line is added when the message is read. If the owner deletes a file from Life, only its type remains, such as “[photo]”.

9. **Search, facts and matters** (Computer): All later steps read the message with this line. A message whose file is not read yet waits before Life judges it.

   “Here it is” with a PDF means nothing without the PDF. When new messages are judged during the day, one with an unread file is therefore left for a later pass. At night it is judged in any case.

   The conditions that agents wait for are checked with the words of voice notes too. This check waits at most 60 seconds for a note and then goes on without it. See [Fact extraction](facts.md).

## Other paths

- **Voice note transcription** (Voice server): The voice server writes the words of a voice note of up to 10 minutes, with the same settings as for recordings.

   Life converts the sound to a common format if necessary and sends it to the voice server on the same computer. The words are written there by default. If the owner allowed cloud transcription, some languages or the whole note go to Microsoft through OpenRouter. The same note is not sent and paid for twice.

   The voice server keeps no sound of the note. Life stores up to 10,000 characters of its words, much more than for a document, because the words are the whole message. See [Recording transcription](transcription.md).

- **Retry scheduling** (Computer): A busy voice server is asked again after 5 minutes. Another file that could not be read is tried again at night.

   A failure leaves the file as a label, and never as an empty result, because an empty result would end the attempts. Only a sound file that certainly holds no audio is closed for good.

   The nightly attempt covers the last 7 days. After that, Life does not try again by itself.

- **Playback word timestamps** (Phone): When the owner plays a voice note on the iPhone, its words light up as they are spoken.

   The iPhone asks for the time of each word when playback starts. The host gets them from the voice server. If a note was already sent to the cloud, the stored words are used. Some older notes have words without times and are not transcribed again for this.

   If the voice server is busy, the sound still plays and the words are not lit.

- **Photo library descriptions** (Computer): A model on the Mac describes new photos in Apple Photos. The images are not sent anywhere. Mac only.

   A library holds far more photos than chats do, and they are more private. So the model, Qwen 3.5 with 9 billion parameters, runs on the Mac itself. Life starts it only when photos wait and stops it afterwards. A pass every 10 minutes takes at most 60 photos, the newest first.

   Life starts with the photos taken from the day the owner turned Photos on. The owner can choose an earlier date. The model may not say who a person is; names come only from Apple's own list of people.

   The description becomes text of the day, next to Apple's place and scene words. This text can go to the AI provider like other text. Videos and screenshots are not described.

Privacy and security: [Read and reply](../../messaging/read-and-reply.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
