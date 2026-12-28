# One pendant, seen and controlled from every phone [DRAFTING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/pendant-every-phone-plan
PRs: none yet

Line numbers are from main at `aec1e52c6e`.

## The answer in five lines

1. **Seeing the pendant on the other phone is small.** The computer already knows the state and the Mac already draws it. The phone reuses that page.
2. **Pausing from the other phone is medium and new.** Nothing can pause without Bluetooth today: the Mac page only reads. It needs one short request that the linked phone picks up.
3. **Switching is medium, and only a real pendant can prove it.** Life must make the old phone disconnect first, then pair the new one.
4. **Plumbing:** one answer on the voice server to "which phone holds the pendant?", one request, one stored link. No new identity system, no second page.
5. **Main risk:** iOS may be slow to wake a sleeping linked phone. Then a remote pause can fail, and the screen must say so. One Mac and one iPhone keep the screens and Bluetooth path they have now.

## The goal

One pendant is linked to one phone. Every other phone and the Mac show the same state and can pause it. The owner can move the pendant to the phone in hand.

Done when, with two phones on one computer:

- the pendant button, state, battery and latest words show on both;
- a pause from either shows as paused on both, and only once the pendant confirmed it;
- a switch moves the pendant and loses no recording;
- one phone alone behaves exactly as before.

## What the second phone does today

| Place | Today | Verdict |
| --- | --- | --- |
| Pendant button | Hidden: only a pendant paired here counts (`Root/Phone/PendantButtonValues.swift:12`) | Wrong |
| Pendant page | "Pair a pendant" (`Pendant/PendantScreen.swift`, `pairButton`) | Misleading |
| Settings | The pendant tile opens pairing (`SettingsHome.swift:147`) | Misleading |
| Setup | Asks to pair even when another phone did (`Kit LifeOnboarding/SetupWalk.swift:65`) | Misleading |
| "I don’t use one" | Saves `phone.noPendant` for the whole computer, which hides the pendant on the Mac too (`integrations.ts:252`, `snapshot.ts:202`) | **A trap** |
| Widget and Control Center | "Pair a pendant", control off (`RecordingControl.swift:18,38`) | Misleading |
| Siri, Shortcuts, Watch | "The Pendant isn’t connected, so nothing was sent" (`PendantIntents.swift:109`) | True, but no help |
| Notifications | The computer’s "audio waiting to sync" alert goes to every phone (`push/apns.ts:259`) | Wrong phone may be asked |
| Hey Life Live Activity | Starts on every phone | Fine |

Android has the same gaps: it has no page for a pendant reported by the computer.

## The one proposal

**The pendant page stays the same page.** On a phone without the pendant it gains one line and one row.

### Each screen

| | Linked phone | Other phone | Mac |
| --- | --- | --- | --- |
| Pendant button | As now | Same button, same dot | As now |
| State line | As now | "Recording since 2:10 PM", "Paused at 2:31 PM", or "Was recording at 2:24 PM" when old | Same as the other phone |
| New line | None | "Linked to your other iPhone" | "Linked to your iPhone". Replaces "Manage your pendant and sync recordings in Life on your phone." |
| Battery, Hey Life, Just heard | As now | Same | Same |
| Recording switch | As now, over Bluetooth | Same switch, through the computer | Same switch, through the computer |
| New row | None | "Switch to this iPhone" | None: the Mac has no pendant Bluetooth |
| Settings tile | As now | Opens pendant settings, with the new line and row instead of pairing | As now |
| Setup | As now | Pendant step is done. No pairing, no "I don’t use one" | As now |
| Pendant alerts | As now | None | As now |
| Widget, Control Center, Shortcuts | As now | Last reported state with its time. Pausing uses the same request | None |

**Naming.** Phones have no usable names today: every iPhone registers as "Life for iPhone" (`OAuth.swift:140`) and every Android as "Life for Android". So the words use the platform:

- iPhone to iPhone: "your other iPhone". With three or more iPhones: "another iPhone".
- iPhone to Android: "your Android phone". Android to iPhone: "your iPhone".
- On the Mac: "your iPhone", or "one of your iPhones" with several.
- Android buttons say "Switch to this phone".

### Pause and resume from another device

1. The tap shows "Asking your other iPhone" and a spinner. The state line does not change yet.
2. The linked phone sends the command over Bluetooth, exactly as its own switch does.
3. The pendant confirms, the linked phone reports it, and every screen changes together.
4. If nothing comes back in time, the switch returns and the row says: **"Your other iPhone didn’t answer. To pause, hold the pendant’s button for 2 seconds."** The state line becomes "Was recording at 2:24 PM".

Rules:

- A screen says "Paused" only after the pendant confirmed it. Sending is never proof.
- A request expires after 60 seconds, a first value to check in M0. A late phone ignores it, so the pendant never pauses an hour later by surprise.
- Two devices pressing at once: the newest press wins, and both show the confirmed result.
- Linked phone answers but the pendant is out of its reach: "The pendant isn’t near your other iPhone. To pause, hold its button for 2 seconds."
- Computer unreachable: the switch is off and the app’s usual connection notice explains it.
- An Omi has no pause command (`DeviceCodec.swift:135`), so no switch is shown.
- A pause never sends an alert, on any device.

### The switch, step by step

1. On the phone in hand, tap **Switch to this iPhone**.
2. "Switch to this iPhone?" "Your pendant disconnects from your other iPhone. Your recordings are kept." Buttons: **Switch**, **Cancel**.
3. "Switching". Three steps fill in: "Disconnect from your other iPhone", "Connect to this iPhone" (with "Tap Pair if this iPhone asks"), "Receive recordings here".
4. "Switched to this iPhone". "Recordings still on your other iPhone upload from there." Button: **Done**.

**If the other phone does not answer:** "Not switched". "Your other iPhone didn’t answer. On it, open Settings, then Bluetooth, and turn Bluetooth off." Buttons: **Try again**, **Cancel**. Try again goes straight to pairing here.

**If pairing here fails:** the existing pairing help shows. **Cancel** gives the pendant back.

**Undo while switching:** Cancel, or five minutes without a connection, returns the link to the old phone. It reconnects when it next wakes or is opened.

**Go back later:** the same row, on the other phone.

**Nothing fights.** The old phone stops looking for the pendant before the new one starts. If it was off, it learns this from the computer before it may reconnect. If it cannot reach the computer, it could still try: M0 checks what happens then.

**No recording is lost.** What the old phone holds uploads from it. What is still on the pendant goes to the new phone. Life never resets, unpairs or wipes the pendant to switch. A factory reset deletes recordings, so no screen suggests one.

### What does not change for one Mac and one iPhone

- Same pendant page, pairing, alerts, widget, Watch and Bluetooth path.
- The new line and row never show: a pendant paired here always wins.
- Setup is the same, because no other phone reports a pendant.
- Only the Mac page changes: it gains the Recording switch and "Linked to your iPhone".

### Pictures

Kept outside git, light and dark, with made-up people: `page-*.png` (the other phone, asking, could not reach) and `switch-*.png` (ask, running, no answer, done). They are drawings from the app’s tokens, not app screenshots.

### New elements to approve by name

1. **Linked line**: "Linked to your other iPhone", under the state.
2. **Switch row**: "Switch to this iPhone", in the existing block.
3. **Asking state** of the Recording switch: spinner and "Asking your other iPhone".
4. **No answer line** under the Recording switch.
5. **Switch sheet**: the existing setup stage, with its four faces.
6. **Recording switch on the Mac page.**

Everything else is reused: `PendantScreen`, `BatteryLine`, `SettingsBlock`, `SettingSwitchRow`, `SettingsRowButton`, `LatestTurnsView`, `SetupStage`, `FinishLine`, `PendantPicture`, `PairPendant`.

## Architecture

### One place answers the question

The voice server’s `pendantHeartbeat` (`apps/voice-server/src/store/heartbeats.ts:85`) already picks the phone that last saw the pendant. `GET /status/live` already sends the result to the Mac. Keep that one answer and fix it:

- **It forgets after a day.** If the linked phone is off for over 24 hours while the other reports, the pendant disappears (`latestHeartbeats`, line 106). Look back as far as reports are kept, 90 days.
- **Two phones of the same model count as one** (`phoneModel`, line 102), so one can hide the other. Use the phone’s verified pairing id instead.

That id exists: Life checks it on every request, and Live Activity tokens already use it (`live_activity_start_token.client_id`). Life’s proxy adds it to the forwarded request and drops any value the phone sent. Older apps work unchanged.

`pendant` in `/status/live` gains: linked on this device or not, the linked phone’s platform, how many phones there are, pendant kind, waiting recordings, and any request under way. The pairing id itself is never sent to a screen.

### What each side does

| Part | Job |
| --- | --- |
| Voice server | Holds the answer, the one live request and the one stored link |
| Linked phone | Bluetooth, capture, alerts. Runs a request through its existing `CaptureStore.request` (`CaptureStore.swift:258`) |
| Other phone and Mac | Draw the reported state and send a request |

**The request** (pause or resume) is one value with an expiry, kept in memory. A restart drops it, which is safe. The phone gets it in the answer it already reads after a push. The next recording report settles it.

**The link** is one stored row, written only by a switch: which phone should hold the pendant, and until when a switch in progress is valid. The old phone reads it and disconnects. Two phones each with their own pendant never write it.

**Access.** Only the owner’s paired phones and paired Mac app may send a request. Today the Mac may read two voice routes and nothing else (`auth.ts:351`). Add exactly one write route for it, and update `SECURITY.md` and the acts rules in the same PR.

### Folders and names

- `apps/ios/Life/Root/Mac/DesktopPendant.swift` splits into shared `apps/ios/Life/Pendant/ReportedPendantStore.swift` and `ReportedPendantView.swift`. **Delete the Mac file.**
- `apps/ios/Life/Pendant/SwitchPendantSheet.swift`: new, presented through `OutsideThread`.
- `apps/ios/Kit/Sources/ServerAPI/ReportedPendant.swift` gains the new fields, the names and the request’s states, so tests cover the words.
- Android `pendant/`: `ReportedPendant.kt` and `SwitchPendantRoute.kt`. `PendantSheet` draws both kinds.
- Voice server: `routes/pendant.ts` and `store/pendant-link.ts`.
- Glossary: "linked phone", "reported pendant", "recording request", "pendant switch".

### Why the usual case gets no extra branch

The choice is made once, where the page opens: a pendant paired here opens today’s `CapturePendantScreen`; otherwise a reported one opens `ReportedPendantView`. Neither knows about the other, and both draw `PendantScreen`. No shared view asks "phone or Mac?".

The Mac’s types stay out of the phone’s root view: the shared page names no Mac type and opens as its own route.

### Freshness

The linked phone reports each connection or recording change, and at least every 6 hours. So "Recording" on another device is usually seconds old, but a phone that dies says nothing for up to 6 hours. The existing words handle old facts. A request without an answer also marks the state as old at once.

Only the linked phone knows: pages arriving live, firmware, signal and problem details. Other screens do not guess them.

## Edge cases

| Case | What happens |
| --- | --- |
| Linked phone asleep | A silent push asks it. iOS may delay it, so the request can expire |
| Linked phone off, away or offline | Last known state with its time. Pause shows the no answer line |
| Linked phone lost or sold | Switch shows "Not switched". Removing that phone in Settings ends its link, then normal pairing is offered. The pendant’s own pairing may still block it: see M0 |
| Pendant forgotten on the linked phone | It reports that, and every device returns to "no pendant" |
| App reinstalled on the linked phone | If its pairing survives, it is offered normal pairing. If not, it looks like a new phone: it may be told "your other iPhone" until it pairs again |
| No pendant anywhere | As now. "I don’t use one" stays available |
| "I don’t use one" while another phone has one | Not offered, and the server refuses it |
| Two pendants, one per phone | Each phone shows its own. The Mac shows the one heard last. No switch row |
| Mac offline | The linked phone works as now. The other shows last known state and the usual notice |
| Older app on the linked phone | State shows. It ignores requests, so pause gets no answer |
| Older app on the other phone | As today |
| Hey Life or a button press, other phone in hand | Works as now through the linked phone. The Live Activity shows on both |
| Phone call or privacy pause | Dictation on either phone already excludes its own stretch on the server. A call never pauses the pendant, as now |
| iPhone and Android | Same screens. After a switch between them, up to about 50 seconds can appear twice, because their sources stay separate (`docs/voice/sync.md`) |

**Existing bug found.** Forgetting a pendant on iPhone also forgets where its recordings are stored (`CaptureStore.deviceID`, line 147, reads the same key that `forgetPendant`, line 398, removes). Recordings not yet uploaded then wait until that pendant is paired again. The switch needs this fixed first. Found by reading the code, not reproduced.

## Android

- It needs the reported page, the request on both sides, the switch and the setup fix, in the same PRs as iOS.
- The computer’s silent `voice.ready` push is not sent to Android (`apps/push-relay/push.ts:199`). A linked Android phone needs one data push for a request. Its foreground sync service then sends the command.

## Milestones

- [ ] Try two phones and one pendant · M0
- [ ] Always name the right linked phone · M1
- [ ] Keep uploading after a pendant is forgotten · M2
- [ ] Show the pendant on the other phone · M3
- [ ] Pause and resume from any device · M4
- [ ] Switch the pendant to this phone · M5

| | One PR with | Test that proves it | Real devices |
| --- | --- | --- | --- |
| M0 | No product code. A 20 minute try, notes in `docs/voice/research/pendant.md` | Answers the five questions below | **Yes, both phones and the pendant** |
| M1 | Server: pairing id on reports, 90 days, new `pendant` fields, "waiting to sync" only to the linked phone | `heartbeats.test.ts`: linked phone silent for 3 days while the other reports; two phones of one model; a forged id is dropped | No |
| M2 | iOS upload fix; the same check on Android | Kit upload test: forget with recordings waiting, all still upload | No |
| M3 | iOS, Android and Mac: shared reported page, button, Settings, setup, widget | Kit and Android tests of every line of words; setup test: a second phone is not asked to pair; one phone flow unchanged | Look at both phones |
| M4 | Server request, phones and Mac, `SECURITY.md` | Expired request never runs; newest wins; no "Paused" without a confirmed report; agent and satellite tokens refused | **Yes**: linked phone locked, then off |
| M5 | Stored link and switch sheet on both platforms | Old phone never reconnects after a switch; cancel and expiry give it back; recordings on both sides arrive once | **Yes**, there and back |

M3 is useful alone. M4 and M5 do not depend on each other. M5 needs M2.

**M0 questions**

1. After Life disconnects, does iOS keep the pendant connected anyway?
2. Can the second iPhone connect right away, or must the first one forget it in Bluetooth settings?
3. Going back, does iOS ask to pair again?
4. How long does a locked phone take to act on a push, over about 20 tries?
5. If the old phone is off and never comes back, can the pendant pair at all without a reset?

If question 2 fails, step 3 of the switch adds one manual step on the old iPhone. If question 5 fails, Life says plainly that it cannot switch without the old phone.

## Decisions for the owner

1. **May the other phone and the Mac both pause and resume?** Default: yes to both. Resuming turns a microphone back on from a distance, so it stays limited to the owner’s paired phones and Mac app.
2. **Approve the six new elements by name.** Default: as drawn.
3. **Do the M0 try with both phones and the pendant.** Default: yes, before M4 and M5. M1 to M3 can start without it.

## What could not be established

- The five M0 questions. The research says the pendant holds one pairing at a time and ignores another phone until a reset (`docs/voice/research/pendant.md:30`). It is second hand, and may not hold for a phone that was paired before.
- Whether a Limitless Pendant reports a serial number that would tell two pendants apart.
- Whether an app’s pairing survives a reinstall on iPhone.
- The crash from Mac types in the phone’s root view: the rule is followed here (#6315 is related), but no written record of the crash was found.
- Nothing here was run on a phone, a pendant or live data.
