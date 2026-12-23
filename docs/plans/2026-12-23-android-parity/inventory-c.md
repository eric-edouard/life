# Inventory C: pendants, Hey Life, and everything outside the app

Read from code on `main` at `39993cc1c3`, 23 Dec 2026. Nothing was built or run. Android platform
equivalents come from platform knowledge, not a docs check: confirm each API against current docs before building it.

**170 rows: 66 present, 16 partial, 60 missing, 20 in an open PR, 8 not needed.** Rows of PRs that landed up to 24 December, 00:30, are marked from the PR, not read again.

**How to read it**

- `Life/`, `Watch/`, `Widgets/`, `Share/` are under `apps/ios/`. `Kit/X` is `apps/ios/Kit/Sources/X`. `Wire/` is
  `apps/ios/LifeWire/Sources/LifeWire/Models/`.
- **Now**: what Android has on main. `present` (with its file, under `apps/android/app/src/main/kotlin/com/ericedouard/life/`),
  `partial: what is missing`, `missing`, `open #N` (not on main; that open PR does it, with what it leaves out) or
  `not needed: why`.
- **iPhone assumption**: a server-side one. `S1` to `S12` are explained in [Server work](#server-work). Blank: none found.
- REST calls are the voice server's (`apps/voice-server/openapi.json`). `snake_case` names are connector tools.

## 1. Pairing, replacing and forgetting a pendant

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C01 | Explains and asks for Bluetooth, and offers Settings when it was refused | `Life/Pendant/PairPendantSheet.swift`, `Permissions.swift` | | present: says why, asks, and opens the settings once refused | `PairPendantRoute.kt` | |
| C02 | Finds a nearby Limitless Pendant | `PairPendantSheet.swift`, `Kit/PendantProtocol/DeviceTraits.swift` | | present: `NearbyPendants.kt`, `bond`, not yet run with a Pendant | | S1 |
| C03 | Finds a nearby Omi | same | | present | `NearbyPendants.kt` | |
| C04 | Several heard: "Which one is yours?", closest first. Nothing connects until picked | `PairPendantSheet.swift`, `Kit/Incidents/PendantPairing.swift` | | present: closest first, and he picks even when one is heard | `PendantPairing.kt` | |
| C05 | "Not this one", scan again, cancel | `PairPendantSheet.swift` | | present | `PairPendantRoute.kt` | |
| C06 | Pairing says why it gave up and offers Try again | `PairPendantSheet.swift` | | present: gives up after 60 seconds. An Omi has no system bond, so no such dialog | `PendantPairing.Reason` | |
| C07 | Shows the pendant's light for each pairing step | `LightGuide.swift`, `Kit/Incidents/PendantLight.swift` | | present for Omi | `PendantLight.kt`, `LightGuide.kt` | |
| C08 | After pairing, asks to finish transcription setup if the computer still needs it | `PairPendantSheet.swift` | `read_settings` | present: lists the steps left on the computer | `PairPendantRoute.kt` | |
| C09 | Replace says how much audio is not on the computer yet | `ReplaceSheet.swift`, `Kit/Upload/NotOnTheMac.swift` | `GET /sources/{id}/ingest` | present: from what the pendant last said and what waits on the phone | `NotOnComputer.kt` | |
| C10 | "Upload first" shows progress, then replaces by itself once empty | `ReplaceSheet.swift` | page or speech uploads | present | `ReplacePendantRoute.kt` | |
| C11 | "Replace now" keeps the phone's copy and says what stops uploading | `ReplaceSheet.swift` | | present: nothing on the phone stops uploading on Android, and it says so | `ReplacePendantRoute.kt` | |
| C12 | Forgets the pendant on the phone only. Never unpairs or wipes the device | `ReplaceSheet.swift`, `Life/Pendant/CaptureStore.swift` | | present | `forgetPendant` in `SyncService.kt` | |
| C13 | Pairing another model keeps each model's audio in its own slot | `Kit/PendantProtocol/DeviceKind.swift` | source id | present: one source id per model and Omi, `PendantStore.kind` | | S1 |
| C158 | A link opens the pair sheet or the light guide | `Kit/LifeNavigation/Navigation/LinkAction.swift` | | missing | `pendant/pair` and `pendant/light` in `shell/LinkAction.kt` | |

## 2. Drain, custody and staying connected

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C14 | Copies everything an Omi recorded, freeing only what is safely saved | `Kit/Capture/DrainCoordinator+Drain.swift`, `OmiWindow.swift` | `PUT /sources/{id}/pages/{firstPage}` | present (`pendant/RingDrain.kt`) | `pendant/RingDrain.kt` | |
| C15 | Copies everything a Limitless Pendant recorded, freeing only what is safely saved | `Kit/Capture/DrainCoordinator*.swift`, `Kit/PendantProtocol/{Wire,Fragment,Message,Command}.swift` | pages or speech | present (`pendant/LimitlessCopies.kt`); not yet run on a Pendant, and pairing one is C02 | Pairing it is C02 | |
| C16 | Limitless audio arrives by itself as it is recorded, no poll | `DrainCoordinator+Drain.swift` (`startTail`, `catchUp`) | | present (`pendant/LimitlessCopies.kt`); not yet run on a Pendant, and pairing one is C02 | | |
| C17 | Audio saved before a crash or force stop is neither lost nor freed early | `Kit/SourceStore/SourceStore.swift` | | present (`pendant/Outbox.kt`) | `Outbox.kt`, `FileChannel.force(true)` | |
| C18 | A cleared or reset pendant starts a new life instead of mixing with old audio | `DrainCoordinator+Drain.swift` (`startNewFlashLife`) | | present (`pendant/Bands.kt`, `pendant/PendantStore.kt`) | | |
| C19 | An unreadable page becomes a known gap and does not block the rest | `Kit/SourceStore/StorageIncident.swift` | | present (`pendant/Uploader.kt`): every page goes up as it came, the server marks the gap | | |
| C20 | Sets the pendant's clock on connect | `DrainCoordinator.swift`, `Kit/PendantProtocol/Omi.swift` | | present (`pendant/OmiCopies.kt`, `pendant/LimitlessCopies.kt`) | | |
| C21 | Keeps recording safe with the app closed, after a reboot and after coming back in range | `CaptureStore.swift`, `Kit/Capture/CoreBluetoothTransport.swift` | | present (`pendant/SyncService.kt`, `pendant/BootReceiver.kt`, `pendant/PendantPresence.kt`); not yet shown on a phone | `connectedDevice` foreground service plus Companion Device presence | |
| C22 | "Sync now", and pull to refresh | `PendantScreen.swift`, `Life/Sync/SyncStore.swift` | uploads | present (`pendant/PendantRoute.kt`, `pendant/NextCopy.kt`) | `NextCopy.kt` | |
| C23 | Lets an old Omi go after a drain so it keeps recording | `DrainCoordinator+Drain.swift` (`letGo`) | | present (`pendant/SyncService.kt`, `pendant/RingDrain.kt`) | Keep below 3.0.24, change for C24 | |
| C24 | Streams an Omi live on custody firmware, with its own card still the only saved copy | `Kit/Capture/DrainCoordinator+OmiLive.swift` | | missing | Subscribe after a granted `CUSTODY_ENABLE` | |
| C25 | Streams an Omi live on 3.0.20 to 3.0.22, saved on the phone before anything hears it | same | pages, separate life | missing | Separate life in the outbox | |
| C26 | A single press on the pendant sends what was just said at once | `Kit/Capture/PressClock.swift`, `DrainCoordinator+OmiLive.swift`, `SyncStore.swift` | `POST /sources/{id}/presses` | present, not proved on a pendant: an Omi whose link is held (3.0.24 on), and a Limitless Pendant | `Presses.kt`, `SyncService.pressed` | |
| C27 | A receipt tells the owner the press was heard | `Life/Pendant/IncidentNotifier.swift` | `GET /changes` | present: a silent notification, whatever came of the press shows in the thread | `SystemPendantNotices.pressed` | |

## 3. The Pendant screen

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C28 | One plain status: recording since, paused, syncing %, out of range, full, no pendant | `PendantView.swift`, `Kit/Incidents` | | partial: "Paused" and the Omi states; no "recording since" for a Limitless Pendant | `PendantReading.kt` | |
| C29 | Catch-up bar with time left | `PendantView.swift`, `Kit/Upload/CatchUpProgress.swift` | | present (`pendant/CatchUp.kt`, `pendant/PendantSheet.kt`) | `CatchUp.kt` | |
| C30 | Battery %, charging, and low warning | `Kit/Capture/CaptureStatus+Battery.swift` | | present (`pendant/OmiCopies.kt`, `pendant/PendantSheet.kt`) | `OmiCopies.kt`, `PendantSheet.kt` | |
| C31 | Battery time left, learned from this pendant | `Kit/SourceStore/BatteryLife.swift` | | present (`pendant/BatteryLife.kt`) | `BatteryLife.kt` | |
| C32 | Pause and resume recording (Limitless), shown done only when the pendant confirms | `Kit/Capture/RecordingControl.swift` | | present (`pendant/RecordingControl.kt`, `pendant/PendantSheet.kt`); not yet run on a Pendant; an Omi has no pause | | |
| C33 | Sound's journey: pendant, phone, computer, with where it is stuck | `Life/Pendant/SoundJourneyView.swift`, `Kit/Upload/SoundJourney.swift` | `GET /sources/{id}/ingest` | partial: lines for last upload and queue; no journey view, computer’s ingest not read | Same three steps | |
| C34 | Each problem as a card: what it means, what to do, a fix button | `CaptureCondition+Copy.swift` | | present (`pendant/PendantReading.kt`) | `PendantProblem` in `PendantReading.kt` | |
| C35 | "Just heard": the newest words and who said them, live | `LatestTurnsView.swift` | `GET /turns/latest` every 2 s | missing | List while on screen | |
| C36 | "Maybe you" can be confirmed from that list by playing the clip | `OwnerVoiceConfirmControl.swift` | `POST /owner-voice/candidates`, `/confirm`, `GET /owner-voice/clip` | missing | Inline player | |
| C37 | Light guide for each model, animated, still under reduced motion | `LightGuide.swift`, `Kit/Incidents/PendantLight.swift` | | present | `LightGuide.kt`, `PendantLight.kt`: honours the animator setting | |
| C38 | Pendant light brightness | `Kit/Capture/LightBrightness.swift`, `Life/Settings/Areas/PendantPage.swift` | `change_setting` `phone.pendantLight` | partial: Settings shows and sets the level; the phone never writes it to the pendant | Slider, written on connect | |
| C39 | Shows the Omi's firmware, and why wireless updates are off on 3.0.20 and 3.0.21 | `PendantScreen.swift` | | present (`pendant/PendantSheet.kt`, `pendant/OmiFirmware.kt`) | `OmiFirmware.kt`, `PendantSheet.kt` | |
| C40 | Warns when the Omi's firmware can lose audio mid-delivery | `OmiCustodyCard` | | present (`pendant/PendantSheet.kt`, `pendant/OmiFirmware.kt`) | `PendantSheet.kt` | |
| C41 | Live status while the screen is open, slower in battery saver | `DrainCoordinator.swift` (`watchLive`) | | present (`pendant/NextCopy.kt`, `pendant/SyncService.kt`) | `NextCopy.kt` | |
| C42 | Encrypted audio waits for "Accept as a gap" with a confirm | `IncidentCards.swift` | | not needed: Android never opens a page, the server marks the gap (#4960) | | |
| C43 | Pendant settings: speech to text, voice, names, words, alerts, light guide, replace | `PendantPage.swift`, `PendantMorePage.swift` | `read_settings`, `change_setting` | present #4974 | Settings screens (shared with inventory B) | |

## 4. Omi firmware update

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C44 | Offers the bundled update only to versions it is safe on | `Kit/PendantProtocol/OmiFirmwareUpdate.swift` | | built, tested without an Omi; stays off his phone until one real Omi was updated | Same rules, same pinned SHA-256, on the very bytes handed to the uploader (`OmiImage`) | |
| C45 | Needs 30% battery or a charger | same | | built, tested without an Omi; stays off his phone until one real Omi was updated | Same, read on the live link right before the start: nothing remembered counts | |
| C46 | Warns that recordings from 3.0.19 and older cannot be read afterwards | `OmiUpdateCard.swift` | | built, tested without an Omi; stays off his phone until one real Omi was updated | On the card, then a dialog whose main button keeps them. From 3.0.22 on the ring survives the update, and a whole copy must have ended on that link before it starts (never "nothing left on it": custody firmware records while held) | |
| C47 | Shows upload progress and restart, and cannot be dismissed while running | `OmiUpdateCard.swift`, `Life/Pendant/OmiFirmwareUpdater.swift` | | built, tested without an Omi; stays off his phone until one real Omi was updated | Nordic `mcumgr-ble`, inside the foreground service; the page shows nothing else meanwhile | |
| C48 | Says installed only after reading the new version back. Offers one more try | same | | built, tested without an Omi; stays off his phone until one real Omi was updated | Same; the tries are kept over a restart of the app | |
| C49 | Sync holds off during the update and resumes after | `DrainCoordinator.swift` (`holdForFirmwareUpdate`) | | built, tested without an Omi; stays off his phone until one real Omi was updated | No hold to keep: the one loop that copies also runs the update | |

## 5. Upload, sync and backup

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C50 | Saved audio reaches the computer by itself, resumes, never twice | `Kit/Upload/{Uploader,Driver}.swift` | `PUT .../speech/{firstPage}`, `/timeline`, or `PUT .../pages/{firstPage}` | present (`pendant/Uploader.kt`) | `Uploader.kt` | |
| C51 | Works away from home with no setup, over the encrypted Mac link | `Kit/MacLink` | all | present (`maclink/MacLink.kt`) | `computer.iroh:iroh-android` | |
| C52 | New transcripts and edits show up without a refresh | `SyncStore.swift` | `GET /changes` long poll | missing | Long poll in front, push behind | S2 |
| C53 | Uploads when the network returns, on opening, and in the background | `SyncStore.swift`, `Kit/BackgroundWork/BackgroundBudget.swift` | | present (`pendant/UploadWorker.kt`, `pendant/SyncSwitch.kt`) | Network callback, WorkManager as a safety net | |
| C54 | Edits made offline are kept and sent later | `Kit/Library`, `SyncStore.swift` | several | missing | Room or file outbox | |
| C55 | Says once when the computer stopped answering for 2 min, and once when it is back | `Kit/ServerAPI/MacReach.swift` | | present (`connection/ComputerReach.kt`, `connection/SystemComputerNotice.kt`) | Notification from the service | |
| C56 | Pairing removed on the computer: says to pair again | `SyncStore.swift` | 401 | present (`thread/ThreadScreen.kt`, `connection/ConnectionCheck.kt`, `pendant/Uploader.kt`) | Same | |
| C57 | A request begun under an old pairing never finishes under a new one; audio still waiting goes to the computer paired now | `Kit/ServerAPI` fence, `PairingFenceTests` | | present (`pendant/Uploader.kt`) | Same | |
| C58 | Raw backup on Wi-Fi or power, with "Back up now" | `Kit/Upload/Uploader+Backup.swift` | `PUT /backup/packs`, `/backup/source-db` | partial: raw pages are the full copy; no backup state or "Back up now" on screen | Show the state. No second copy needed | S3 |
| C59 | Playing a recording aloud is not transcribed again by the pendant | `Kit/AudioPipeline/PlaybackQuiet.swift` | `POST /quiet-ranges` | missing | From the media player's state | |
| C60 | Phone dictation keeps the pendant's copy out of memory | `Life/Dictation`, `Kit/FieldDictation` | `POST /quiet-ranges` | open #5065 | Needs phone dictation (inventory A) | **S4** |

## 6. Owner voice

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C61 | Reads a short phrase into the phone to set up the voice, 20 s at most | `Life/HeyLife/HeyLifeFlow.swift`, `HeyLifePage.swift` | `GET` and `POST /owner-voice` | missing | `RECORD_AUDIO`, `AudioRecord` | |
| C62 | Reads it into the pendant instead, with a prompt when it is ready | `Life/HeyLife/HeyLifeFlow.swift`, `Life/Pendant/PendantExercise.swift`, `Kit/AudioPipeline/PendantVoiceSample.swift` | same | missing | Same, from stored pages | |
| C63 | Plays the sample back, record again, "Is that just you?", save | `Life/HeyLife/HeyLifeFlow.swift`, `HeyLifePage.swift` | same | missing | Media player | |
| C64 | Saving also turns on instant Hey Life feedback | `Life/HeyLife/HeyLifeFlow.swift`, `HeyLifePage.swift` | `change_setting` `voice.heyLife` | missing | Same | |
| C65 | "Hey Life" three times as training samples | `Life/HeyLife/HeyLifeFlow.swift`, `HeyLifePage.swift` | `GET` and `POST /owner-voice/wake-seeds` | missing | Same recorder | |
| C66 | Confirm up to 8 clips: Me, Not me, Skip, with words highlighted as they play | `OwnerVoiceClipsSheet.swift`, `Kit/ServerAPI/OwnerVoiceTeaching.swift` | `/owner-voice/candidates`, `/confirm`, `/clip` | partial: hear a clip, Yes or No; no Skip, no words highlighted | Sheet with a timed text player | |
| C67 | Voice recognition page: does Life know my voice, clips, record more | `Areas/VoiceRecognitionPage.swift` | same | partial: says whether Life knows the voice, with clips; no record more, no voice ring | Settings screen | |
| C68 | "That was me" on a spoken ask refused for its voice | `OwnerVoiceConfirmControl.swift`, `Kit/ServerAPI/OwnerVoiceRecovery.swift` | same, `exact: true` | missing | Inline in the thread | |
| C69 | Says why voice setup is unavailable and what to do | `Life/HeyLife/HeyLifeFlow.swift`, `HeyLifePage.swift` | `GET /owner-voice` | partial: said on the Voice recognition page only; no voice setup on this phone | Same words | |
| C70 | Checks the setup live: "Try saying Hey Life", then "Heard" | `Life/HeyLife/HeyLifeFlow.swift`, `HeyLifePage.swift` | | missing | Needs C72 | |

## 7. Hey Life

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C71 | "Hey Life" works at all, by the slower recording path | server | pages | present (`pendant/Uploader.kt`, minutes late) | Nothing to build | |
| C72 | Hears "Hey Life" on the phone within seconds, locked or not | `Life/Pendant/HeyLifeDetector.swift`, `Kit/AudioPipeline/HeyLifeWakeGate.swift` | `GET /wake-model` | missing | ONNX Runtime on CPU in the foreground service | |
| C73 | A new wake model or threshold arrives by itself | `HeyLifeDetector.swift` | `GET /wake-model`, ETag | missing | Same | |
| C74 | A sound at the wake, at sending and at the answer. A light tap instead when the thread is open | `Life/Pendant/IncidentNotifier.swift` (`HeyLifeCue`), `Life/Sounds/*.caf` | | missing | Convert `.caf` to `.ogg`, `SoundPool`, `HapticFeedbackConstants` | |
| C75 | Shows "Listening" at once, in the app and outside it | `Kit/LifeThreadState/Thread/HeyLifeAsks.swift`, `Kit/Glance/HeyLifeOutside.swift` | `POST .../wakes` | missing | Bubble, plus a Live Update notification | S5, S6 |
| C76 | The meter moves with the voice | `Kit/HeyLife/HeyLifeVoice.swift` | | missing | Compose, Silero through ONNX | |
| C77 | Words appear while still speaking | `Kit/AudioPipeline/HeyLifeLiveWords.swift` | `POST /dictation/hey-life` | missing | Ogg Opus from kept packets, no re-encode | |
| C78 | Stops listening by itself 1.2 s after the voice ends | `Kit/Glance/HeyLifeSpeechEnd.swift` | `POST .../wakes/speech-end` | missing | Exact port | S6 |
| C79 | Stops early when the owner turns to talk about something else | `Kit/HeyLife/HeyLifeRequestEnd.swift` | `read_hey_life_request_end` | missing | Exact port | |
| C80 | "Send" on the live words sends them now | `HeyLifeAsks.swift`, `LifeThread.sendHeyLifeWords` | `ask_life` | missing | Button | |
| C81 | Sends by itself when the voice is surely the owner's | `Kit/HeyLife/HeyLifeRun.swift` | `POST /dictation/hey-life/verified` | missing | Exact port; the phone waits 12 s for the check. In doubt it sends nothing | |
| C82 | Speaking on becomes a follow-up, no second "Hey Life" | `HeyLifeAsks.swift` | `ask_life` | missing | Exact port | |
| C83 | × cancels, or drops only what came after the sent request | `HeyLifeAsks.swift` (`HeyLifeCancel`) | cancel through the thread | missing | Button | |
| C84 | Says why no answer is coming (offline, pendant dropped, computer silent, transcription off) | `Kit/Glance/HeyLife.swift` (`HeyLifeEnd`) | | missing | Same words and buttons | |
| C85 | Listens 120 s at most. Says after 3 min that nothing came back | `Kit/Glance/HeyLife.swift` | | missing | Exact port | |
| C86 | Never fires during a dictation or a recording played aloud | `HeyLifeDetector.swift` (`setIsQuiet`) | | missing | Needs C59, C60 | |
| C87 | The Hey Life row says what stops it now, and leads to that step | `Life/Pendant/PendantScreen.swift`, `Kit/LifeReadState/HeyLifeSetup.swift` | `read_hey_life_readiness` | missing | Card | |
| C88 | Turn Hey Life on or off | `PendantPage.swift` | `change_setting` `voice.heyLife` | present (`settings/PendantPages.kt`) | Settings row | |
| C159 | Hey Life is set up in one place, from setup, the Pendant screen or Settings: it opens at the one thing missing | `Life/HeyLife/HeyLifePage.swift`, `Kit/LifeReadState/HeyLifeSetup.swift` | `GET /owner-voice`, `read_hey_life_readiness` | missing | One page and one setup step over the same facts | S5 |
| C160 | "Still listening" shows on the working line while a follow-up is taken | `Life/Thread/WorkingLine.swift` | | missing | On the thread’s working line | |

## 8. Local alerts

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C89 | Recording stopped by itself | `Kit/Incidents/IncidentReducer.swift`, `Life/Pendant/IncidentNotifier.swift` | | present (`pendant/PendantAlerts.kt`): for a Limitless Pendant, not yet run on one | "Pendant" channel | |
| C90 | A pause or resume did not work | same | | present (`pendant/PendantAlerts.kt`): for a Limitless Pendant, not yet run on one | same | |
| C91 | The phone could not save audio | same | | present (`pendant/PendantAlerts.kt`) | same, high importance | |
| C92 | Audio needs a decision, cleared once decided | same | | not needed: Android never opens a page, so no audio waits on a decision (#4960) | same | |
| C93 | Pendant storage nearly full, at a chosen level | same | | present (`pendant/PendantAlerts.kt`, level picked in `settings/PendantPages.kt`) | same | |
| C94 | Phone storage low | same | | present (`pendant/PendantAlerts.kt`) | same | |
| C95 | No contact for a day | same | | present (`pendant/PendantAlerts.kt`) | WorkManager or an inexact alarm, survives a reboot | |
| C96 | Pendant battery low, at a chosen level, once per discharge | same | | present (`pendant/PendantAlerts.kt`, level picked in `settings/PendantPages.kt`) | same channel | |
| C97 | Paused or resumed on the pendant itself, never for changes made in the app | `Kit/Incidents/PendantChanges.swift` | | present (`pendant/PendantAlerts.kt`): for a Limitless Pendant, not yet run on one | same | |
| C98 | Disconnected for 10 min, and back, with how much is left to copy | same | | present (`pendant/PendantAlerts.kt`) | same | |
| C99 | Alerts clear themselves once fixed, and open the Pendant screen | `IncidentNotifier.swift`, `Wire/NotificationRoute.swift` | | present (`pendant/SystemPendantNotices.kt`) | `pendantPage` in `SystemPendantNotices.kt` | |

## 9. Push notifications

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C100 | Asks to allow notifications at the right moment | `Permissions.swift` | | built | Setup asks (`NotificationsStep`), one channel per kind. The push token exists only after his yes | |
| C101 | A push arrives with the app closed | `SyncStore.swift` (`uploadPushToken`) | `PUT /notifications/push-token` | built | `push/PushService.kt`: FCM data message, ids only. Needs Google Play services; without, the service reads every few minutes | **S2** |
| C102 | A new card shows its real title, question or draft, read from the computer | `apps/ios/NotificationService`, `Wire/OwnerRequestNotification.swift` | `read_pending_owner_requests` | built | `push/PushWake.kt` reads his thread over the Mac link, then `cards/SystemCardNotices.kt` | S2, S7 |
| C103 | Falls back to safe generic words if the computer does not answer in time | `NotificationService` | | built | After 8 s, the iPhone's fixed words (`push/StandIns.kt`), replaced in silence by the later read | S7 |
| C104 | Send, straight from the notification, only the version it showed | `OwnerRequestNotification.swift` (`bound`) | `answer_request_for_owner` | built | `cards/CardTap.kt`: the card is read again, only the version shown goes. Not with files or while the words do not fit: the card opens | |
| C105 | Reply in own words | same (`replyAction`) | same | built | `RemoteInput`, authentication required. When three buttons leave no room, on the card | |
| C106 | Later | same (`laterAction`) | same | built | Action, with the phone locked too, as on the iPhone | |
| C107 | The card's own answers as buttons, the main one first | same (`actions`) | same | partial: 3 of 4 | Android shows three buttons at most: the card's own first, then Later. The rest on the card | |
| C108 | No Later on "who is this?", no Reply on a sign-in | same (categories) | same | built | `CardNotification.actions` | |
| C109 | Expanded view of the draft, mail, QR or payment | `apps/ios/NotificationContent` | same | partial: words | `BigTextStyle`: a draft or mail whole, a question with what he needs in hand. No picture or QR yet | |
| C110 | A notification leaves once its card is answered anywhere | `NotificationRoute.swift` (`removed`) | `requestsForOwner.removed` | built | `requestsForOwner.removed` by push id, and each read of the thread | S2 |
| C111 | The result of an action replaces the notification quietly | `IncidentNotifier.swift` | | built | Same tag, quiet channel | |
| C112 | "Life heard you", replaced by the answer or the reason it failed | `Wire/ThreadNotification.swift` | `read_life_conversation` by `pushId` | built | By push (`push/PushWake.kt`), gone as its answer comes. One id per exchange | S2 |
| C113 | Reply to, or stop, an ask from its notification | same | `ask_life`, stop | partial: reply | `RemoteInput`; the app opens and sends the words. Stop comes with "Life heard you" | |
| C114 | An appointment Life added: open it, or remove it | `Wire/Appointment.swift` (`CalendarNotification`) | `read_life_calendar_appointment`, `remove_or_restore_life_appointment` | missing | Actions, calendar intent. #5127 (open) shows generic words only | S2 |
| C115 | An exact alert matched, opening that message | `NotificationRoute.swift` | `fetch` | missing | Deep link to the message. #5127 (open) shows generic words only | S2 |
| C116 | An update is ready for the computer | same | | missing | Deep link to Updates. #5127 (open) shows generic words only; the page is #5028 | S2 |
| C117 | "Your Pendant has audio waiting to sync" | same (`voice.waiting`) | | built | Its fixed words; a tap opens the app, which syncs | **S8** |
| C118 | Quiet, normal and urgent levels are kept, urgent ones through Do Not Disturb if allowed | `apps/push-relay/apns-request.ts` | | built | Three channels, by Life's `pushLevel`. Bypassing DND is the user's channel setting. A stand-in rings on its push's level too | S2 |
| C119 | App icon badge follows the open cards | `NotificationService` | `read_pending_owner_requests` | built | Launcher dot, Android's own: it follows the notifications. No number | |
| C120 | No notification for what is already on screen | `IncidentNotifier.swift` | | built | The thread in front reads again on a push and tells it itself | |
| C121 | Cards of one matter stack together | `OwnerRequestNotification.swift` (`thread`) | | built | One notification group per matter | |
| C122 | Notifications of another pairing can do nothing | same (`PairingStamp`) | | built | The pairing's id in each button, its stamp in each link; a new pairing takes them down | |
| C123 | The owner's chosen wording for notifications | `Areas/NotificationWordingPage.swift`, `NotificationService` | `read_settings` | partial: Settings edits the wording; no Android notification uses it | Same settings | |
| C161 | A reminder notifies at its time, with Done and Later, without opening the app (#4952) | `Life/Pendant/IncidentNotifier.swift`, `Kit/LifeThreadState/Thread/ReminderRinger.swift` | `ask_life` (`reminder`) | present #5056: minutes late until push (#5127) | Notification actions | S2 |
| C162 | Reminders show in the thread: Done, Later that asks when, Change, Stop, Undo (#5039) | `Life/Thread/ReminderRows.swift`, `ReminderChanges.swift` | `ask_life` (`reminder`) | partial: #5056 landed; Done and Later only; no choice of when, Change, Stop or Undo | Rows in the thread | |
| C163 | The phone rings reminders by itself, with the computer off or out of reach, and keeps Done and Later until Life has them (#5138) | `Kit/LifeThreadState/Thread/ReminderRinger.swift`, `Wire/PhoneRings.swift` | `ask_life` (`ringing`) | missing | `AlarmManager` exact alarms set from Life’s plan, set again after a reboot | |
| C164 | A reminder can ring as a real alarm, through silent mode and Focus, with Done and Later (#5195) | `Life/Pendant/ReminderAlarms.swift` | `ask_life` (`ringing`) | missing | `setAlarmClock` and a full-screen intent | |
| C165 | A notification about one person shows that person’s picture (#5016) | `Wire/NotificationFace.swift`, `NotificationService/NotificationService.swift` | `read_people_and_organization_pictures` | missing | `setLargeIcon` or `MessagingStyle` | |
| C166 | Allowing notifications in setup sends one real one, so he sees they arrive (#5203) | `Life/Connector/LifeStore+FirstNotification.swift` | `POST /notifications-test` | missing | Needs push (C101) | S2 |
| C167 | Something Life needs breaking sends one notification, and one line stays at the top of the chat until it works (#4994) | `Kit/LifeNavigation/Navigation/SetupLine.swift`, `Life/Root/SetupLineView.swift` | | partial: the line (`thread/ThreadRoute.kt`); no notification | Notification by push (C101) | S2 |

## 10. Live Activity and Dynamic Island

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C124 | One live view of the newest ask, listening to answered, on the Lock Screen | `Life/LiveActivity/LifeActivityHost.swift`, `HeyLifeLiveActivity.swift` | `POST /notifications/live-activity` (Life's own) | missing | Ongoing notification, promoted Live Update on Android 16 and later, plain ongoing on 13 to 15 | **S5** |
| C125 | The same for a typed ask, and "waiting" while offline | `AskedLiveActivity.swift`, `Kit/Glance/AskedOutside.swift` | same | missing | same | S5 |
| C126 | A send slower than 3 s shows sending, sent or why it failed | `SendLiveActivity.swift` | | missing | same, local | |
| C127 | Agents at work with their step and progress | `Widgets/LifeActivityWidget.swift`, `Kit/Glance/LifeActivityPresentation.swift` | same | missing | `ProgressStyle` | S5 |
| C128 | Starts and moves on by push with the app closed | `LifeActivityHost.swift` | `PUT /notifications/live-activity-token` | missing | Same FCM token, no second token kind | S5 |
| C129 | A short state always visible while using other apps (Dynamic Island) | `Widgets/LifeActivityWidget.swift` | | missing | Status bar chip on Android 16 and later. None on 13 to 15 | |
| C130 | Says when it went stale, ends on time, and a dismissed one stays gone | `Kit/Glance/{HeyLifeOutside,LifeActivityState}.swift` | | missing | `setTimeoutAfter`, delete intent | |
| C131 | A tap opens that exact answer | `Kit/Glance/HeyLife.swift` (`link`) | | missing | `life://open?screen=entry/<id>` already opens that answer (`shell/LinkAction.kt`) | |

## 11. Widgets, controls, share and assistant

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C132 | Home screen widget: recording state, how fresh, battery | `Widgets/RecordingWidget.swift`, `Kit/Glance/RecordingGlance.swift` | | present (`pendant/PendantWidget.kt`, `pendant/PendantGlance.kt`) | `pendant/PendantWidget`: in sync or not, how fresh, battery. Whether it records waits for a pendant that says so (Limitless) | |
| C133 | Lock screen widgets | same | | partial: only where Android has lock screen widgets; the service notification says no state | The same widget is offered where Android has lock screen widgets (by device and version). Elsewhere the service notification covers it | |
| C134 | Pause or resume from the control centre without opening the app | `Widgets/RecordingControl.swift` | | missing | Quick Settings tile | |
| C135 | Same from a hardware button | same (Action button) | | missing | No common Android button. Tile, app shortcut or the maker's own key setting | |
| C136 | Shortcuts and automations: status, sync, pause, resume | `Life/Intents/PendantIntents.swift` | | partial: sync and status; no pause or resume | `shell/Shortcuts`, on the app’s icon held: sync and status. Pause and resume are on the Pendant page (#4964), not on the icon. No intent for other apps: none must be able to stop his recording | |
| C137 | The same by voice | same | | not needed: Android’s assistant is closed to Life for now (see iOS only) | The app's icon held offers the same (C136) | |
| C138 | Ask Life by voice through the assistant, and hear the answer | `Life/Siri/SiriIntents.swift`, `AskLifeShortcut.swift` | `ask_life` | not needed: Android’s assistant is closed to Life for now; "Ask Life" is on the app’s icon | Ask Life on the app's icon opens the field with the keyboard: `shell/Shortcuts` | S9 |
| C139 | "Remember that" and "Remind me", with a confirmation | same | `save_owner_words_to_memory`, `change_todo_item` | not needed: Android’s assistant is closed to Life for now (see iOS only) | Said to Life in his thread | S9 |
| C140 | Show or open a person from the assistant | `Life/Siri/LifePersonEntity.swift` | `read_people_and_organizations` | not needed: Android’s assistant is closed to Life for now (see iOS only) | People, in the app | |
| C141 | Turn assistant access off, and nothing runs while locked | `SiriIntents.swift` | `phone.siri` | not needed: no assistant reaches Life, so nothing to turn off | Nothing to turn off while no assistant reaches Life | S9 |
| C142 | Share text, links, photos, videos and files into Life's composer. Nothing is sent | `Share/ShareRun.swift`, `Kit/Sharing` (`SharedInbox`) | | present (`share/SharedInbox.kt`, `files/FileIntake.kt`, `shell/Shortcuts.kt`) | `App.share`, `share/SharedInbox`, `files/FileIntake`; Ask Life in the share sheet's top row (`shell/Shortcuts`) | |
| C143 | Says which shared items it cannot take and why, and can cancel | same | | present (`files/FileIntake.kt`) | `files/FileIntake`: each one and why; Cancel while it copies | |
| C168 | Life on the home screen, three sizes: what waits on him or what comes next (#5072) | `Widgets/HomeWidget.swift`, `Wire/HomeGlance.swift` | | missing | An app widget drawn from what the app last read | |
| C169 | One tap opens Life from the Lock Screen, Control Center or the Action button (#4976) | `Widgets/OpenLife.swift` | | missing | Quick Settings tile and lock screen widget | |
| C170 | One tap opens Life already listening, from the same places (#4976) | `Widgets/OpenLife.swift` | | missing | Tile and shortcut to a `talk` link; needs dictation (#5065) | |

## 12. Watch

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C144 | Watch app: status, battery, sound line, how fresh | `Watch/App`, `Life/Pendant/WatchRelay.swift` | | missing | Wear OS app, Data Layer | |
| C145 | Pause or resume from the watch, with a tap for done or failed, never queued | `Watch/App`, `WatchRelay.swift` | | missing | `MessageClient` | |
| C146 | Watch face complications, one with a button | `Watch/Widgets` | | missing | Complication data source | |
| C147 | The result of a tap shows on the watch face for a minute | `Watch/Shared` | | missing | Complication and Tile | |
| C148 | Answer Send, Reply or Later from the watch | categories in `OwnerRequestNotification.swift` | `answer_request_for_owner` | missing | Waits for the Wear app: a card's notification stays off a watch, which could pass by Google (`setLocalOnly`) | |

## 13. Health, location, Focus, calls and diagnostics

| Id | Feature | iOS source | Calls | Now | Android way | iPhone assumption |
| --- | --- | --- | --- | --- | --- | --- |
| C149 | Sleep and workouts reach Life hourly, asked only in Settings | `Life/Health/AppleHealthReader.swift`, `Kit/ServerAPI/AppleHealthMeasurement.swift` | `POST /apple-health` | missing | Health Connect, read only | **S10** |
| C150 | Where the owner was: a fix every 5 min, and visits | `Life/Pendant/LocationRecorder.swift` | `POST /location-history` | present in code | `location/LocationRecorder.kt`: Android's own location service, a fix every 5 min while sync runs, asked once a pendant is paired; none while a Limitless Pendant is paused; what waits goes as location ends. No visits on Android: the server finds the stays in the fixes. Never run on a phone yet | S11 |
| C151 | Place names for those fixes | same | same | left out on purpose | Left blank: `Geocoder` would send each place to Google (decided 23 Dec) | |
| C152 | Location off when paused or not allowed, with a way to Settings | `Permissions.swift` | | present in code | Off when not allowed, or allowed approximately, or a Limitless Pendant is paused (an Omi can't be); its row in Settings, Permissions, opens Android's. Never run on a phone yet | |
| C153 | Life holds ordinary interruptions while the owner is in Focus | `Life/Health/HealthReporter.swift` | `POST /health/heartbeat` `focus` | missing | `getCurrentInterruptionFilter()` | S12 |
| C154 | Life knows the owner is on a call | same | same, `onCall` | missing | `AudioManager.getMode()`, no phone permission | |
| C155 | Life can explain missing speech: battery, storage, backlog, failing uploads | `Kit/Health/Heartbeat.swift` | same | missing | Same heartbeat, 6 h at most plus changes | S12 |
| C156 | Crashes and errors are reported by themselves, never with content | `HealthReporter.swift`, `Kit/Health` | `POST /diagnostics`, `/events` | missing | `ApplicationExitInfo`, an uncaught handler | S12 |
| C157 | Sounds and taps confirm key actions across the app | `Haptics` calls in `Life/` | | partial: taps on pairing and toasts only, no sounds | `HapticFeedbackConstants` | |

## iOS only

Only the assistant rows (C137 to C141) are marked `not needed`. These differ in shape:

- **Dynamic Island (C129):** Android 13 to 15 has no equivalent of the always-visible chip. The Lock Screen part stays.
- **Action button (C135):** no common hardware button to register for.
- **Fourth notification button (C107)** and **badge number (C119):** limited by the platform's template and the launcher.
- **Apple Watch:** a Wear OS app is the counterpart. An Apple Watch cannot pair with an Android phone.
- **Siri (C137 to C141):** the assistant is closed to Life for now. By [Android's own page](https://developer.android.com/ai/appfunctions)
  (updated 9 Dec 2026), App Functions are an experimental preview, on Android 16 or higher. Gemini calls an app's functions only
  once the app is registered in Google Connected Console, through a developer preview, with its bundle uploaded to a testing
  track; until it is published only that app's testers can use it. Any other caller needs a privileged permission. Life is
  installed by hand, and Gemini would be a new third party that reads his asks. Look again when that preview opens.

## Server work

| Id | What assumes an iPhone | Where | What Android needs |
| --- | --- | --- | --- |
| S1 | Done on main: Limitless pages are decoded and transcribed like an Omi’s (#4749) | `apps/voice-server/src/thin-phone/{limitless-page,page-labels}.ts`, `PROCESSED_CODECS` | Nothing |
| **S2** | Tokens must be hex (`^[0-9a-f]{16,512}$`). Topic, hosts, JWT and errors are Apple's. FCM tokens do not fit | `apps/push-relay/{apns-request,relay,push}.ts`, `WIRE.md`, `apps/voice-server/src/push/`, `store/push-tokens.ts` | A platform on each token, and an FCM sender beside APNs |
| S3 | Backup packs are Kit's own files | `/backup/packs`, `/backup/source-db` | Nothing if raw pages stay the full copy. Confirm restore |
| **S4** | "Android gets no phone dictation for now" is a recorded decision | `docs/voice/decisions.md`, `apps/voice-server/AGENTS.md` | Superseded by full parity: update both docs with the change |
| **S5** | Live Activity is ActivityKit's: own token kinds, `content-state`, dates counted from 2001, 4 KB | `apps/voice-server/src/push/{hey-life,life}-activity.ts`, `apps/server/src/agent-service/main-session/live-activities.ts`, `packages/voice-db` | The same state over FCM. It is the one push that carries words, so it needs its own privacy line |
| S6 | Wakes, speech-end and presses take any source id and close a block when a fragment reaches them. A page source gets its fragments from the server's label and cut pass, so each ask also waits for upload plus that pass | `routes/timeline.ts`, `cut/cutter.ts`, `thin-phone/page-processing.ts` | Measure wake to words on a page source. Its cut holds back the newest 3 s (`MARGIN_MS`), which a speech-end may need to override |
| S7 | Generic alert words live in the Apple payload, and `mutable-content` triggers the rewrite | `apns-request.ts`, `fixtures/wire/apns-payloads.json` | Kind and id only. The app holds the generic words |
| **S8** | `askForUploads` looks at the iPhone's sources only | `apps/voice-server/src/reads/latency.ts` | Judge a page source by its last upload, not by the server's own cursor |
| S9 | Asks through the assistant are described to the model as "through Siri on his iPhone" | `apps/server/src/agent-service/main-session/main-session-prompt.ts` | Name the real assistant |
| **S10** | Route, table and words say Apple Health | `/apple-health`, `packages/voice-db`, `apps/server/src/host/status/source-nodes.ts` | A source on each measurement. A stored-data change, so it follows the migration flow |
| S11 | Visits are described as iOS's own | `phone/location.ts`, `routes/places.ts` | The server already infers stays from fixes. Check that is enough |
| S12 | Heartbeats name builds as iPhone's. `owner-state.ts` reasons about iOS Focus | `store/heartbeats.ts`, `shared/device-reports.ts`, `apps/server/src/host/owner-requests/owner-state.ts` | Check two phones do not override each other's state |

Text shown to the owner also says "iPhone" in several places, for example `activity-words.ts`, `unlock-host-ask.ts` and
`face-id-check.ts`.

**Privacy.** FCM makes Google a new third party. It needs the owner's yes and a line in `SECURITY.md`, "What leaves the
Mac". S5 needs a separate answer, because the Live Activity exception covers Apple and the relay only.

## Logic to port exactly

Never re-derive these. Port the code and its cases together, reading the same fixtures.

| What | Swift source (`Kit/`) | Tests and fixtures that specify it |
| --- | --- | --- |
| **Custody.** Free only the unbroken run that is on disk, a recorded gap, or held whole. Never across a hole. Never from an old flash life. Fence every wait by connection and drain | `SourceStore/{PageSink,SourceStore}`, `Capture/DrainCoordinator*`, `OmiWindow` | `CaptureTests/{DrainTests,OmiDrainTests,DrainBackpressureTests,DrainResumeTimeoutTests}`, `SourceStoreTests/{SourceStoreTests,CrashDurabilityTests}` |
| **Commands that must stay impossible to send.** Limitless: factory reset, clear storage, unpair, server key. Omi: CLEAR `0x13` | `PendantProtocol/{Command,Omi}` | `PendantProtocolTests/{CodecTests,OmiTests}` |
| **Limitless protocol.** Protobuf, fragments, pages, Opus field 4 before field 5, encrypted field 13 never freed | `PendantProtocol/{Wire,Fragment,Message}` | `CodecTests`, `apps/ios/Kit/Tests/PendantProtocolTests/Fixtures/omi/*.json` |
| **Omi ring.** 444-byte records, big-endian numbers, little-endian clock, ring id, status 11 | `PendantProtocol/Omi` | `OmiTests`, `fixtures/wire/omi-ring.json`, `fixtures/pages/omi.bin` |
| **Omi live.** Caught up and ACKs settled before `CUSTODY_ENABLE`. Below 3.0.23, saved before heard | `Capture/DrainCoordinator+OmiLive` | `OmiDrainTests`, `UploadTests/OmiReconnectTests` |
| **Recording control and presses** | `Capture/{RecordingControl,PressClock}` | `RecordingControlTests`, `PressClockTests` |
| **Firmware rules.** Which versions, the pinned image, one retry | `PendantProtocol/OmiFirmwareUpdate` | `OmiFirmwareUpdateTests` |
| **Uploads** | `Upload/{Uploader,Driver}` | `UploadTests/{UploadTests,WakeUploadTests,PairingFenceTests,PageProcessingParityTests}`, `fixtures/wire/{page-batch,ingest-state,speech-put}.json`, `fixtures/pages/expected.json` |
| **Wake detection.** Private ONNX from the computer, 16 kHz mono, 1,280-sample frames, CPU, threshold 0.94 (0.5 to 0.99), 2 s refractory, 1.5 s span, SHA-256 checked, late pages dropped | `Life/Pendant/HeyLifeDetector.swift`, `AudioPipeline/HeyLifeWakeGate` | **No detector parity test.** Make one: same clip, same scores on both phones |
| **Voice check.** Silero, 0.5 per frame, 100 ms frames | `HeyLife/HeyLifeVoice`, `AudioPipeline/SileroDetector` | `HeyLifeTests/HeyLifeVoiceTests` |
| **Where a request ends** | `Glance/HeyLifeSpeechEnd`, `HeyLife/{HeyLifeRun,HeyLifeRequestEnd}` | `HeyLifeRunTests`, `LifeConnectorTests/{HeyLifeSpeechEndTests,HeyLifeTurnRecordTests}` |
| **Kept audio and live words** | `AudioPipeline/HeyLifeLiveWords` | `HeyLifeLiveWordsTests`, `fixtures/wire/hey-life-verified.json` |
| **Ask state.** One reducer, matched by wake and span, never by text | `LifeThreadState/Thread/HeyLifeAsks` | `LifeConnectorTests/{HeyLifeAsksTests,HeyLifeSurfacesTests}` |
| **Ask id.** SHA-256 of `hey-life:<ms>`, shaped as a UUID | `Glance/HeyLife` (`HeyLifeState.id`) | `LifeActivityPushContractTests` |
| **Outside Life** | `Glance/{HeyLifeOutside,AskedOutside,LifeActivityState}` | `HeyLifeOutsideTests`, `LifeActivityTests` |
| **Alerts, once each** | `Incidents/{IncidentReducer,PendantChanges}`, `ServerAPI/MacReach` | `IncidentsTests/*`, `UploadTests/MacReachTests` |
| **Which buttons a card may show** | `Wire/{OwnerRequestNotification,ThreadNotification,NotificationRoute}` | `LifeConnectorTests/{OwnerRequestNotificationTests,OwnerRequestNotificationPairingTests,NotificationRouteTests,DraftReadyNotificationTests}`, `fixtures/wire/apns-payloads.json` |
| **Shared items** | `Sharing` (`SharedInbox`) | `SharingTests/SharedInboxTests` |

`docs/voice/hey-life.md` is the entry page for the Hey Life rules. `UNVERIFIED` comments in `PendantProtocol` are open
questions on iPhone too: carry them over, never settle them by guessing.

## Needs real hardware

- **Limitless Pendant:** bonding, drain, free, pages pushed with the screen off, pause and resume, light, press.
- **Omi:** live streaming on custody firmware and before it, ring clear while connected, press, charging, light.
- **Omi update:** every step, on a spare unit. There is no way back once it restarts.
- **Android phones:** a night locked in a pocket on a Pixel and a Samsung at least, for the service, live Bluetooth and
  wake detection. Emulators prove none of this.
- **Hey Life:** false wakes, missed wakes, wake to words, and battery cost per day.
- **FCM:** delivery in deep sleep and in battery saver.
- **Wear OS watch, Health Connect with real data, and location while moving.**

An emulator is enough for reducers, notifications and actions, the share target, widgets, the tile and most screens.

## Order to build

The Mac link (C51) is on main. Check the open PRs named in the rows before starting any of these.

1. **One lasting service:** reliable Omi drain, status, conditions and local alerts (C14, C21, C28 to C34, C89 to C99).
2. **Push and its actions (C100 to C123),** once the owner says yes to FCM. Start with the server's token and sender.
3. **Limitless pairing (C02),** and a first run of its capture and pause (C15, C16, C32) on hardware.
4. **Omi live and presses (C24 to C27).** Hey Life needs the live audio.
5. **Owner voice (C61 to C70),** then **Hey Life:** detection, listening, live words, Send, and automatic send last.
6. **The live notification (C124 to C131).**
7. **Share, tile, widget, shortcuts and assistant (C132 to C143).** Independent, so they can run alongside 4 to 8.
8. **Location, health, Focus and heartbeat (C149 to C156).** Also independent.
9. **Replace sheet, light guide and Omi update (C07 to C13, C37, C44 to C49).**
10. **Wear OS (C144 to C148).**

## Riskiest items

1. **Freeing audio that is not saved.** Permanent loss. The Limitless port is new code on the only copy.
2. **Hey Life with the phone locked.** It needs an unbroken Bluetooth stream and ONNX in the background, against each
   maker's battery limits.
3. **Automatic send.** A port that is slightly wrong sends someone else's words. In doubt, send nothing.
4. **Push.** It needs the owner's yes, a Firebase project, and changes in the relay, voice server and privacy docs.
5. **Omi update.** Can lose recordings or leave a dead device.
6. **Speed on a page source (S6).** The iPhone cuts its own speech. Android waits for the server to do it.
7. **The assistant (C137 to C141).** The Android side may not be open to Life.
