# Move Life

Picked baseline, 25 Dec 2026 (PR 1 cross-platform engine + CLI landed in #5767; PR 2 macOS + Windows UI in progress). All people, computers and data are made up.

`index.html` stands alone: 51 moments in 7 groups, dark and light. **Play the whole move** runs it from start to finish in about a minute. Switch either computer between Mac and Windows, and the backup between iCloud Drive, OneDrive, Google Drive and an external drive. Arrow keys go through the moments. Link to one with `index.html?theme=light&o=mac&n=win&s=onedrive&rest=B#r-list`.

## Owner picks (25 Dec 2026)

| Choice | Picked | Notes |
| --- | --- | --- |
| First page on a new computer (`fork`) | **B (only when a backup is found)** | New users with no backup on disk see the normal welcome with a quiet "I already have a Life" link; two equal cards show only when a real `Life backup/restic` folder is detected locally |
| While it works (`prog`) | **A + B combined** | Filling L + computers picture on top AND the ticking stage checklist underneath |
| What's left to connect (`rest`) | **B** | Reuse existing onboarding pages (one page each), skipping everything already restored from backup |
| Moving back (`back`) | **B** | Exact same flow in reverse (park on active computer, pick up on target computer); zero separate remote-park protocol in v1 |

**28 Dec 2026, replaces `rest` B:** after the move, one list ("Your Life is here", then what is left to reconnect, each line with its button or its tick, and "Finish later"), approved by the owner from a today and new drawing. A line opens its existing page and comes back.

## The idea

**One picture answers "where is my Life?"** Two computers, the backup between them, and one L. The L is solid where Life is, fills where it is arriving, and always travels left to right. It lets go of the old place only when the new copy is whole.

Life travels in its encrypted backup, so the two computers never have to be on together.

## Picks for the owner

| Choice | A (recommended) | B |
| --- | --- | --- |
| First page on a new computer (`fork`) | Your Life leads: "Move your Life here?", with "Start a new Life" quiet beside it | Two equal cards |
| While it works (`prog`) | The picture fills, with one line and one bar | A list of stages that tick |
| What's left to connect (`rest`) | One list, one row open at a time, the end in sight | One page each, like first setup |
| Moving back (`back`) | "Move Life back" asks the other computer to save and stop. No trip to the Mac mini, but it is new code | Go and stop it on the other computer first. Nothing new to build |

## Flows

1. **A new computer.** Life looks for a backup before asking anything. Found: move it here. Several: the newest is chosen. Still running elsewhere: wait, or say that computer is gone. None: the ordinary welcome, with "I already have a Life", which explains the three ways forward.
2. **Leave the old one.** From Settings, Computer, or from the Backup panel. No backup yet: set one up first. Then save, check, upload, and a resting screen with "Resume on this Mac".
3. **Arrive.** Touch ID between two Macs on one Apple Account, the recovery key everywhere else. Then restore, check, and start.
4. **Connect again.** Only what belongs to the computer: Full Disk Access (Mac), Always on, the AI account, Google, WhatsApp, the phone. Name, sources, languages, history and backup are never asked again. A quiet line says Connected Lives must reconnect.
5. **Back and forth.** A resting computer never starts a second Life. Moving back brings only the changes and keeps that computer's permissions and sign-ins.
6. **The old one is gone.** What comes back, what is missing, and what happens if it returns. A very old backup makes waiting the main button.
7. **On your phone** (iPhone and Android). One line in the chat, words and recordings wait on the phone, a scan for a new computer, one tap for a known one.

Failures drawn: offline, cloud full, disk full on either side, a copy that fails its check, a drive unplugged or cloud lost halfway, a save still arriving, a wrong folder, a cut-off key, a wrong key, a lost key, a closed sign-in page, a computer that doesn't answer.

## Mac and Windows

| | Mac | Windows |
| --- | --- | --- |
| Backup places | iCloud Drive, OneDrive, Google Drive, any folder or drive | OneDrive, Google Drive, any folder or drive (iCloud Drive through iCloud for Windows) |
| After saving | "All of it is uploaded. You can turn this Mac off." | "Keep this PC on until OneDrive says it's up to date." Life can't see the upload finish, so it doesn't claim it |
| Unlock | Touch ID or password, else the key | The key |
| Permissions | Full Disk Access, Always on | Always on |
| Mac to Windows | | Said before moving: Messages, Notes and Screen Time bring nothing new on a PC |

## Motion

| What | How |
| --- | --- |
| A step leaves | All its parts together, 160 ms, ease in, 6 px. The next waits until it is gone |
| A step enters | 360 ms, `cubic-bezier(.22,1,.36,1)`, 8 px, 50 ms between parts. Reversed going back |
| Words shared by two steps | Stay where they are, or glide in 420 ms. Never redrawn |
| The L moves | 850 ms, `cubic-bezier(.45,0,.15,1)`, then lands with one small swell (550 ms, to 1.13) |
| The picture comes or goes | Its height glides, 500 ms |
| Progress | The L, the line and the bar read one real share. No shimmer, and no invented percentage |
| The foot | Never moves. Button words cross-fade in 240 ms and the width glides in 320 ms |
| A row opens | Height, 400 ms. When it is done, the next one opens |
| Another computer | The whole screen fades out (200 ms), then the other comes in (380 ms) |
| Reduce Motion | The same order with cross-fades only: nothing travels, grows or swells |

Checked frame by frame in Chrome on 14 changes of step: no leaving step overlaps an arriving one, and the foot stays in place.

## Decisions in the drawing

1. **"Move to another computer"**, "Life is ready to move", "resting". "Park", "lease", "host" and "restore" never show.
2. **No warning page for most people.** Someone new with no backup sees the normal welcome.
3. **The cost of the gap is said before it starts:** messages others delete while Life is stopped can't be kept.
4. **The resting screen has no main button**, because the next step is on the other computer.
5. **The phone stays silent while Life moves.** One notification after three days, never another.
6. **The old computer gives way by itself.** It reads who runs Life before it starts anything, and keeps what it caught after its last backup.

## To settle before building

- **The marker is not a lock.** `active-host.json` travels through a cloud that syncs late, so two offline computers can both believe they run Life. Give each move a rising number, read it before starting and regularly while running, and let the lower number stop.
- **Taking over loses something:** what the old computer caught after its last backup stays on it. The drawing only promises that it isn't deleted. Merging it is a separate project.
- **iCloud Keychain on the Mac:** today the key reaches it from the phone. Life.app needs to save and read a synced item itself.
- **Knowing that an upload is finished:** check it on the Mac for iCloud Drive, OneDrive and Google Drive separately. Where it can't be known, use the Windows words.
- **Cloud files that aren't downloaded yet:** Life must ask for them and count what has arrived. That count is the "still arriving" page.
- **Move back, option A:** the request travels through the backup folder, so it must be signed with the backup key. With an external drive it works only while the drive is on the other computer.
- **The one-tap return on the phone** needs the phone to keep the previous computer's key.
- **Showing the key again on the old computer** (the "lost key" page) has no screen today: setup shows it only until it is saved.
- **Sizes, times and the three-day notice** are placeholders.
- **Not drawn:** iPhone Duo (the iPhone view, wider), moving to a computer that already runs another Life, and an older Life version on one side.
