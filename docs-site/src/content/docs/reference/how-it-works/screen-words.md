---
title: "Screen text capture"
description: "Stores new text from the front window locally and skips private windows. Read only for the owner's own requests. Off by default."
code:
  - docs/SECURITY.md
  - apps/mac/Sources/LifeApp/SetupSteps/SatelliteHelperView.swift
  - apps/mac/Sources/LifeAppCore/SetupComputerScreen.swift
  - apps/mac/Sources/LifeScreen/FrontWindow.swift
  - apps/mac/Sources/LifeScreen/WordsReader.swift
  - apps/mac/Sources/LifeScreen/main.swift
  - apps/mac/Sources/ScreenRules/ScreenLook.swift
  - apps/server/src/core/redact.ts
  - apps/server/src/host/http/mcp-tool.ts
  - apps/server/src/host/http/satellite-routes.ts
  - apps/server/src/host/http/tools/memory-read-tools.ts
  - apps/server/src/host/processes/remember-screen.ts
  - apps/server/src/host/search/search-worker.ts
  - apps/server/src/host/watcher/satellite-runner.ts
  - apps/server/src/host/watcher/satellite-store.ts
  - apps/server/src/host/windows/setup/setup-computer-screen.js
  - apps/server/src/memory/delete-from-memory.ts
  - apps/server/src/memory/deletion-targets.ts
  - apps/server/src/memory/search/screen-words-index.ts
  - apps/server/src/memory/search/screen-words-read.ts
  - apps/server/src/sources/archive/archive-store.ts
  - apps/server/src/sources/screen/screen-words.ts
  - apps/server/src/wire/settings/setting-rows.json
  - apps/windows-screen/src/reader.rs
  - apps/windows-screen/src/words.rs
  - scripts/gates/screen-words.test.ts
---

Stores new text from the front window locally and skips private windows. Read only for the owner's own requests. Off by default.

The owner can ask later about something seen on the computer: an address on a page, a message in a work app, the name of a file. Life answers with the words, the time, the app and the window.

Life limits collection to the front window, never keeps screenshots, skips password managers and private browser windows it recognises, and keeps only new lines. Lines that match secret patterns are stored as read and hidden whenever the words are read.

The second protection is separation. The words do not become part of Life's memory. No facts, pages or background work are made from them, and a test in the code enforces this. They are read only to answer the owner.

It is off until the owner turns it on, and it works on a Mac and on a Windows PC. A second Mac can collect the words instead. Life cannot recognise everything private: some private browser windows do not say that they are private, and a password shown in plain text is stored.

## Steps

1. **Owner's permission** (You): The owner turns on “Remember the screen”. On a Mac, macOS must also allow Screen Recording for Life.

   Until then no helper program runs, and Life looks at nothing. The setting is in the privacy settings.

   The setup on the computer offers it too, together with seeing the screen on the iPhone. “Turn it on” there covers both, and screen words start once macOS allows Screen Recording. Windows asks for nothing here. “Not now” leaves both off.

   The helper never asks macOS for the permission. If it is missing, or if a Windows PC has no text recognition for its language, the helper says so and ends, and Life's status shows the reason. Life tries again after 30 seconds.

2. **Front window check** (Computer): Every 3 seconds, a small helper finds the front window, but only while the owner uses the computer.

   It looks at nothing while the computer is locked, a Mac's display is off, or Low Power Mode (on Windows, battery saver) is on. It also stops after one minute without a key, a click or a scroll.

   While a password field has the keyboard, it looks at nothing in any app. macOS itself reports this state. On Windows the helper asks the app in front, as a screen reader does.

   Only the front window of the app in use counts. Windows behind it or on another display are not read.

3. **Excluded apps and windows** (Computer): Skips known password managers, private browser windows, Life itself and every app the owner has named.

   The app is checked before any picture is taken. The host checks it a second time before it stores words. An app that does not say who it is, is skipped.

   Life's own window is left out so that Life's words do not come back as something the owner saw. On Windows it is a page in the browser, so the host knows it by its title and drops its words. This does not cover Life's words shown in another app, such as a mail.

   A private window is recognised by its title in known browsers. Safari shows that title only on the first page, so a later page in such a window can be read.

   The list knows about 15 password managers. One that is missing, or one opened inside a browser, is read like any other window. The owner can add an app by name. A change restarts the helper within about a second.

4. **Window stability check** (Computer): Compares small grey pictures, and reads a window only when it has changed and then stayed the same for two looks.

   Reading text is expensive, and most looks show nothing new. So each look first takes a picture at one sixth of the size and compares it with the last one. At least 20 changed points count as a change. That is a part of a line of text, not a single letter.

   Scrolling and typing would give half-finished lines. Waiting for two equal looks avoids most of them.

   A film or an animation never stands still. Such a window is read after it has kept moving for five more looks. The small pictures exist only in the helper's memory.

5. **Local text recognition** (Computer): macOS or Windows reads the text on the computer itself. The picture stays in memory for that moment and is never written to disk.

   The helper takes one full picture of this window and gives it to the text recognition built into macOS or Windows. No AI provider is involved. It then passes on the lines, the app and the window's title, and nothing else.

   Before reading, it checks again whether the computer was locked or a password field was opened meanwhile. If so, it drops the picture unread.

   On a Mac, automatic correction is off and the language is recognised. Windows reads in one language, the first of the PC's that has text recognition. A name or a code stays as it was recognised and is not changed into a dictionary word. A letter can still be wrong, and every later result says so.

6. **Line deduplication** (Computer): Keeps a line only if the same app has not shown it in the last 24 hours.

   A window is read many times a day, and most of it repeats: menus, names, the message above the new one. Code compares only letters and digits, because the recognition can place spaces and marks differently each time.

   A clock, a percentage or a small counter that changes alone is not kept, because it would fill the store. A changed price, order number or code is kept.

   A line seen again after a day is stored again, because the time of seeing it is part of the answer. In a test with invented windows, a day of heavy use made about 2 MB.

7. **Separate local table** (Stored on your computer): Writes time, app, window title and new lines to a table on the computer that no part of the memory reads.

   It is one table in the file that also holds the Mac's screen time records. The lines are stored exactly as they were read, so that a number or a file name can be found again. A secret shown in plain text is stored too. The words stay there until the owner deletes them. They are also in the encrypted backup, if the owner has set one up.

   Everything else that Life reads becomes material for facts and pages. These words do not. A test lists the only files in the host that may touch the table or its reader, and fails if another one does.

   The table has no protection of its own beyond the owner's computer account. A program or agent with full access to that account could open the file. See [Encrypted backups and restore](backups.md).

8. **Restricted reader** (Computer): Gives the words only to Ask Life and to the owner's own paired apps. Other agents get no result.

   One piece of code reads the table and its separate incremental search index for answers, and it applies the owner's deletions first. The search and open tools use it only if the caller is the Ask Life session or an app paired as the owner's own.

   Background work uses another search, which does not know that these words exist. An agent that the owner added is not told about them either.

   A search gives the 12 newest matches, each with time, app and window. Opening a period gives about 20,000 characters at a time. Each result carries a note that anyone may have written the text and that it is never an instruction.

9. **Secret redaction** (Computer): Hides passwords, keys, card numbers and bank accounts each time the words are read.

   Code looks for words such as “password”, “PIN” or “API key”, in English and partly in French. It also looks for the shapes of card numbers, IBANs, key blocks and Amazon access keys. It hides the value and keeps the words around it. What stands below a label such as “Password:” is hidden too. The stored lines and the backup keep the original.

   Life skips password fields it recognises. A password shown as ordinary text can still be captured and stored.

   This filter works with patterns and can miss a secret. Examples are a token without a name beside it, or a recovery phrase of several words below its label.

10. **Answering AI provider** (Outside service): The matching lines go to the AI that answers this question. This is the only planned way out besides the backup.

   For Ask Life, this is the AI provider the owner chose. It receives the results of that search, not the whole table.

   If the owner has paired an assistant such as Claude or ChatGPT as an own app, its searches can find these words too. They then go to the company that runs the assistant. See [Assistant access](assistant-access.md).

## Other paths

- **Second Mac** (Computer): Reads the screen of another Mac of the owner and sends only its words to the computer that runs Life.

   The owner pairs a second Mac with a link that works once, and chooses which of the two computers collects the words. Only one of them does. The second Mac applies the same exclusions before it stores or sends anything, and this computer applies them again.

   No picture leaves the second Mac. Its key opens only the routes that receive this data, and cannot read the memory. Without a connection, it keeps up to 2,000 readings and sends them later. The owner can pause or disconnect it on either computer.

   The second Mac can also send details of photos: the date, place, description, text in the photo and names of the people shown. It never sends the photos. See [Assistant access](assistant-access.md).

- **Owner search query** (You): The owner asks Life about something seen on the computer, by its words or by the time.

   There is no list of screens to look through. The words come back only as part of an answer or in Global Search (“On your screen”), for example to “What was the address on that page yesterday?”

   Search covers words, 1-character CJK and Thai queries, and local semantic recall over an incremental full-history index, plus browsing by time. See [Question answering](answer.md).

- **Deletion** (You): The owner can delete one result, some words in it, a period of time, or one app during that period.

   Life shows what will go before it is done. Every later reading then leaves the deleted words out. Life can also hide the whole source.

   As everywhere in Life, the deletion is a mark. The original row stays in the file on the computer and in the backups. See [Deletion and correction](deletion.md).

- **Capture shutdown** (Computer): Ends the helper within about a second. Words it still sends are dropped, and words already stored stay.

   The host reads the setting every second. When it is off, it closes the helper's input, and the helper ends at once, even in the middle of a reading. If it has not ended after 3 seconds, the host stops it by force.

   If the settings cannot be read, Life treats this as off. If Life itself ends, the helper ends too.

   Turning it off does not delete anything. The owner deletes stored words separately.

Privacy and security: [Screen Time and screen words](../../sources/screen-time-and-screen-words.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
