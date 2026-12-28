---
title: "Updates without losing data"
description: "Installs a new version, copies each store before converting it, and never puts an old app back on converted data."
---

Installs a new version, copies each store before converting it, and never puts an old app back on converted data.

A new version can store data in a new form. The risk is not the download but the moment of conversion: an old app cannot read converted data. Life therefore records an exact boundary. Before it, the previous version can come back. After it, only the new version or a newer one may continue.

The computer keeps a small gateway open during the start, so the paired phone can show progress or a problem. Every conversion begins with a copy of the store it changes.

The owner can accept an update on the phone or at the computer. On Windows, an update accepted in either place can return to the previous version. On a Mac, only one accepted on the phone can: an update accepted at the Mac is installed by Sparkle without automatic return.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Aupdates).

## Steps

1. **New version found** (Computer): Reads the public list of releases: every 6 hours on Windows, every hour on the Mac.

   Windows also reads the list when Life starts. The Mac uses Sparkle, a common update program for Mac apps. Neither one downloads an update by itself.

   The checks are on by default and can be turned off. When they are off, the phone gets no offers either. See [Signed, verifiable releases](releases.md).

2. **Offer on computer and phone** (Phone): Shows the new version on the computer and in the phone app, with one notification per version.

   The computer reports the version to the paired phone with an offer identifier that can be used once. The conversation with Life shows it with an Update button, and Settings has one page for it with the release notes.

   The phone can accept the offer for a Mac and for a Windows PC. If the computer has too little free space, or the release does not say how it stores data, the phone asks the owner to continue at the computer.

3. **Owner's choice** (You): Chooses Update, Later or Skip. Nothing is downloaded before Update.

   The phone sends only the choice and the offer identifier, never a version or a web address. The computer decides what the offer means. The choice is valid for 60 seconds, and only a paired phone may make it.

   If the connection drops after the choice, the phone waits and reads the state again. It does not send the choice twice.

4. **Download check** (Computer): Checks the downloaded file, then waits for a moment when nothing important is running.

   Windows compares the size and the SHA-256 digest with the list of releases. On the Mac, Sparkle checks the download before it installs it. A file that does not match is not installed.

   The installation waits while a nightly run or an import is active, and no new nightly run starts meanwhile. The phone shows what the update waits for, and the owner can cancel until the installation starts. On a Mac, an update from the phone that has waited almost an hour ends with a message, and the owner can try again. See [Signed, verifiable releases](releases.md).

5. **Copy of the old version** (Stored on your computer): Keeps a complete, checked copy of the installed app and a record of the update.

   A separate recovery program copies the app and compares a fingerprint of all its files. It needs free space for several times the size of the update. It runs outside the app folder, so replacing the app does not stop it.

   Each phase is written to a record on disk. The program also starts at login, so a power cut in the middle does not leave the update forgotten.

   If the conditions are not met, for example too little free space, the phone cannot start the update. It can still be installed at the computer, but without automatic return. An update accepted at a Mac makes no such copy.

6. **Small gateway during the start** (Computer): Opens first, and gives the paired phone only the update status and sign-in renewal.

   The gateway is the part of Life that the phone and connected apps reach. The small version cannot read the memory or change anything in it, because the stores may not be converted yet.

   After the startup check, the complete gateway takes its place without closing the connection port. If the check fails, the small gateway stays open and shows the problem. See [Private connection](private-connection.md).

7. **Startup check of the stores** (Computer): Finds which stores still have an old form. No other helper starts before this ends.

   The check runs at each start, not only after an update. A computer that skipped several versions gets the same treatment. A lock prevents two starts from converting at the same time.

   It looks at the settings, the standing instructions, the chat marks and the agent service's database. If nothing needs a change, the start continues. A development copy of the code is refused access to the installed app's data.

8. **Recorded write boundary** (Stored on your computer): Records on disk that converted data may now exist. The old app must not return after this point.

   Before its first change, the new version asks the recovery program for permission. The program first writes the new phase to its record, then confirms. The new version waits up to 90 seconds, and changes nothing without the confirmation.

   The boundary is also crossed if the release changes a store that is converted later, such as the voice server's database. A sign of activity is written every 15 seconds. After 120 seconds without one, the update is marked as needing repair.

   This exchange is used only when the recovery program follows the update. In other cases, such as an update accepted at a Mac, the conversion starts directly after the copies.

9. **Copy of each store** (Stored on your computer): Copies each store just before its own conversion, on the same computer.

   The settings and the chat marks are copied beside the original, the standing instructions to their own folder. The agent service's database is copied as one consistent file.

   These copies contain only the store being converted. They do not replace the daily backup, and the backup leaves them out. See [Encrypted backups and restore](backups.md).

10. **Stores converted in order** (Computer): Converts settings, standing instructions, chat marks, then the agent service's database.

   Each store is converted by the part of Life that owns it, under that store's lock. An old daily to-do limit is first saved as a standing instruction, because the new settings no longer contain it.

   The agent service's database is checked for damage after the conversion. If one conversion fails, the next ones do not start. At the next start, the finished ones are recognized and only the rest is done.

   The voice server converts its own database when it starts afterwards. Search indexes are not converted: they are built again from the original data.

11. **Check after the start** (Computer): Requires Life's helper programs to work for 90 seconds in a row, within 10 minutes.

   The recovery program watches the new version after its start. The gateway and the other helpers must stay healthy without a break for 90 seconds. Only then is the update recorded as finished.

   A new version that opens and then crashes therefore does not count as a success.

12. **Message about the update** (Computer): Writes one message in the conversation about what is new, with one notification.

   An AI model on the owner's account reads the complete release notes, which are included in the app. This turn can only read: it cannot send, change files or run commands. It follows the owner's standing instructions, and writes nothing if one of them says not to report updates.

   If no AI account can answer, Life writes a plain message instead. If the agents are turned off, there is no message. Each update is reported once. See [From a question to an answer](answer.md).

## Other paths

- **Previous version restored** (Computer): Puts the old app back if the new one fails before any data could have changed.

   The recovery program checks the saved copy again, replaces the failed app and starts the old one. The old version must also pass the health check. The data was not converted, so nothing needs to be restored there.

   The app reports that the previous version is back. The failed version is not offered again as new.

   This needs the saved copy, so it does not cover an update accepted at a Mac.

- **Repair with the new version** (Computer): Keeps the new version if it fails after the boundary, and tries the conversion again at the next start.

   The old app is not put back, because it could misread or damage converted data. The same rule applies when the new release stores data in another form and fails its health check.

   The small gateway stays available and the phone shows that a repair is needed. A newer release can solve the problem and is accepted at the computer. The copies made before the conversion remain on disk.

- **Phone app update** (Phone): Compares the phone and computer versions, and says which one to update first. TestFlight installs the app.

   Each side tells the other which versions of their connection it supports. If they do not overlap, the app says to update the computer or this iPhone, and shows “Step 1 of 2” when both need it.

   The iPhone app cannot install itself. The button opens TestFlight, Apple's app for test versions. With automatic updates turned on there, no action is needed. See [Signed, verifiable releases](releases.md).

Privacy and security: [Updates](../../maintenance/updates.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
