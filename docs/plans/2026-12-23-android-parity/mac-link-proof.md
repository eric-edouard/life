# The Mac link on a real Android phone: the proof

Created: 2026-12-23

What the tests cannot show (`MacLinkTest` runs both ends of real iroh in one process, with no relay, on a desktop). Run
it on one phone, about 30 minutes plus a night. Nothing more is built on the link until steps 1 to 6 pass.

## Before

1. Install the debug build of the commit under proof: `adb install -r app-debug.apk`.
2. Follow the link: `adb logcat -s MacLink`. It prints states and times only, never an address or a word of his.
3. Use a Life with no web address or tunnel, so that only the Mac link can reach it.

## Steps

| # | Do | Look for |
| - | -- | -------- |
| 1. Pair | On the computer, Life → Pair an app. On the phone: Pair → Scan the code → Pair this phone | "Paired" within 20 s, then the thread by itself. Log: `connected in … ms`. No `UnsatisfiedLinkError` and no hang |
| 1b. Pair, changed midway | Pair again and, while it says Pairing, change the font size in the quick settings or Android's settings, then come back | The same sheet, still pairing or paired, never back to the thread with nothing said |
| 2. Away | Phone on mobile data, Wi-Fi off. Reopen the thread | It loads. Log: `answered over relay` or `direct` |
| 3. Same network | Phone back on the computer's Wi-Fi. Leave the thread open for a minute | Within two refreshes the log says `answered over direct` |
| 4. Stream | Ask Life something long | The line under the words changes several times before the answer |
| 5. Upload | Record 10 minutes on the Omi, wait for a cycle | Recorder: Queue 0, Last upload now. On the computer, `GET /sources/android-omi-<the Omi's address, lower case, no colons>/ingest` moved |
| 6. Switch | During a long ask, turn Wi-Fi off. Then open the thread again. Repeat from mobile to Wi-Fi | Log: `new network`, then `connected in … ms` at the next refresh. The ask may say the connection dropped; its answer still shows in the thread, once |
| 6b. Offline start | Airplane mode on, force-stop the app and open it, wait for "Your computer cannot be reached.", then airplane mode off | Log: `new network`, then `connected in … ms` at the next refresh, with no restart of the app |
| 7. Cancel | Open the thread, leave the app at once, ten times | The next open loads at once; no `timed out` |
| 8. Doze | Sync on, screen off, unplugged: `adb shell dumpsys deviceidle force-idle`, wait 15 minutes, `adb shell dumpsys deviceidle unforce` | The first cycle after it uploads. Then a whole night: Queue is 0 in the morning, and battery use for Life is under 5% |
| 9. Restart | Restart the phone, unlock it | The thread loads with no new pairing |
| 10. Forgotten | On the computer, revoke the phone. Restart the app, open the thread | "Your computer does not know this phone any more. Pair again.", never "cannot be reached". Pairing again works |

## If one fails

- 1 hangs with nothing in the log after `binding`: iroh's calls do not complete on Android. Stop, and report it.
- 6 stays unreached for more than 20 s: a new endpoint on a network change is not enough.
- 8 leaves a queue: the first request after a sleep still goes to a dead connection.
