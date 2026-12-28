# One pendant, seen and controlled from every phone [CLEAR FOR M1 AND M3]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/pendant-every-phone-plan
PRs: none yet

Line numbers are from main at `aec1e52c6e`. Revised after the first plan review: its 13 findings held in the code and are answered here.

## The answer in five lines

1. **Seeing the pendant on the other phone is small.** The computer already knows the state and the Mac already draws it. The phone reuses that page.
2. **Naming the right phone is the real groundwork.** The voice server cannot tell two phones of one model apart, and it drops a phone that restarted away from its pendant.
3. **Pausing from another device is medium and new.** It needs one short request that the linked phone picks up.
4. **Switching is medium, and only a real pendant can prove it.** The old phone lets go first, then the new one pairs.
5. **Main risk:** iOS may be slow to wake a sleeping phone. Then a remote pause fails, and the screen says so.

## The goal

One pendant is linked to one phone. Every other phone and the Mac show the same state and can pause it. The owner can move the pendant to the phone in hand.

Done when, with two phones on one computer:

- the pendant button, state, battery and latest words show on both;
- a pause from either shows as paused on both, and only once the pendant confirmed it;
- a switch moves the pendant and loses no recording;
- one phone alone keeps its screens, pairing and Bluetooth path.

## Decided by the owner, 28 December 2026

1. The other phone and the Mac may both pause and resume.
2. The six new elements are approved: linked line, switch row, asking state, no answer line, switch sheet, Recording switch on the Mac.
3. The M0 try with both phones and the pendant is approved, before M4 and M5.

## What the second phone does today

| Place | Today | Verdict |
| --- | --- | --- |
| Pendant button | Hidden: only a pendant paired here counts (`Root/Phone/PendantButtonValues.swift:12`) | Wrong |
| Pendant page | "Pair a pendant" (`Pendant/PendantScreen.swift`) | Misleading |
| Settings tile, setup | Ask to pair (`SettingsHome.swift:147`, `SetupWalk.swift:65`) | Misleading |
| "I don’t use one" | Saves `phone.noPendant` for the whole computer, so the Mac hides the pendant too (`integrations.ts:252`, `snapshot.ts:202`) | **A trap** |
| Widget, Control Center | "Pair a pendant", control off (`RecordingControl.swift:18,38`) | Misleading |
| "Waiting to sync" alert | Goes to every phone (`push/apns.ts:259`) | May ask the wrong phone |
| A phone that held the pendant before | Still remembers it, so it shows its own old state | Wrong |

Android has the same gaps, and no page for a pendant reported by the computer.

## The proposal

**The pendant page stays the same page.** On a phone without the pendant it gains one line and one row.

### Which page a phone shows

One pure function in the Kit answers **here**, **elsewhere** or **none**:

1. The pendant is connected here: **here**, today’s page. An Omi resting between syncs counts as connected.
2. Otherwise, the computer says another paired phone holds it: **elsewhere**, the reported page.
3. Otherwise: today’s behaviour, whatever it is.

The button, page, Settings tile, setup and local pendant alerts all read that one answer (the widget from M4).

**Reads.** Connected here: none. Otherwise one read when the app comes forward, then every 5 seconds only while the answer is "elsewhere" and the page is on screen.

### Each screen

| | Linked phone | Other phone | Mac |
| --- | --- | --- | --- |
| Pendant button | As now | Same button, same dot | As now |
| State line | As now | "Recording", "Paused", or "Was recording at 2:24 PM" when old | Same as the other phone |
| New line | None | "Linked to your other iPhone" | "Linked to your iPhone", instead of "Manage your pendant and sync recordings in Life on your phone." |
| Battery, Hey Life, Just heard | As now | Same | Same |
| Recording switch, from M4 | As now, over Bluetooth | Through the computer | Through the computer |
| New row | None | M3: "Pair a pendant here". M5 replaces it with "Switch to this iPhone" | None |
| Settings tile | As now | Opens pendant settings, with the new line | As now |
| Setup | As now | Pendant step is done. Pairing and "I don’t use one" stay available | As now |
| Local pendant alerts | As now | None | As now |
| Widget, Control Center | As now | As today until M4, then last reported state with its time, and the control | None |

**No start time.** The data says when a state was last seen, not when it began. So a current state has no time.

**Names.** Every iPhone registers as "Life for iPhone", so the words use the platform: "your other iPhone", "your Android phone", "your iPhone" (from Android or the Mac), "your other phone" (Android to Android). Android buttons say "this phone".

**"I don’t use one" while another phone holds a pendant.** The choice is saved. The pendant still shows, with one line: "Still linked to your other iPhone. If you no longer have that phone, remove it in Connected apps."

**Computer out of reach.** The page keeps the last state with its time and uses the app’s one shared reason (offline, not answering, unknown phone) from `plan/2026-12-28-keep-phone-pairing.md`.

### Pause and resume from another device

1. The tap shows "Asking your other iPhone" and a spinner. The state line does not change yet.
2. The linked phone sends the command over Bluetooth, as its own switch does.
3. The pendant confirms, the phone reports it, and every screen changes together.
4. No answer in time: **"Your other iPhone didn’t answer. To pause, hold the pendant’s button for 2 seconds."**

Rules:

- "Paused" shows only after the pendant confirmed it. Sending is never proof.
- A request lasts 60 seconds, a first value that M0 checks.
- The newest request wins. A request is dropped if the pendant’s recording changed after the request was made, such as a press on its button.
- The phone always answers the request, even when nothing had to change.
- Pendant out of the phone’s reach: "The pendant isn’t near your other iPhone. To pause, hold its button for 2 seconds."
- An Omi has no pause command (`DeviceCodec.swift:135`), so no switch shows.
- A pause never sends an alert.

### The switch, step by step

1. Tap **Switch to this iPhone**.
2. "Switch to this iPhone?" "Your pendant disconnects from your other iPhone. Your recordings are kept." Buttons: **Switch**, **Cancel**.
3. "Switching": "Disconnect from your other iPhone", "Connect to this iPhone" (with "Tap Pair if this iPhone asks"), "Receive recordings here".
4. "Switched to this iPhone". "Recordings still on your other iPhone upload from there." Button: **Done**.

**No answer:** "Not switched". "Your other iPhone didn’t answer. On it, open Settings, then Bluetooth, and turn Bluetooth off." Buttons: **Try again**, **Cancel**. Try again pairs here without waiting for the other phone.

**The other phone was removed from Life:** it can no longer be told to let go. The same screen says: "Your other iPhone was removed from Life. If you still have it, turn off its Bluetooth or forget the pendant there."

**Pairing here fails:** the existing pairing help shows. Cancel, or five minutes without a completed switch, and the old phone takes the pendant back when it next wakes.

**No recording is lost.** What the old phone holds uploads from it. What is still on the pendant goes to the new phone. Life never resets, unpairs or wipes the pendant to switch, and no screen suggests a factory reset.

### What changes for one Mac and one iPhone

- The iPhone shows nothing new. If the pendant is not connected, the app makes one small read when it comes forward.
- The Mac gets "Linked to your iPhone" in M3 and the Recording switch in M4.
- The Mac keeps the last known state for up to 30 days. Today it loses the pendant after a day, or when the phone app restarts away from it.

### Pictures

Outside git, with made-up people: `page-v2-*.png` (first step, full page, asking, no answer) and `switch-*.png`. Drawings from the app’s tokens, not screenshots.

## Architecture

### Which phone holds the pendant

Its own query beside `pendantHeartbeat` (`apps/voice-server/src/store/heartbeats.ts:85`). `latestHeartbeats` and its other callers (`conversation-state.ts:198`, `latency.ts:62`) keep one day.

**Identity.** Life’s proxy (`voice-forward.ts`) puts the caller’s verified pairing id in a header on every forwarded request, reads included, and removes any value the caller sent. The voice server trusts the header only with the proxy’s own token. It is stored in a new nullable column, `heartbeats.client_id`, never in the body phones read.

**The rule**

1. Take phones that are still paired (the existing `/paired-phones/:clientId` check) and were heard from in the last 30 days (`PHONE_GONE_DAYS`).
2. For each, take its newest **sighting**: a report that knows the pendant’s recording state.
3. The phone with the newest sighting holds the pendant, but only if its newest report still says it is linked. If not, the answer is none, and an older phone does not come back.
4. If no phone has a sighting, the answer is none.

Sightings are ordered by `recordingKnownAt`, never by report time. The reply takes `recording` and `recordingKnownAt` from the holder’s newest sighting, and connection, battery, charging and `knownAt` from its newest report.

**Linked is reported separately from seen.** A new optional field, `pendant.isLinked`: iOS sends `hasKnownPendant`, Android sends whether a pendant is chosen. Forgetting sends false at once. A restart still sends true, so the last sighting stays.

**Gaps**

- Older app without the field: as today, its newest report must itself be a sighting.
- Reports from before the column belong to the phone of the same model that has since reported with an id. If there is none, they count for one day, as today, as a phone with no id.
- A holder with no id is sent as "asking phone unknown". Only a definite "not the phone asking" can give **elsewhere**.
- Pairing: both phone apps send one report right after a successful pairing, by the same immediate path as Forget (`HealthReporter.sendNow`, and Android’s equivalent).
- Paired check unavailable: treat the phone as paired, so a short failure does not blank the pendant. A removed phone can briefly return; no code for that.

**Nobody is stuck**

| Case | Why it works |
| --- | --- |
| Phone paired again | Its old id is revoked and stops counting. The new id counts from its next report |
| App reinstalled | If its pairing survived, it reports not linked. If not (always on Android), its old id acts like a sold phone’s: remove it, wait 30 days, or pair the pendant here |
| New phone, old one sold | Remove the old one in Connected apps, or it drops out after 30 silent days |
| Forgotten on the new phone | The answer is none, not the old phone |
| Any wrong answer | "Pair a pendant here" and "I don’t use one" stay available until M5 ships |

### What the reply carries

`pendant` in `/status/live` gains two fields in M1: the linked phone’s platform, and whether it is the phone asking. The Mac has its own read in `voice-forward.ts:128`, cut to a fixed list (`PendantReport`, line 56). That list gains the platform only, and `SECURITY.md` names it in the same PR. Pendant kind, waiting recordings and the request’s state arrive in M4, with their first reader.

### A held pendant beats "I don’t use one"

One server function answers held, none or undecided. Every place that reads `phone.noPendant` to decide what to show uses it: `integrations.ts`, `snapshot.ts`, `read-overview.ts`, `setup-steps.ts`, `look-for-broken-setup.ts`. The server never refuses the choice. The install report (`install-active.ts:61`) keeps the saved choice, because it makes no live reads.

### The page

- `PendantView`’s body picks between today’s content, moved into its own view with its tasks, and the shared `ReportedPendantView`. **No new route.**
- `Root/Mac/DesktopPendant.swift` moves to `apps/ios/Life/Pendant/` as `ReportedPendantStore.swift` and `ReportedPendantView.swift`. **The Mac file is deleted.** It names no Mac type.
- **Launch crash.** Two root layouts in one view type once overflowed the 1 MB main stack at launch, on paired phones with optimised builds only (#6315). M3 must pass the launch check that now runs before every iPhone release (#6328, `scripts/release/phone-launch-check.ts`): optimised, paired, 1 MB stack.

### The request (M4)

- One value in memory: id, what is asked, when. A restart drops it, which is safe.
- **Its own push**, not grouped with others. Today’s "recordings ready" push is grouped for 60 seconds and goes to every phone (`apns.ts:184`).
- **Only to the linked phone.** `alert_push_token` stores no pairing id today, so it gains one, filled when the app next sends its token. Until then no request can be sent to that phone, and the switch says it did not answer.
- "Waiting to sync" moves to the linked phone here too, on the same column.
- The phone receives the request’s age, not a clock time. It runs it through `CaptureStore.request` (`CaptureStore.swift:258`) and answers its id: done, already so, replaced, pendant away or failed.
- Android gets a data push, because the relay does not send the silent one to Google (`apps/push-relay/push.ts:199`). The relay ships first.
- The Mac app gains exactly one write route. Agent and satellite tokens are refused. `SECURITY.md` and the acts rules change in the same PR.

### The switch (M5)

**No stored link.** "Let go" is a third kind of request. The old phone disconnects, rests five minutes, then takes the pendant back unless a switch was completed.

One stored value: **when the last switch completed**, which is the new phone’s own first contact. A phone whose last contact is older than that forgets its remembered pendant. It names no phone, so pairing either phone again breaks nothing.

Known limit: with two pendants, a switch of one can make a third phone forget the other. Pairing it again fixes that, and M2 keeps its recordings.

### Files

- iOS: `Life/Pendant/SwitchPendantSheet.swift`, through `OutsideThread` (M5). `Kit/Sources/ServerAPI/ReportedPendant.swift` holds the choice, the names and the words, so tests cover them.
- Android `pendant/`: `ReportedPendant.kt` (M3), `SwitchPendantRoute.kt` (M5). `PendantSheet` draws both kinds.
- Voice server: `routes/pendant.ts` (M4).
- Glossary: "linked phone", "reported pendant" (M1), "recording request" (M4), "pendant switch" (M5).
- `.claude/rules/surfaces.md`: "no pendant paired, no Pendant button" becomes "no pendant paired here or held by another paired phone, no Pendant button" (M3).

### Freshness

The linked phone reports each connection or recording change, and at least every 6 hours. A phone that dies can look current for up to 6 hours. A request without an answer marks the state as old at once.

## Other edge cases

| Case | What happens |
| --- | --- |
| Linked phone off or offline | Last known state with its time. Pause shows the no answer line |
| Two pendants, one per phone | Each phone shows its own while connected. Away from it, a phone shows the one seen last |
| Phone with its own remembered pendant, another holds it | Reported page. Its own reconnects by itself when in reach and free. Replace and Forget stay in pendant settings |
| Older app on the linked phone | State shows. Pause gets no answer |
| Older app on the other phone | As today |
| Hey Life, calls, privacy pause | As now |
| Switch between iPhone and Android | Up to about 50 seconds can appear twice (`docs/voice/sync.md`) |

## Milestones

- [ ] Try two phones and one pendant · M0
- [ ] Always name the right linked phone · M1
- [ ] Keep uploading after a pendant is forgotten · M2
- [ ] Show the pendant on the other phone · M3
- [ ] Pause and resume from any device · M4
- [ ] Switch the pendant to this phone · M5

M2 is being built separately. M3 needs M1. M4 needs M0 and M3. M5 needs M0, M2 and M4.

### M0: the try

No product code. About 20 minutes, both phones and the pendant. Notes in `docs/voice/research/pendant.md`.

1. After Life disconnects, does iOS keep the pendant connected anyway?
2. Can the second iPhone connect right away, or must the first forget it in Bluetooth settings?
3. Going back, does iOS ask to pair again?
4. How long does a locked phone take to act on a push, over about 20 tries?
5. If the old phone is off for good, can the pendant pair without a reset?

If 2 fails, the switch adds one manual step on the old iPhone. If 5 fails, Life says it cannot switch without the old phone.

### M1: the right linked phone

- The pairing id header on every forwarded request, and the `client_id` column.
- `pendant.isLinked` in both phone apps’ reports.
- The holder query, with the paired check.
- Two reply fields, the Mac’s field list and `SECURITY.md`.
- One function for held, none or undecided.

**Tests:** linked phone silent for 3 days while the other reports; two phones of one model; the same phone paired again; a replaced phone removed, and one silent for 31 days; forget on the new phone does not bring back the old; app restart away from the pendant; "I don’t use one" saved earlier, then a pendant linked; older app; paired check unavailable; a forged id is dropped on a read and on a write; an Android phone walks away while recording; an old phone repeats an old last known state after the new phone’s sighting; the phone without the pendant reports first after the update; the only phone asks before its first report with an id; the linked phone pairs again with its pendant connected; other callers still see one day. Time the query on a made-up archive of real size.

### M3: the pendant on the other phone

- The here, elsewhere or none choice, on iOS and Android, read by the button, page, Settings tile, setup and local alerts.
- The shared reported page, with the linked line and "Pair a pendant here". The Mac file deleted.
- The line under "I don’t use one", and the `surfaces.md` rule.
- **Not in M3:** widget and Control Center, Recording switch, switch row, push changes.

**Tests:** both phones remember a pendant and only one is connected; every line of words; setup on a second phone is done but still offers both choices; no reads while connected here; one phone alone shows today’s screens. **Proof:** the launch check above, then a look at both phones.

### M4: pause and resume

**Tests:** an expired request never runs; the newest wins; a button press after the request cancels it; "already so" still answers; never "Paused" without a confirmed report; only the linked phone is pushed; "waiting to sync" reaches only the linked phone; agent and satellite tokens refused. **Real devices:** linked phone locked, then off.

### M5: the switch

**Tests:** the old phone never reconnects after a completed switch, even if it was off; cancel and expiry give the pendant back; it holds after either phone pairs again; recordings on both sides arrive once. **Real devices:** there and back.

## What could not be established

- The five M0 questions. The research says a pendant ignores another phone until a reset (`docs/voice/research/pendant.md:30`), second hand.
- Whether an app’s pairing survives a reinstall on iPhone. Both answers are handled.
- Nothing here was run on a phone, a pendant or live data.
