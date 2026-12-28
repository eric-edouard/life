---
title: "Connection to the pendant"
description: "How the iPhone finds the pendant, connects again without a tap, and repairs a connection that stopped working."
---

How the iPhone finds the pendant, connects again without a tap, and repairs a connection that stopped working.

The owner wears a pendant and carries an iPhone. The pendant records by itself. The iPhone must collect the sound whenever both are near each other, all day, with the app closed on the screen.

Three problems shape the design. iOS suspends an app that is not on the screen, so Life leaves the waiting to iOS. A Bluetooth connection can look fine while nothing arrives, so Life measures silence. Copying ends with an erase on the pendant, so Life must be sure which pendant it is and which recording a page number means.

The recording does not depend on the connection. A lost connection normally delays the sound and does not lose it. The exceptions are a full pendant memory, and Omi firmware 3.0.21 to 3.0.23, which erases sound as soon as Bluetooth delivers it.

This page describes the iPhone app with a Limitless Pendant or an Omi. The Android app has its own connection code, supports only the Omi and has no live sound.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Apendant-link).

## Steps

1. **First search** (Phone): Searches for a pendant only when the owner asks, for at most 30 seconds. With several nearby, the owner picks one.

   Starting the app never starts a search. Otherwise a new installation could take a pendant that another app is using.

   After the first pendant answers, the iPhone listens for another 1.5 seconds. If it heard only one, it connects. If it heard several, it shows them with the strongest signal first and connects to none until the owner chooses.

   The reason is the erase at the end of a copy: connecting to a neighbour's Omi would copy that person's sound and then delete it there.

2. **Open connection request** (Phone): Gives iOS one request for the known pendant, without a time limit. iOS connects when the pendant is near again.

   The app remembers the pendant's Bluetooth id. For a known pendant it never searches. It leaves a connection request with iOS, and this request does not expire.

   The app does not need to run meanwhile. iOS keeps the request, starts the app in the background when the pendant returns, and hands back the connection. For this, the app creates its Bluetooth part at the very beginning of every start.

   After each unexpected loss of the connection, the same request is made again at once.

3. **First answer** (Phone): A Limitless Pendant must answer within 4 seconds. An Omi must first give a firmware version that Life supports.

   Before an Omi has given its firmware version, Life sends it no copy command and does not set its clock. Versions before 3.0.20 do not know the commands Life uses. An older version, or none within 10 seconds, ends the connection.

   After that check, an Omi gets 10 seconds for its first answer, because version 3.0.21 can need 5 seconds to open its storage. A Limitless Pendant has no version check.

   Each accepted connection gets a number. Work that began on an earlier connection sees that its number is old and cannot confirm an erase on the new one.

4. **Clock and page series** (Phone): Sets the pendant's clock and finds out whether its page numbers continue or have started again.

   Sound is stored in numbered pages. After its memory is cleared, a pendant can use the same numbers for new sound. An old “page 12 is stored” must then never allow the new page 12 to be erased.

   Life therefore keeps a separate series of numbers for each life of the memory. A new series starts when the serial number, a reset mark or the Omi's storage id changes. It also starts when an Omi's numbers fall below those already stored, or when a known number returns with another recording time.

   The clock is set on each connection and before each copy. Without it, a pendant that was reset may not record again.

5. **Copy of missed pages** (Phone): Copies what the pendant recorded during the absence, oldest first, and allows the erase only for stored pages.

   The pendant says which pages it holds, and the iPhone asks for them. It confirms about every 25 pages, and only an unbroken run. If a page is missing, confirmation stops before it.

   If 64 pages wait to be written, the iPhone pauses the copy, and continues when 16 are left. A download without a new page for 5 seconds counts as ended.

   While the app is open it also checks every 5 minutes, in case a signal from the pendant was missed. See [Transcription](transcription.md).

6. **New pages as they come** (Phone): Keeps the connection open after the copy, so new sound arrives while the pendant records.

   A Limitless Pendant sends each finished page by itself, about every 1.5 seconds while it stores sound. Each message also wakes the app, so no timer is needed in the background.

   An Omi has two modes, chosen by what its firmware offers. Newer firmware goes on writing to its own memory, and the live sound is only a fast extra copy. Firmware 3.0.20 to 3.0.22 does not promise this, so the iPhone stores the live sound itself before anything else uses it.

   If live sound fails on an Omi, the iPhone ends the connection. Older firmware records to its own memory only when no phone is connected. Life then connects again for later copies. See [Hey Life](hey-life.md).

7. **Out of reach** (Pendant): The pendant goes on recording into its own memory while the iPhone is away, off or without Bluetooth.

   Nothing has to be decided when the connection breaks. The pages stay on the pendant, and the iPhone already has a new open request with iOS.

   Pages that had arrived but were not yet written are still stored. They are not confirmed on the broken connection, so the pendant normally sends them again and Life recognises them.

   The limit is the pendant's memory. By default, Life warns when less than 10% is free. When it is full, a Limitless Pendant stops recording.

8. **One notice per problem** (You): Tells the owner after 10 minutes without the pendant, or a day without contact. Short losses stay quiet.

   The app may be suspended when a deadline passes. So Life gives iOS the notification in advance and withdraws it when the pendant returns in time. After a longer absence, a second notice says that it is back and how much is still to copy. If the pendant was paused, the 10-minute notice is not sent.

   Each problem is notified once. It is cleared only by proof that this problem is over, never because nothing is known. After a restart of the app, Life still knows what it has already said.

   Battery and memory warnings need 10 percentage points of recovery before they can come again. The battery warning is set to 20% by default.

## Other paths

- **No answer** (Phone): Ends a connection that brings no answer, and does not try again by itself. Another phone may hold the pendant.

   A pendant that is paired with another phone can accept the connection and then ignore every command. Life cannot see the reason. It only sees silence, so it says that the pendant did not answer in time.

   Life then stays away, so that two phones do not compete for one pendant. It connects again when the owner taps Try again, when Bluetooth is turned off and on, or when the app starts anew.

   The warning about a day without contact is cancelled in this state.

- **Omi firmware update** (Phone): Installs Omi firmware 3.0.26 from the app when the owner starts it. Nothing is downloaded for it.

   The app offers it to an Omi CV 1 on versions 3.0.6 to 3.0.19 and 3.0.22 to 3.0.25. It needs a battery reading of at least 30% from the last 10 minutes, or a charger. The new firmware overwrites the old one, so there is no way back. After an update from 3.0.19 or older, sound still on the Omi can no longer be read.

   Versions 3.0.20 and 3.0.21 are never updated. Some of these devices have a start program that erases the new firmware instead of installing it, and the phone cannot tell which ones.

   Life ends its own connection during the upload. It calls the update installed only after it has read the new version on a fresh connection. The upload may take 5 minutes, and the restart 3.

- **Page that cannot be used** (Phone): Keeps the original bytes of an unreadable page on the iPhone, so that one bad page does not stop the others.

   If the pendant itself reports a page as damaged, Life records a gap. If a page arrives but Life cannot read it, its bytes stay on the iPhone and copying goes on.

   A page can come twice with different content. The first copy stays in use, and the second is kept as evidence. If the first copy turns out to be damaged on the iPhone, confirmation stops there until a matching copy arrives.

   Only encrypted sound is shown to the owner. Another app has turned on encryption on the pendant, and a restart of the pendant ends it for new recordings.

- **Pause, silence or failure** (Phone): Decides what “not recording” means: the owner's pause, a quiet room, or a stop that nobody asked for.

   A Limitless Pendant reports “not recording” in two cases: when it is paused, and each time its sound detector hears nothing. This report alone therefore never counts as a pause.

   Life looks for a second sign: a request from the app, a long press on the button, or the mode written in the newest pages. Without one, it stays with “recording” or says that it does not know. A stop without such a cause raises an alert.

   A pause requested in the app counts only when the pendant reports it. After 10 seconds without that report, the request is shown as failed. An Omi gives no report about a pause, and the app cannot pause it.

- **Silent connection ended** (Phone): Ends a connection that looks open but has brought nothing for 6 minutes, and asks iOS for a new one.

   A connected Limitless Pendant says something at least about every 2 minutes, even when paused. Six minutes of silence therefore mean that the connection no longer works. On an Omi, live sound counts as a sign of life only while no question to its storage is unanswered.

   Ending the connection also releases a command that was still waiting for an answer. The new connection starts again at the oldest page that is not confirmed.

   This check exists because of a real case: the connection stayed open for 10 hours while the app handled nothing.

- **Deliberate crash** (Phone): If the recording code stands still for 2 minutes of running time, the app crashes itself so that iOS starts it again.

   The check for silence is part of the same code, so it can freeze too. This happened: the pendant sent sound for 3 hours, iOS kept waking the app, and nothing in it ran.

   The recording code therefore leaves a time mark every 30 seconds. A separate, very simple timer reads it every 15 seconds. Four missed marks end the app. Time in which iOS had suspended the app does not count, so a quiet iPhone in a pocket does not trigger it.

   iOS starts an app again after such a crash and returns its Bluetooth connection. Pages that were not stored are not confirmed, so the pendant still has them. The exception is Omi firmware 3.0.21 to 3.0.23. The crash report shows the developer where the code stood still.

Privacy and security: [Set up a pendant](../../voice-and-recordings/set-up-a-pendant.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
