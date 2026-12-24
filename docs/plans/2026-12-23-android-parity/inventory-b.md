# Android parity, inventory B: setup, pairing, Settings and the computer

Read from the code on 23 Dec 2026 at `7f4167f8c4` (first read at `ea31a17629`). Nothing was built or run. One row is one behaviour a person would notice.

**238 features: 119 present, 27 partial, 42 missing, 33 in an open PR, 17 not needed.** Rows of PRs that landed up to 24 December, 00:30, are marked from the PR, not read again.

- iOS source paths are under `apps/ios`; `Kit/` stands for `Kit/Sources/`, `LifeWire/` for `LifeWire/Sources/LifeWire/`.
- Fixtures are under `fixtures/wire/life/`, unless named in full. "Phone claim" means the server answers only the owner's own phone.
- `open #N`: not on main; that open PR does it.
- Areas A (conversation, messaging) and C (pendants, Hey Life, outside the app) own what a row sends there.

## Launch and pairing

Android: `pairing/`, `maclink/`, `Pairing.kt`, `connector/LifeOAuth.kt`.

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B01 | Opening the app shows Life's mark on its canvas, then fades into the app; no fade movement with Reduce Motion | `Life/Root/LaunchSplashView.swift` | none | present: Android’s own splash, the app’s mark on the canvas colour (`res/values/themes.xml`) | SplashScreen API (`core-splashscreen`) with an exit animation | none |
| B02 | A QR code on the computer pairs both halves (Life and the voice server) in one scan | `Life/Onboarding/QRScannerView.swift`, `Life/Onboarding/OnboardingPairStage.swift`, `Kit/MacLink/PairLink.swift` | `life://pair` link; `pairing-links.json` | present: Google’s code scanner, both halves (`pairing/PairingRoute.kt`); with no Play services the page names the camera app and pasting | Decided 23 Dec 2026: no scanner of our own. It would put the camera permission on every phone, and a library in the app, for the few without Play services | none |
| B03 | The camera view opens inside the pairing step, live, with no extra tap | `Life/Onboarding/InlineScannerState.swift`, `Life/Onboarding/OnboardingPairStage.swift` | none | not needed: the scanner is Google’s own screen (decided with B02: no scanner of our own) | CameraX preview in Compose, or accept the system scanner as the Android pattern | none |
| B04 | Camera not asked yet or refused: the step says so and offers Allow camera or Open Settings | `Life/Onboarding/InlineScannerState.swift`, `Life/Onboarding/OpenAppSettings.swift` | none | not needed: the system scanner asks for no camera permission | Runtime permission + app details intent, only if CameraX is chosen | none |
| B05 | A QR that isn't Life's says "That isn't a Life pairing code" and scanning goes on | `Life/Onboarding/OnboardingPairStage.swift`, `Life/Settings/PairLinkPaste.swift` | `pairing-links.json` | present: `pairing/PairingRoute.kt` says it and scans again | Same words, reopen the scanner | none |
| B06 | Scanning the code with the phone's own camera opens Life with the pairing offered | `Life/Root/LifeApp.swift`, `Life/Onboarding/PairOtherOptionsSheet.swift` | `life://pair` deep link | present: `VIEW` intent filter, `App.openLink` | Intent filter, as today | none |
| B07 | Pasting a pairing link offers the pairing; a wrong one says "That isn't a pairing link." | `Life/Settings/PairLinkPaste.swift` | none | present: `pairing/PairingSheet.kt` (Paste the link reads the clipboard), `PairingModel.kt` | Paste button reading the clipboard on the tap | none |
| B08 | The step tells where to find the code: Life in the menu bar or taskbar, then Pair an app | `Life/Onboarding/PairOtherOptionsSheet.swift`, `Life/Onboarding/Day/PairPage.swift` | none | present: `pairing/PairingSheet.kt`, in words, no illustration | Compose illustration and text | The Mac's own pair step says "Now your iPhone", "Need the iPhone app?", TestFlight (`PairStep.swift`) |
| B09 | Nothing is paired over a link from outside the app, or over a pairing, until the owner confirms the computer’s name (a first scan is B227) | `Life/Settings/PairingCard.swift`, `Life/Onboarding/OnboardingPairStage.swift` | none | present: `pairing/PairingSheet.kt`, `Pairing.kt` (`addressWords`) | Bottom sheet or dialog | none |
| B10 | The confirmation says the link is end-to-end encrypted when it uses the Mac link | `Life/Onboarding/OnboardingPairStage.swift`, `Kit/MacLink/MacLinkAddress.swift` | `mac`, `relay` in the link | present: `pairing/PairingSheet.kt` | Same copy | none |
| B11 | Pairing over an existing pairing warns that it replaces it | `Life/Settings/PairingCard.swift` | none | present: `pairing/PairingSheet.kt` | Confirm dialog | none |
| B12 | The Mac link pairs a computer that has no public address: the phone proves the QR's secret first, then signs in | `Kit/MacLink/MacLinkURLProtocol.swift`, `Kit/MacLink/PairLink.swift` | iroh ALPN `life/pair/1`; `mac-link.ts` | present: `maclink/MacLink.kt` (`prove`, `takesThisPhone`), `pairing/PairOffer.kt` | `computer.iroh:iroh-android`, same proof bytes | `mac-link.ts` accepts any endpoint id with a valid proof; only its comments say iPhone |
| B13 | A paired phone gets the powers reserved to the owner's own phone | `Kit/LifeTransport/OAuth.swift`, `Kit/LifeTransport/Credentials.swift` | `phoneProof` at authorize; `phone` claim (`oauth.ts`, `oauth-store.ts`) | present: `connector/LifeOAuth.kt` sends `phoneProof` | Same | none; `isPhoneClient` is platform-neutral |
| B14 | Progress shows line by line: the computer accepts, then the thread is read | `Life/Connection/PairingFlowBody.swift`, `Life/Connection/ConnectionCheck.swift` | `read_life_conversation` | present: `pairing/PairOffer.kt`, `PairingSheet.kt` | Compose list with progress | none |
| B15 | A failure says why: expired link, computer did not pair this phone, token refused, phone could not keep it | `Life/Connection/ConnectionCheck.swift` | OAuth errors, 401 | present: `pairing/PairOffer.kt`, `PairingSheet.kt` | Same words, "phone" for "iPhone" | none |
| B16 | Try again keeps the half that worked and spends no second proof | `Kit/MacLink/PairLink.swift`, `Life/Settings/PairingCard.swift` | none | present: `pairing/PairOffer.kt`, `PairingSheet.kt` | Port `PairAttemptState` | none |
| B17 | A failed new pairing leaves the old one working | `Life/Settings/PairingCard.swift`, `Kit/MacLink/MacLinkURLProtocol.swift` | none | present: `pairing/PairOffer.kt`, `PairingSheet.kt` | Check first, then commit both | none |
| B18 | A haptic and an automatic move on when paired | `Life/Onboarding/Day/PairPage.swift` | none | present: `pairing/PairingSheet.kt` (confirm haptic, then on by itself) | `HapticFeedbackConstants.CONFIRM` | none |
| B19 | Pairing survives a restart and stays on this device, encrypted by the system | `Kit/MacLink/Keychain.swift`, `Kit/ServerAPI/KeptToken.swift`, `Kit/LifeTransport/Credentials.swift` | none | present: `pairing/PairingStore.kt`, `Kept.kt`, `maclink/MacLinkSecret.kt` (Keystore) | DataStore encrypted with an Android Keystore key | none |
| B20 | Notification and background processes use their own link key from the same pairing | `Kit/MacLink/MacLinkSecret.swift`, `Kit/MacLink/MacLinkURLProtocol.swift` | sibling endpoint ids in the proof (4 at most) | not needed: the Android app is one process, with one link key (`maclink/MacLink.kt`) | One process on Android: one id is enough, but keep the role hash so a second process stays possible | Server binds up to 4 ids; fewer is accepted |
| B227 | On a phone with no pairing, scanning the computer’s code connects at once, with no second yes | `Life/Onboarding/Day/PairPage.swift` | `life://pair` link | partial: Android asks “Pair this phone” after every scan | Keep the confirm for links from outside | none |

## First-run setup

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B21 | Setup is one guided flow after pairing with progress dots and Back | `Life/Onboarding/OnboardingFlowView.swift`, `Life/Onboarding/Day/DayTrack.swift` | none | present: `onboarding/SetupScreen.kt`, `Setup.kt` | Compose flow with predictive back | none |
| B22 | Only accesses still pending are asked; those already decided are skipped | `Kit/LifeOnboarding/SetupWalk.swift` | `phone.noPendant` | present: `onboarding/Setup.kt` | Same machine, Android permission states | none |
| B23 | Each access shows a preview of what it is for, Allow and Not now | `Life/Onboarding/Day/DayPhonePages.swift` | none | present: `onboarding/SetupScreen.kt`, `thread/NotificationsStep.kt` | Rationale screen, then runtime permission | none |
| B24 | A refused access offers Open Settings and notices the change on return | `Life/Onboarding/OpenAppSettings.swift`, `Life/Onboarding/Day/DayPhonePages.swift` | none | present: `onboarding/AskPermission.kt`; read again on resume (`shell/Shell.kt`) | App details intent, re-check on resume; Android gives two asks, then settings only | none |
| B25 | Allowed shows a tick, then moves on alone | `Life/Onboarding/Day/DayPhonePages.swift` | none | not needed: gone from the iPhone (#5180): a page lights and waits for Next | Compose animation | none |
| B26 | Notifications step: allow them; refused, it offers the way back through Settings | `Life/Onboarding/Day/DayPhonePages.swift` | `change_setting` | present: `thread/NotificationsStep.kt` | `POST_NOTIFICATIONS`, notification channels, Do Not Disturb access | none |
| B27 | Location step asks for While using, then Always; the half answer is accepted | `Life/Onboarding/Day/DayPhonePages.swift`, `Life/Onboarding/PhoneAccess+Onboarding.swift` | voice server location routes (area C) | present #5130 | `ACCESS_FINE_LOCATION`, then background location through settings | none |
| B28 | Microphone step | `Life/HeyLife/HeyLifeFlow.swift` | none | not needed: the iPhone has no microphone step any more (#5180); Hey Life’s own page asks (area C). Open #5065 adds one on Android | `RECORD_AUDIO` | none |
| B29 | Health step | `Life/Onboarding/Day/DayPhonePages.swift` | voice server health route (area C) | missing | Health Connect permissions | Source text says "Sleep, steps and heart, from your iPhone." (`source-nodes.ts`) |
| B30 | Pendant step: choose Omi, Limitless or none | `Life/Onboarding/Day/DayPendantPage.swift` | `phone.noPendant` | present: `pendant/PendantStep.kt` (Limitless is offered and says it can’t pair yet) | Compose choice cards | none |
| B31 | Pendant pairing inside setup: found devices, look again, not this one, waiting for the press | `Life/Onboarding/PendantPairingBox.swift` | Bluetooth (area C) | present #4974 | Companion Device Manager, or the scan list with names | none |
| B32 | Bluetooth off is said, with the way to turn it on | `Life/Onboarding/PendantPairingBox.swift` | none | present: `pendant/OmiPicker.kt` | `ACTION_REQUEST_ENABLE` | none |
| B33 | Setup explains the pendant's lights and offers its firmware update | `Life/Onboarding/Day/DayPendantPage.swift` | Omi DFU (area C) | open #5091 | Same content; Nordic DFU library | none |
| B34 | Pairing the pendant can be finished later, or skipped for good | `Life/Onboarding/Day/DayPendantPage.swift` | `phone.noPendant` | present: `onboarding/SetupRecord.kt`, `pendant/PendantStep.kt` | Same | none |
| B35 | "All set" ends the flow, invites the voice lesson and shows the pendant's last sync | `Life/Onboarding/Day/DayFinale.swift` | `read_settings` | not needed: gone from the iPhone (#5180); the day at the end replaces it (B226) | Compose; respects Remove animations | none |
| B36 | One switch in setup shares usage and error reports with Life's developer | `Life/Onboarding/Day/DayFinale.swift` | `change_setting` `reporting.*` | present: `onboarding/SetupScreen.kt` (`Reporting`) | Switch | none |
| B37 | Skipped steps stay in the thread as "Set up your phone, N left", with Why? and Not now | `Life/Settings/Areas/SettingsSetupCard.swift` | local | not needed: gone from the iPhone’s thread (#5180); Settings’ Finish your setup replaces it (B229) | Card in the thread | none |
| B38 | A returning owner sees one compact line instead of the flow | `Life/Onboarding/OnboardingFlowView.swift` | local | not needed: gone from the iPhone (#5180) | Same | none |
| B39 | Setup's interview runs in the thread, with Later | `Life/Thread/ThreadView.swift`, `LifeWire/Onboarding.swift` | `ask_life`, conversation rows (area A) | partial: asked only on an empty thread; no way to ask for it again under earlier words | Same | none |
| B40 | Setup's progress is reported to the developer only when sharing is on | `Life/Onboarding/OnboardingReporter.swift`, `Kit/LifeTransport/PhoneReport.swift` | `POST /reporting/phone` | missing | OkHttp call | `phoneBuild` must look like `YYYYMMDD.HHMM` (`developer-reporting.ts`), and nothing tells an Android phone apart |
| B218 | Setup is one day: an intro, then a page for each moment from night to evening, the sun’s track on top, only what is still to do, on the computer or the phone | `Life/Onboarding/Day/DayPage.swift`, `Kit/LifeOnboarding/SetupWalk.swift`, `Kit/LifeOnboarding/DayArc.swift` | `setupSteps` in `read_settings`, `read_integrations` | missing: Android asks two phone steps and nothing of the computer’s | Extend `onboarding/` with the computer’s steps | none |
| B219 | Stop anytime: setup keeps his place and comes back where it was | `Life/Onboarding/Day/DayPage.swift`, `Life/Onboarding/OnboardingFlowView.swift` | local | present: `onboarding/Setup.kt`, `SetupRecord.kt` | Same | none |
| B220 | Setup pages for what only the computer can switch on (stay awake, speech to text, the AI to sign in to, Gmail and calendar): open it there, and the page follows until it is done | `Life/Onboarding/Day/ComputerPages.swift`, `Life/Settings/Areas/FinishAtComputer.swift` | `open_mac_setup_step`, `setupSteps` | missing | Same pages over `openComputerSetup` | none |
| B221 | Setup starts the computer’s spare copy from the phone, into a cloud folder, and the phone keeps its key | `Life/Onboarding/Day/BackupPage.swift`, `Kit/MacLink/BackupKeys.swift` | `host_backup.json` | missing | Key in Keystore or Block Store | Copy says iCloud Keychain |
| B222 | Setup asks what Life may read and how far back, each choice with its time and cost | `Life/Onboarding/Day/PastPage.swift`, `Kit/LifeOnboarding/PastRange.swift` | `sources`, `backfillFrom`, `read_integrations` | missing | Same | none |
| B223 | Setup shows the messaging apps, and a tap signs one in | `Life/Onboarding/Day/VoiceAndChatsPages.swift` | `read_integrations`, `reconnect_messaging_network` | missing | Tiles; sign-in as B193 | none |
| B224 | Setup’s voice page: speech to text on the computer first, then Hey Life’s own setup | `Life/Onboarding/Day/VoiceAndChatsPages.swift`, `Life/HeyLife/HeyLifePage.swift` | voice server owner-voice routes | missing | Hey Life’s page is area C | none |
| B225 | Right after notifications are allowed, one real notification arrives | `Life/Onboarding/Day/DayPhonePages.swift`, `Life/Connector/LifeStore+FirstNotification.swift` | test notification through Life | missing: Android gets no push yet | After push (#5083) | The test goes through Apple’s push |
| B226 | Setup ends with the day played back, each moment on or off with “Set this up”, then Open Life; a computer that doesn’t answer is said, with Try again or finish later | `Life/Onboarding/Day/DayFinale.swift` | `setupSteps` | partial: the end names what was left, with no way to set it up there and nothing of the computer’s | Compose day view | none |

## Connection

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B41 | Life is reached from anywhere with nothing to set up | `Kit/MacLink/MacLinkURLProtocol.swift`, `Kit/LifeTransport/LifeHTTP.swift` | iroh ALPN `life/1`, HTTP/1.0 per stream | present: `maclink/MacLink.kt`, `MacLinkInterceptor.kt` | iroh-android behind an OkHttp interceptor or own client | A fresh install without a web address puts a loopback origin plus the Mac link in the QR: Android can't pair with it today |
| B42 | The link moves to a direct path on the same network by itself | `Kit/MacLink/MacLinkURLProtocol.swift` | iroh | present: iroh moves by itself (`maclink/MacLink.kt`); no phone check of it is recorded | iroh; `ACCESS_NETWORK_STATE`, and check Android's local network permission | none |
| B43 | A dropped link is dialed again without the owner noticing | `Kit/MacLink/MacLinkURLProtocol.swift`, `Life/Connection/NetworkPath.swift` | none | present: `maclink/MacLink.kt`, `MacLinkInterceptor.kt` | Same rules; `ConnectivityManager` callback | none |
| B44 | A computer that no longer knows the phone reads as not paired, never as offline | `Kit/MacLink/MacLinkURLProtocol.swift`, `Life/Connection/ConnectionCheck.swift` | close code 401 "not paired", HTTP 401 | present: `maclink/MacLink.kt` (`MacLinkNotPaired`), `connection/ConnectionCheck.kt` | Same mapping | none |
| B45 | "You're offline" and "Your computer isn't answering" are told apart, with since when | `Life/Root/ConnectionToast.swift` | none | present: `shell/News.kt` | Snackbar-like banner under the top bar | none |
| B46 | The notice opens to say what waits and that nothing is lost | `Life/Root/ConnectionToast.swift`, `Life/Connection/ConnectionSummary.swift` | none | present: `shell/News.kt` | Expandable banner | none |
| B47 | Back online says so, with how many answers were sent | `Life/Root/ConnectionToast.swift` | none | present: `shell/News.kt` | Same | none |
| B48 | Out of reach, everything saved stays readable and changing is off | `Life/Connector/LifeStore.swift`, `Kit/LifeCache/ReadCache.swift` | every read | partial: only the thread, its cards, the look and what each feature keeps; most Settings reads are not kept offline | Room or files with the same keys; `enabled = false` | none |
| B49 | Signing in again needs no one: tokens refresh alone, once at a time | `Kit/LifeTransport/LifeToken.swift`, `Kit/LifeTransport/MCPClient.swift`, `Kit/LifeTransport/OAuth.swift` | `/auth/oauth2/token` | present: `connector/LifeOAuth.kt`, `MCPClient.kt` | Same | none |
| B50 | Connection page: each half's state, address, link fingerprint, when it was checked | `Life/Settings/ConnectionPage.swift`, `Kit/MacLink/MacLinkAddress.swift` | `read_settings` | present: `connection/ConnectionRows.kt`, `ConnectionCheck.kt` | Settings screen | none |
| B51 | Check now runs the check line by line | `Life/Settings/ConnectionPage.swift`, `Life/Connection/ConnectionCheck.swift` | none | present: `connection/ConnectionRows.kt`, `ConnectionCheck.kt` | Same | none |
| B52 | What waits to be sent: audio, edits, recordings to back up, and why | `Life/Settings/ConnectionPage.swift`, `Life/Connection/ConnectionSummary.swift` | voice server client (area C) | partial: answers and recordings, with why; no edits or backups yet | Same rows | none |
| B53 | Edits the server refused are listed until dismissed | `Life/Settings/ConnectionPage.swift` | voice server client | missing | Same rows | none |
| B54 | Forget this computer, or the voice server, after a confirmation | `Life/Settings/ConnectionPage.swift` | none | present: `pairing/PairingSheet.kt` (Forget, asked first) | Dialog | none |
| B233 | While something Life needs is broken, one line at the top of the chat opens its fix; fixed, it says so with a tick and goes | `Life/Root/SetupLineView.swift`, `Kit/LifeNavigation/Navigation/SetupLine.swift` | `read_life_conversation` | partial: the line is there and opens the card or Settings (`thread/ThreadRoute.kt`); no tick when fixed, and it opens the card rather than the fix | Same | none |
| B234 | Broken setup that stays broken sends one notification, several networks named in one | `Kit/LifeNavigation/Navigation/NotifiedDraft.swift`, `LifeWire/Models/OwnerRequestNotification.swift` | push | missing: no push on Android yet | After push (#5083) | Sent through Apple’s push |
| B55 | Connector address with Copy | `Life/Settings/ConnectorAddress.swift` | `read_settings` | present: `settings/ConnectedApps.kt` (`AssistantAddress`) | Clipboard | none |
| B56 | Get a pairing code for another app: large code, countdown, copy, a new one | `Life/Settings/ConnectorAddress.swift`, `LifeWire/Models/MintedPairingCode.swift` | `mint_pairing_code` (phone claim) | present: `connection/PairingCodeRows.kt` | Same | none |
| B57 | The computer gets its own web address once a phone proves the install, silently | `Life/Connector/LifeStore+WebAddress.swift`, `Kit/LifeTransport/WebAddressProof.swift` | `POST /web-address/proof`; `web_address_*.json` | missing | Play Integrity, or Keystore key attestation | Yes: `apps/web-relay/app-attest.ts` verifies Apple App Attest only. Needs a second proof kind, relay and host together |

## Settings: home and finding things

Everything below in Settings reads `read_settings` (fixture `read_settings.json`) and writes `change_setting` unless a row says otherwise.

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B58 | Settings opens from every tab | `Life/Root/PhoneControls.swift` | none | present: `shell/`, `settings/SettingsRoute.kt` | Top app bar action | none |
| B59 | Home says "All good", or what needs him: one card, most serious first, with its fix, a way out and "remind me later"; the rest behind it; setup's steps left when nothing broke | `Life/Settings/Areas/SettingsHome.swift`, `SettingsAlertCard.swift`, `SettingsSetupCard.swift`, `SettingsWaysOut.swift`, `Kit/LifeNavigation/SettingsAlert.swift` | `read_settings` (`setupSteps`), `read_integrations` | partial: no stage page for a computer step, no "I don't need this", no red mark on the thing it is about | Card at the top of Settings | none |
| B60 | Home shows Pendant, Phone and Computer, each with its live state | `Life/Settings/Areas/SettingsHome.swift`, `LifeWire/Models/SettingsFacts.swift` | `life_app.json`, `life_computer.json` | present: `settings/SettingsRoute.kt`, `ComputerPages.kt` | Cards | none |
| B61 | Home shows Interruptions, Automation, AI usage and Privacy with a live summary each | `Life/Settings/Areas/SettingsHome.swift`, `LifeWire/Models/SettingsFacts.swift` | `read_settings` | partial: each area says how it is set; AI usage without what is left, Privacy without who gets what (#5057) | Cards | none |
| B229 | What was never set up is a calm “Finish your setup” card: a ring with how many are left, what the next step gives, and Continue straight to it | `Life/Settings/Areas/SettingsSetupCard.swift` | `setupSteps` | present #5029 | Card on Settings’ home | none |
| B230 | A card on Settings’ first screen can be put away until tomorrow, a week or never, with Undo and “Remind me” on its own page | `Life/Settings/Areas/SettingsWaysOut.swift`, `Kit/LifeNavigation/Navigation/SettingsReminders.swift` | local | present #5029 | Same | none |
| B231 | “I don’t need this” on a setup step stops the offer on every phone, with Undo | `Life/Settings/Areas/SettingsSetupCard.swift` | `setupSkipped` | missing | Same | none |
| B232 | The rest of what needs him waits on one line under the card, opening “Waiting for you”, each with its fix | `Life/Settings/Areas/SettingsHome.swift`, `Kit/LifeNavigation/Navigation/SettingsAlert.swift` | `read_settings` | present #5029 | Same | none |
| B62 | "Ask for any change" on each page sends the words to Life with the page they were said on | `Life/Settings/Areas/AskForChangePill.swift`, `Life/Settings/Areas/SettingsAskScreen.swift` | `ask_life` with `settings/<area>` | present: `settings/SettingsAskPage.kt`, `SettingsFrame.kt` | Field in the bottom bar | none |
| B63 | Typing there also finds matching settings, synonyms included | `Life/Settings/Areas/SettingsAskScreen.swift`, `Life/Settings/Areas/SettingsFind.swift` | `read_settings` | present: `settings/SettingsAskPage.kt`, `SettingsFind.kt` | Same index | none |
| B64 | Dictating into that field | `Life/Settings/Areas/SettingsAskScreen.swift` | dictation (area C) | open #5081 | SpeechRecognizer or the computer's transcriber | none |
| B65 | All settings A to Z, with search | `Life/Settings/Areas/SettingsListPages.swift`, `Life/Settings/Areas/SettingsFind.swift` | `read_settings` | present: `settings/SettingsPages.kt` (`AllRows`) | `SearchBar` | none |
| B66 | A setting Life adds later still shows, under Computer, More | `Life/Settings/Areas/SettingsMorePage.swift`, `Kit/LifeNavigation/Navigation/SettingsMap.swift` | `read_settings` | present: `settings/SettingsPages.kt`, `SettingsMap.kt` | Port the fallback | none |
| B67 | Each area lists what was changed from its default, with Use default | `Life/Settings/Areas/SettingsMorePage.swift`, `Life/Settings/DefaultLine.swift` | `change_setting` | present: `settings/SettingsPages.kt`, `SettingsMap.kt` | List | none |
| B68 | Developer settings stay hidden until asked for | `Life/Settings/Areas/SettingsMorePage.swift` | `read_settings` developer flag | present: `settings/SettingsPages.kt`, `SettingsMap.kt` | Same | none |
| B69 | A link in an answer opens the exact setting | `Life/Settings/Areas/SettingsRouting.swift`, `Kit/LifeNavigation/Navigation/SettingsRoutes.swift` | `life://` refs; `ref_kinds.json` | present: `shell/LinkAction.kt`, `App.openSettings`; a page not built yet opens nothing | Navigation Compose deep links | none |
| B70 | Settings inside one of Life's answers can be changed there | `Life/Settings/SettingsAnswerBlock.swift`, `Life/Settings/SettingsBlock.swift` | answer blocks (`blocks.json`) | missing | Shared control composables | none |

## Settings: the controls

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B71 | On/off switch | `Life/Settings/SettingSwitchRow.swift` | `change_setting.json` | present: `settings/SettingEditors.kt` | Material `Switch` | none |
| B72 | Pick one of a few | `Life/Settings/ChoicePills.swift` | same | present: `settings/SettingEditors.kt` | Segmented buttons or radio list | none |
| B73 | Number by steps or typed, within its limits | `Life/Settings/SettingStepper.swift`, `Life/Settings/SettingRow.swift` | same | present: `settings/SettingEditors.kt` | Stepper row + number field | none |
| B74 | Text, with its own page when long | `Life/Settings/SettingValuePage.swift` | same | present: `settings/SettingEditors.kt` | `TextField` | none |
| B75 | Date | `Life/Settings/SettingRow.swift` | same | present: `settings/SettingEditors.kt` | `DatePickerDialog` | none |
| B76 | List with add, edit, remove | `Life/Settings/SettingValuePage.swift` | same | partial: add and remove, no edit in place | `LazyColumn` | none |
| B77 | Several of many | `Life/Settings/SettingValuePage.swift` | same | present: `settings/SettingEditors.kt` | Checkbox list | none |
| B78 | Structured value: object, map, list of objects, one-of | `Life/Settings/StructuredSettingEditor.swift`, `LifeWire/Models/SettingEditor.swift` | `SettingsEditorsTests` cases | present: `settings/StructuredEditor.kt` | Recursive Compose editor | none |
| B79 | Provider, then model, then effort | `LifeWire/Models/AISelection.swift`, `Life/Settings/Areas/AISwitch.swift` | `read_settings` agent choices | present: `settings/SettingEditors.kt` (`AgentChoices`), `AgentMenu.kt` | Nested pickers | none |
| B80 | A change shows at once; a refusal puts the old value back and says why | `Life/Settings/SettingWrites.swift`, `Kit/LifeReadState/SettingSaves.swift` | `change_setting` | present: `settings/SettingsModel.kt`, `SettingSaves.kt` | Port `SettingSaves` | none |
| B81 | A change with consequences asks first | `Life/Settings/SettingWrites.swift`, `Life/Settings/SettingRow.swift` | confirm rules in `read_settings` | present: `settings/SettingsModel.kt` (`SettingsQuestion`) | `AlertDialog` | none |
| B82 | Reset to default | `Life/Settings/DefaultLine.swift`, `Life/Settings/SettingWrites.swift` | `change_setting` with no value | present: `settings/SettingEditors.kt` (`Default`) | Menu item | none |
| B83 | Info on each setting: what it is, what changes, its default | `Life/Settings/InfoButton.swift`, `Life/Settings/SettingInfoSheet.swift` | `setting-rows.json` text | present: `settings/SettingEditors.kt` (`About`), on the setting’s own page | Bottom sheet | Yes: six settings in `setting-rows.json` say iPhone (notification wording, haptics, Siri, device names, connector, unlock) |
| B84 | A setting this computer can't have says why instead of failing | `Life/Settings/LiveSettingRow.swift`, `Life/Settings/SettingRow.swift` | unavailable reason in `read_settings` | partial: says it can’t tell, not why | Disabled row with text | none |

## Phone area

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B85 | Theme: Auto, Light, Dark, with a picture, applied at once | `Life/Settings/Areas/PhoneAreaPage.swift`, `Life/Settings/Appearance.swift` | `phone.appearance` | present: `settings/PhonePages.kt`, `ui/Theme.kt` | `AppCompatDelegate` night mode or own state | none |
| B86 | Haptics off keeps Life's screens still | `Life/Settings/Areas/PhoneAreaPage.swift`, `LifeWire/Models/PhoneHaptics.swift` | `phone.haptics` | present: `settings/PhonePages.kt`, `ui/Theme.kt` | Gate every haptic call | Text says "your iPhone's own controls" |
| B87 | The phone's picks follow the owner to a new phone | `Life/Settings/PhoneSettings.swift`, `LifeWire/Models/PhoneSettingsCoordinator.swift` | `phone.*` | present: `settings/PhoneSettings.kt` | Port the coordinator | `phone.*` is shared by all phones: an iPhone and an Android phone overwrite each other (theme, pendant light). Decide if that is wanted |
| B88 | Permissions: N of M allowed, each with Allow, Settings or On | `Life/Settings/PhonePages.swift`, `Life/Settings/Areas/PhoneMorePage.swift` | none | present: `settings/PhonePages.kt` (Nearby devices, Notifications) | Same list, Android permissions | none |
| B89 | Text size, weight and line spacing per kind of text, with a live example | `Life/Settings/Areas/TextSizePage.swift`, `LifeWire/Models/DesignCatalog.swift` | `read_design_catalog`, `change_design`; fixtures of both names | partial: the greeting and headings can be set but aren’t drawn yet | Compose typography built from the catalog | Catalog is authored for the iPhone app (`design-basics.json`): shared, so a change shows on both |
| B90 | Spacing gaps and message bubbles (padding, side, colour) | `Life/Settings/Areas/TextSizePage.swift`, `LifeWire/Models/DesignCatalog.swift` | same | partial: the bubble’s colour and side can be set but aren’t drawn yet | Compose tokens from the catalog | same |
| B91 | Use standard for one part or all, and Undo last change | `Life/Settings/Areas/TextSizePage.swift` | `change_design` | present: `settings/TextAndSpacing.kt`, `LookChanges.kt` | Same | none |
| B92 | Assistant may ask Life and find people, with its own switch | `Life/Settings/Areas/PhoneMorePage.swift` | `phone.siri`, `ask_life` with `siri` | missing | App Functions or App Actions for Gemini (area C) | Yes: key, copy and privacy text name Siri and Apple; `ask_life` has a `siri` flag |
| B93 | Prompt suggestions on or off | `Life/Settings/Areas/PhoneMorePage.swift` | `agentService.promptSuggestions` | present: `settings/SettingsMap.kt` (generic switch) | Switch | none |
| B94 | How Messaging lists chats: by person or by app | `Life/Settings/Areas/PhoneMorePage.swift`, `Life/Settings/Areas/MessagingNetworksPage.swift` | `phone.messagingRows` | present: `messaging/MessagingRoute.kt`, over the chat list | Chip | none |
| B95 | Dictation: on this phone, on the computer, or in the cloud | `Life/Settings/Areas/PhoneMorePage.swift` | `phone.dictation` | not needed: gone from the iPhone (#5208) | On-device `SpeechRecognizer`, host, remote | Yes: the on-phone value is stored as `apple`; Android must map it to its own recogniser |
| B96 | Messages wording: title and text per kind, with {original}, a limit and a preview | `Life/Settings/Areas/NotificationWordingPage.swift`, `LifeWire/Models/NotificationWording.swift` | `phone.notificationWording` | partial: the editor with its preview; notifications still use Life’s usual words | Same editor; applied where the notification is posted | Text says "Your iPhone uses your wording on the lock screen" |

## Computer area

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B97 | A picture shows the computer awake, locked, on battery, asleep or unknown | `Life/Settings/Areas/ComputerPage.swift` | `life_computer.json` | partial: a drawing of awake, locked or asleep; no battery drawing and never its real screen | Vector illustration | none |
| B98 | Sleep now, after a confirmation | `Life/Settings/Areas/ComputerPage.swift` | `sleep_host` (phone claim); `sleep_host.json` | present: `settings/ComputerPages.kt` (`SleepNow`) | Dialog | none |
| B99 | Never sleep, sleep when no agent works, or the system's way | `Life/Settings/Areas/ComputerSleepPage.swift` | `host.neverSleep`, `agentService.keepAwake` | present: `settings/ComputerPages.kt` (`SleepRows`) | Radio cards | none |
| B100 | That page shows an example day and what still puts it to sleep | `Life/Settings/Areas/ComputerSleepPage.swift` | `life_computer.json` | present: `settings/ComputerPages.kt` (`SleepRows`) | Compose drawing | none |
| B101 | Never sleep not set up yet: a button opens the step on the computer | `Life/Settings/Areas/ComputerSleepPage.swift` | `open_mac_setup_step`; fixture | present: `settings/ComputerPages.kt` (`SleepRows`) | Same | none |
| B102 | Setup steps left on the computer, each with its state and an open button | `Life/Settings/Areas/ComputerSetupPage.swift`, `Life/Settings/MacStepRows.swift` | `open_mac_setup_step` | present: `settings/ComputerPages.kt` (`SetupRows`), `SettingRows.kt` | List | none |
| B103 | Mac permissions or Windows permissions, named for the computer in use | `Life/Settings/Areas/ComputerSetupPage.swift` | `read_settings` | present: `settings/ComputerPages.kt` (`SetupRows`), `SettingRows.kt` | List | none |
| B104 | Remote address and the connector's switch | `Life/Settings/Areas/ComputerConnectionPage.swift` | `connector`, `connector.origin` | present: `settings/ComputerPages.kt` (`ConnectionSettings`) | Field and switch | Text: "On, so your iPhone can reach Life" |
| B105 | Life opens at login | `Life/Settings/Areas/ComputerPage.swift` | `openAtLogin` | present: `settings/SettingsPages.kt` (generic switch in Computer) | Switch | none |
| B235 | A computer step opens as a sheet that follows it until it is done, and says when a window was left open there | `Life/Settings/Areas/FinishAtComputer.swift`, `Kit/LifeNavigation/Navigation/FinishStage.swift` | `open_mac_setup_step`, `read_settings` | partial: the button opens it and says “Finish it there”; nothing follows it | Bottom sheet polling the step | none |
| B236 | Connection and setup is one page of tiles, each drawn as it is now: connection, computer steps and the computer’s switches | `Life/Settings/Areas/ConnectionAndSetupPage.swift` | `read_settings` | partial: the same things as rows over the Connection, Computer and setup pages | Compose tiles | none |

## Unlock the computer

macOS only, on iPhone and Android alike.

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B106 | Turn on Unlock: the phone makes its key and the computer's prompt shows the same short code | `Life/Settings/UnlockState.swift`, `Life/Settings/UnlockKey.swift`, `Kit/LifeTransport/HostUnlock.swift` | `POST /unlock/key`; `host.unlockFromPhone` | later: unlocking is paused on the iPhone too, and is built once it is settled there | Keystore EC P-256 key, StrongBox when present, strong biometrics only | Copy only: "Unlock from iPhone" in settings, `unlock-mac.ts` and the Mac's prompt |
| B107 | Unlock the computer with a face or fingerprint | `Life/Settings/Areas/ComputerPage.swift`, `Life/Settings/UnlockKey.swift` | `POST /unlock/challenge`, `/unlock/grant` | later: unlocking is paused on the iPhone too, and is built once it is settled there | `BiometricPrompt` + `CryptoObject(Signature)`; SHA256withECDSA already gives DER | `unlock-routes.ts` logs "his Face ID in his app" |
| B108 | A new face or finger on the phone voids the key and the page says to set it up again | `Life/Settings/UnlockKey.swift`, `Life/Settings/UnlockState.swift` | `hostUnlock` in `read_settings` | later: unlocking is paused on the iPhone too, and is built once it is settled there | `setInvalidatedByBiometricEnrollment(true)` | none |
| B109 | Another phone holds the key: said, with Use this phone | `Life/Settings/UnlockState.swift` | `hostUnlock` | later: unlocking is paused on the iPhone too, and is built once it is settled there | Same | none |
| B110 | A phone without strong biometrics says why it can't | `Kit/LifeNavigation/Navigation/UnlockState.swift` | none | not needed: unlock is paused on the iPhone (#4949); see B237 | `BiometricManager.canAuthenticate(BIOMETRIC_STRONG)`; face unlock is often too weak on Android | none |
| B111 | An agent's ask to unlock can be answered from its card | `Life/Connector/LifeStore+Actions.swift`, `Kit/LifeTransport/HostUnlock.swift` | `answer_request_for_owner` with `ownerVerified` rules | not needed: unlock is paused on the iPhone (#4949); see B237 | Same prompt on the card (card itself: area A) | Tool text says Face ID and "paired iPhone" (`owner-request-tools.ts`) |
| B112 | An identity check asked by the owner is confirmed with biometrics or the passcode | `Life/Connector/LifeStore+Actions.swift` | `request_owner_face_id` card | present: `cards/OwnerPrompt.kt`, `answers/Answers.kt` | `BiometricPrompt` with `DEVICE_CREDENTIAL` | – |
| B237 | Unlock reads “Paused”, its sheet says Life is making it safer, and lets him turn the switch off and take it off the Mac | `Life/Settings/Areas/UnlockSheet.swift`, `Life/Settings/Areas/UnlockLook.swift` | `host.unlockFromPhone`, `open_mac_setup_step` | partial: says only “Android can’t unlock your computer yet” when off; nothing of the pause | One line and the generic switch | none |

## The computer's screen

`GET /computer-screen`, `POST /computer-screen/input`. No wire fixture exists: the frame format lives in code and `ComputerScreenViewTests`.

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B113 | See the computer's screen live | `Life/ComputerScreen/ComputerScreenPage.swift`, `Life/ComputerScreen/ComputerScreenPicture.swift`, `Kit/LifeTransport/ComputerScreenView.swift`, `Kit/LifeTransport/MCPClient+ComputerScreen.swift` | HEVC frames | missing | `MediaCodec` HEVC to a `SurfaceView`; low-latency mode | Yes: refused off the Mac link (`isOverMacLink`), so it needs iroh |
| B114 | It can be turned off for good | `Life/Settings/Areas/ComputerPage.swift` | `host.screenOnPhone` | partial: the switch is listed and works, captioned “Not on Android yet” | Switch | none |
| B115 | Tap clicks where the finger is; double and triple taps count | `Life/ComputerScreen/ComputerScreenHands.swift`, `Life/ComputerScreen/ComputerScreenSurface.swift` | input batch | missing | `pointerInput` | none |
| B116 | Two-finger tap is a right click; two fingers scroll | `Life/ComputerScreen/ComputerScreenHands.swift` | input batch | missing | Custom gesture detector | none |
| B117 | Hold, then move, drags | `Life/ComputerScreen/ComputerScreenHands.swift` | input batch | missing | same | none |
| B118 | Pinch zooms up to 6 times; one finger then moves the view | `Life/ComputerScreen/ComputerScreenSurface.swift` | none | missing | Transform gestures | none |
| B119 | Type with the phone's keyboard, no autocorrect | `Life/ComputerScreen/ComputerScreenKey.swift`, `Life/ComputerScreen/ComputerScreenSurface.swift` | text input, 2,000 units a piece | missing | `InputConnection` view: Android keyboards send composed text, not keys | none |
| B120 | Modifier keys stay pressed for the next key; esc, tab and arrows | `Life/ComputerScreen/ComputerScreenKeys.swift` | key input | missing | Row over the keyboard | none |
| B121 | Keys are named for a Mac or a Windows PC | `Life/ComputerScreen/ComputerScreenKeys.swift` | platform in the screen frame | missing | Same | none |
| B122 | Several displays: pick one | `Life/ComputerScreen/ComputerScreenPage.swift` | display list in the screen frame | missing | Menu | none |
| B123 | The phone stays lit while watching | `Life/ComputerScreen/ComputerScreenPage.swift` | none | missing | `FLAG_KEEP_SCREEN_ON` | none |
| B124 | Watching ends when the app leaves the front or the page closes | `Life/ComputerScreen/ComputerScreenPage.swift` | stream closed | missing | Lifecycle `ON_STOP` | none |
| B125 | Look only, when the computer hasn't allowed control, says so | `Life/ComputerScreen/ComputerScreenNotice.swift` | `canControl` in the screen frame | missing | Banner | none |
| B126 | A Windows app run as administrator refuses the phone's touches, and the page says so | `Life/ComputerScreen/ComputerScreenNotice.swift`, `Kit/LifeTransport/ComputerScreen.swift` | `outOfReach` frame | missing | Banner | none |
| B127 | Each ending says why, with the one useful button (Unlock, Turn it on, Try again) | `Life/ComputerScreen/ComputerScreenNotice.swift`, `Kit/LifeTransport/ComputerScreenView.swift` | ended frame | missing | Same table | The Mac shows "Your iPhone is watching this computer" (`ScreenView.swift`) |
| B128 | A view that only ran out of time opens again by itself | `Kit/LifeTransport/ComputerScreenView.swift` | `expired` | missing | Same rule, no other retry | none |

## Updates

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B129 | The computer's and the phone's versions in one place | `Life/Settings/Areas/UpdatesSheet.swift`, `Life/Settings/UpdatesPage.swift` | `GET /host-update` (phone claim) | present | Screen | none |
| B130 | Install a computer update, Later, or Skip | `Life/Settings/UpdatesPage.swift`, `Life/Settings/HostUpdateRow.swift` | `POST /host-update` | present | Buttons | none |
| B131 | Live progress: download, install and restart, backup and data update, final check | `Life/Settings/UpdatesPage.swift`, `Kit/LifeReadState/HostUpdates.swift` | `GET /host-update` every 5 s | present | Progress list | none |
| B132 | The restart in the middle reads as expected, not as an outage | `Kit/LifeReadState/HostUpdates.swift` | none | present | Port the disconnect stages | none |
| B133 | A failed update says why, with Retry or Skip | `Life/Settings/UpdatesPage.swift`, `Kit/LifeTransport/HostUpdate.swift` | recovery offer | present | Same | none |
| B134 | Release notes open in place | `Life/Settings/UpdatesPage.swift` | status notes | present | Expandable text | none |
| B135 | Clicks still needed on the computer are shown, Mac or Windows | `Life/Settings/UpdatesPage.swift` | `capabilities`, `platform` | present | Steps | none |
| B136 | Check for updates now, and switch checks off | `Life/Settings/UpdatesPage.swift` | `check`; `updateChecks` | present | Button, switch | none |
| B137 | Agent programs update by themselves | `Life/Settings/UpdatesPage.swift` | `agentService.autoUpdateProviders` | present | Switch | none |
| B138 | An update waits in Settings, under what needs him, outside the badge | `Life/Settings/Areas/ComputerPage.swift`, `Kit/LifeReadState/HostUpdates.swift` | `GET /host-update` | present | Row in Settings | none |
| B139 | A phone too old or too new for the computer is told which one to update first | `Kit/LifeTransport/PhoneVersionFit.swift`, `Life/Settings/UpdatesPage.swift` | `Life-Protocol` header | present | Port `PhoneVersionFit` | none: the range is platform-neutral |
| B140 | A new phone build is offered, and its button opens where to get it | `Life/Settings/UpdatesPage.swift`, `Kit/LifeTransport/PhoneVersionFit.swift` | `Life-Pilot-Build` header | present: `update/NewVersion.kt`, on Settings’ home | `update/NewVersion.kt` | `GET /host-update?phone=android` |

## Backup and export

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B141 | The computer's backup: on, off, not set up, waiting, broken, with its fix | `Life/Settings/Areas/BackupSheet.swift` | `backup`; `life_backup_check.json`, `life_backup_folders.json` | present | Page | none |
| B142 | Back up now what this phone holds | `Life/Settings/Areas/BackupSheet.swift` | voice server backup routes | missing | Button; today the outbox is the phone's only copy | none |
| B143 | Export everything on the phone to one checked file and share it | `Life/Export/BackupView.swift`, `Life/Export/BackupStore.swift`, `Kit/Export/ExportPackage.swift` | local | missing | Storage Access Framework, share sheet | none |
| B144 | Restore from a backup into a separate place, with a report of what could not be restored | `Life/Export/BackupView.swift`, `Kit/Export/Restore.swift`, `Kit/Export/Importer.swift` | local | missing | `OpenDocumentTree` | none |
| B145 | Use the restored library at the next launch; the old one is kept | `Life/Export/BackupStore.swift` | local | missing | Same swap before the store opens | none |
| B146 | Cancel an export or a restore | `Life/Export/BackupView.swift` | local | missing | Coroutine cancel | none |
| B238 | The key to the computer’s spare copy stays on the phone and can be read there, to restore on a new computer | `Life/Items/BackupKeyRows.swift`, `Kit/MacLink/BackupKeys.swift` | local | missing | Block Store or an exported key | Copy says iCloud Keychain |

## Privacy and data

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B147 | A map shows what goes from the sources to the computer to each recipient | `Life/Settings/Areas/PrivacyPage.swift`, `Life/Settings/Areas/DataSharingMap.swift`, `Kit/LifeNavigation/Navigation/PrivacyFacts.swift` | `read_settings` | present: letters in the products’ colours, without their logos | Compose canvas, readable by TalkBack as a list | none |
| B148 | Each recipient: what it gets, what it never gets, what it keeps, how to stop it | `Life/Settings/Areas/SharedWithPage.swift`, `Life/Settings/Areas/PrivacySheets.swift`, `Life/Settings/Areas/SharingFacts.swift` | `read_settings` | present | Screen | Google’s code scanner stands in for Apple; its push joins it with P08 |
| B149 | Data sources, each with its state | `Life/Settings/Areas/DataSourcesPage.swift`, `Life/Settings/Areas/SourceIcon.swift` | `sources`, `read_integrations` | present: `settings/DataSources.kt` | Grid | none |
| B150 | Set a source to In memory, Hidden or Off, with a confirmation | `Life/Settings/Areas/SourceSheet.swift`, `LifeWire/Models/HiddenSources.swift` | `sources`, `memory.hiddenSources` | present: `settings/DataSources.kt` | Bottom sheet | none |
| B151 | Hide what Life already knows from a source | `Life/Settings/Areas/SourceSheet.swift`, `LifeWire/Models/HiddenSources.swift` | `memory.hiddenSources` | present: `settings/DataSources.kt` | Switch in the sheet | none |
| B152 | About you: name to be called, about, languages, goals and what Life may keep | `Life/Settings/Areas/AboutYouPage.swift`, `Life/Settings/ProfilePages.swift` | `change_directory_entry`; fixture | present | Forms | none |
| B153 | Goals can be added, edited, reordered and removed | `Life/Settings/ProfilePages.swift` | `change_directory_entry` | present | List with arrows | none |
| B154 | Connected apps, grouped as phone, agent or app | `Life/Settings/Areas/ConnectedAppsPage.swift` | `read_settings` pairings | present: `settings/ConnectedApps.kt` | List | none |
| B155 | Remove a connected app after a confirmation | `Life/Settings/Areas/ConnectedAppsPage.swift` | `revoke_paired_app` (phone claim); fixture | present: `settings/ConnectedApps.kt` | Dialog | none |
| B156 | Connect an app from there | `Life/Settings/Areas/ConnectedAppsPage.swift`, `Life/Settings/ConnectorAddress.swift` | `mint_pairing_code` | present: `settings/ConnectedApps.kt` | Same | none |
| B157 | Read receipts and typing, per network and per chat, in one grid | `Life/Settings/Areas/ReadReceiptsPage.swift` | `messaging.readReceipts`, `messaging.typing` | partial: each network’s page has its own switches (`settings/MessagingNetworksPages.kt`) beside the generic editor; no grid, nothing per chat | Grid of switches | none |
| B158 | Usage, error and setup reports: three switches, with what was shared as an example | `Life/Settings/Areas/UsageAndDiagnosticsPage.swift` | `reporting.*` | present | Switches | none |
| B159 | Report a problem starts an ask to Life | `Life/Settings/Areas/UsageAndDiagnosticsPage.swift` | `ask_life` | present | Button | none |

## Saved logins and signing in to sites

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B160 | A card asks for a site's login and the phone signs in on the computer | `Kit/LifeTransport/SiteSignIn.swift`, `Life/Connector/LifeStore+SignIn.swift` | `POST /sign-in` (phone claim) | present | Form with autofill hints | none |
| B161 | A code step follows when the site asks for one | `Kit/LifeTransport/SiteSignIn.swift` | `POST /sign-in/code` | present | One-time code field; SMS autofill | none |
| B162 | Start over, and the sign-in goes on when the app is left | `Life/Connector/LifeStore+SignIn.swift` | none | present | WorkManager expedited: it only holds the app awake | none |
| B163 | Save this login? or Update? after a sign-in that worked | `Kit/MacLink/SavedLogins.swift`, `Life/Connector/LifeStore+SignIn.swift` | local | present | Snackbar with action, 8 seconds | none |
| B164 | Use a saved login with a face, finger or passcode, only for that exact site | `Kit/MacLink/SavedLogins.swift` | local, then `/sign-in` | present | Keystore-wrapped secret + `BiometricPrompt` with `DEVICE_CREDENTIAL` | none |
| B165 | List and delete saved logins, behind the same check | `Life/Settings/Areas/SavedLoginsPage.swift` | local | present | List | none |
| B166 | Saved logins go if the phone's passcode is removed; none can be saved without one | `Kit/MacLink/SavedLogins.swift` | none | present | Auth-bound key is voided by the system; check `KeyguardManager.isDeviceSecure` | none |
| B167 | 1Password offers matching logins on the card | `Kit/LifeTransport/SiteSignIn.swift`, `Life/Connector/LifeStore+SignIn.swift` | `POST /sign-in/matches`, `/sign-in/1password` | present | List in the card | none |
| B168 | Connect or disconnect 1Password, with missing or outdated tool said | `Life/Settings/Areas/SavedLoginsPage.swift` | `GET /vault/1password`, `POST /vault/1password/connect`, `/disconnect` | present | Screen | none |

## Interruptions and automation

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B169 | Interrupt level: pick one, see yesterday's real notifications as that level would have sent them | `Life/Settings/Areas/InterruptionsPage.swift`, `Kit/LifeNavigation/Navigation/YesterdayAtLevel.swift` | `preferences.minInterruptImpact`; `read_settings_yesterday.json` | present: `settings/InterruptionsPage.kt`, `Yesterday.kt` | Slider or list with a preview | Preview is drawn as an iPhone lock screen; draw Android's |
| B170 | Exceptions to the level are listed and can be changed | `Life/Settings/Areas/InterruptionsPage.swift` | `read_instructions` | present: `settings/InterruptionsPage.kt`, `Yesterday.kt` | List | none |
| B171 | Own instructions: add, edit, remove, in the owner's words | `Life/Settings/Areas/OwnWords.swift`, `Life/Settings/InstructionLine.swift` | `apply_owner_instruction`, `delete_from_memory`; fixtures | present: `settings/OwnWordsPages.kt`, `InstructionsModel.kt` | A page of its own | none |
| B172 | Each instruction shows how Life understands it | `Life/Settings/HowLifeHandles.swift`, `Life/Settings/Areas/OwnWords.swift` | `read_instructions.json` | present: `settings/OwnWordsPages.kt`, `InstructionsModel.kt` | Under his words | none |
| B173 | Earlier instructions, with restore | `Life/Settings/InstructionsHistoryPage.swift` | `read_instructions`, `apply_owner_instruction` | present: `settings/OwnWordsPages.kt`, `InstructionsModel.kt` | List | none |
| B174 | Open Life reminder, deadline margin, appointment alarm | `Life/Settings/SettingsSectionPage.swift`, `Life/Settings/SettingRow.swift` | `openAppAfterMinutes`, `preferences.*` | partial: all three can be set; the Open Life reminder does nothing on Android and says so | Generic rows | none |
| B175 | Automation level: pick one, see an example, Undo | `Life/Settings/Areas/AutomationPage.swift`, `LifeWire/Models/AutomationParts.swift` | `read_settings_automation.json`, `change_setting_automation_level.json` | present: `settings/AutomationPage.kt`, `Automation.kt` | Radio cards, snackbar Undo | none |
| B176 | Custom automation shows each part with its own switch | `Life/Settings/Areas/AutomationPage.swift`, `LifeWire/Models/AutomationParts.swift` | same | present: `settings/AutomationPage.kt`, `Automation.kt` | Switch list | none |
| B177 | A level that needs a to-do app says so | `Life/Settings/Areas/AutomationPage.swift` | `todoList` | present: `settings/AutomationPage.kt`, `Automation.kt` | Inline row | none |
| B178 | Registered agents: list, stop or start each one after a confirmation | `Life/Settings/Areas/AgentsPage.swift`, `Life/Settings/AgentPage.swift` | `read_registered_agents`, `change_registered_agent`; fixtures | present: `settings/AgentsPages.kt`, `AgentsModel.kt` | List, a switch, a question before Stop | none |
| B179 | An agent's runtime, model and effort; moving shows progress and how it ended | `Life/Settings/AgentPage.swift`, `LifeWire/Models/AgentMenu.swift` | `change_registered_agent` (phone claim), polled every 1.5 s | present: `settings/AgentsPages.kt`, `AgentsModel.kt` | Pickers | none |

## AI accounts and usage

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B180 | Each AI account's use in its windows, with when it resets | `Life/Settings/Areas/AIUsagePage.swift`, `Kit/LifeNavigation/Navigation/AccountShare.swift` | `read_settings` `aiOverview`; `read_settings_ai_accounts.json` | present: `settings/AiUsagePages.kt`, `AiOverview.kt`, with its pace | Progress bars | none |
| B181 | An account used up says so and offers the next one, with Undo | `Life/Settings/Areas/AIUsagePage.swift` | `change_setting` | present: `settings/AiUsagePages.kt`, `SettingSwitch.kt` | Button, Undo beside what changed | none |
| B182 | Life's own use this month and in the last four | `Life/Settings/Areas/AIUsagePage.swift` | `read_model_spending.json` | present: `settings/AiUsagePages.kt`, `ModelSpending.kt`, `SpendingModel.kt` | Bar chart | none |
| B183 | Memory AI: compare providers, data kept and price, then Use | `Life/Settings/Areas/MemoryAIPage.swift` | `engine` | present: `settings/AiChoicePages.kt`, `AiChoices.kt` | Choices side by side, then Use | none |
| B184 | Agent AI: which account, model and effort agents run on | `Life/Settings/Areas/AgentAIPage.swift`, `Life/Settings/Areas/AISheets.swift` | `agentService.*` | present: `settings/AiChoicePages.kt`, `AiChoices.kt` | Choices, then a page for model and effort | none |
| B185 | Models per role or project | `Life/Settings/Areas/AIMorePages.swift` | `agentService.roleSelections`, `.scopes` | present: `settings/AiChoicePages.kt`, `AiChoices.kt` | One page per account; by project, the structured editor | none |
| B186 | Limits: pause background work above a share, spending stops | `Life/Settings/Areas/AIMorePages.swift` | `subscriptionReservePercent`, `preferences.*` | present: `settings/AiChoicePages.kt`, `AiChoices.kt` | Rows, each with steps and a typed number | none |
| B187 | Monthly spending limit: pick, type any amount, or remove after a confirmation | `Life/Settings/Areas/SpendingLimitPage.swift` | `budget.monthlyUsd` | present: `settings/AiChoicePages.kt`, `AiChoices.kt` | Amounts, a typed one, and no limit | none |
| B188 | Accounts sheet: allow reading usage, switch, sign in again | `Life/Settings/Areas/AISheets.swift` | `change_ai_account` (phone claim); two fixtures | present: `settings/AiAccountPages.kt`, `AiAccountActs.kt` | Each account on its page | none |
| B189 | Use a saved reset, asked once and never sent twice | `Life/Settings/Areas/AISheets.swift` | `change_ai_account`; `change_ai_account_unsure.json` | present: `settings/AiAccountPages.kt`, `AiAccountActs.kt` | Dialog; one that may have gone holds back the next | none |
| B190 | Backup AI when the first one runs out | `Life/Settings/Areas/AISheets.swift` | `read_settings` | present: `settings/AiChoicePages.kt` | On the Agent AI page | none |

## Messaging networks

The chats themselves are area A.

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B191 | Each network's sign-in state | `Life/Settings/Areas/MessagingNetworksPage.swift` | `read_integrations` | present: `settings/MessagingNetworksPages.kt`, `MessagingNetworks.kt` | List | none |
| B192 | Drafts, receipts and typing for one network | `Life/Settings/Areas/MessagingNetworksPage.swift` | `messaging.*`, `change_local_chat_state` | present: `settings/MessagingNetworksPages.kt`, `MessagingNetworks.kt` | Switches | none |
| B193 | Sign in again with a code, a QR or fields, step by step | `Life/Settings/NetworkReconnectPage.swift` | `reconnect_messaging_network` (phone claim); 5 fixtures | present: `settings/NetworkSignInPage.kt`, `NetworkSignIn.kt` | Screen | none |
| B194 | Networks that need the site's own page sign in inside a private browser | `Life/Settings/PhoneSignInWebView.swift` | `network_sign_in_step_cookies.json` | missing | `WebView` in its own profile (androidx.webkit), cookies cleared after | none; the sites may refuse an Android WebView's user agent |
| B195 | Another way to sign in when one fails | `Life/Settings/NetworkReconnectPage.swift` | `fallbackFlow` in the step | present: `settings/NetworkSignInPage.kt`, `NetworkSignIn.kt` | Button | none |
| B239 | A network’s sign-in offers the phone’s own number and fills in the texted code | `Life/Items/SignInField.swift`, `Life/Settings/NetworkReconnectPage.swift` | `reconnect_messaging_network` | missing | Autofill hints, SMS Retriever | none |
| B196 | Chat filters: list, make, edit, remove | `Life/Settings/Areas/ChatFiltersPage.swift`, `Life/Settings/ChatFilterPage.swift` | `read_chat_list` (`filter`), `change_local_chat_state` (`filter`, `chats`) | present: `settings/ChatFiltersPages.kt`, `ChatFilters.kt` | Screens | none |

## Pendant and voice settings

Behaviour and Bluetooth are area C; these rows are the settings alone.

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B197 | Light brightness, and off for developers | `Life/Settings/Areas/PendantPage.swift` | `phone.pendantLight`, `phone.pendantLightOff` | partial: the choice; the light is never sent to the pendant | Segmented buttons | none |
| B198 | Battery and storage warnings | `Life/Settings/Areas/PendantMorePage.swift` | `phone.pendantBatteryWarning`, `phone.pendantStorageWarning` | present: `settings/PendantPages.kt`, used by `pendant/PendantAlerts.kt` | Radio | none |
| B199 | Speech to text: this computer, some cloud, or cloud, with what is sent | `Life/Settings/Areas/SpeechToTextPage.swift` | `transcription`, `voice.transcriber` | present: `settings/PendantPages.kt` (`SpeechToTextRows`) | Radio cards | none |
| B200 | Custom words | `Life/Settings/Areas/PendantMorePage.swift` | `vocabulary` | present: `settings/SettingsMap.kt`, generic rows | List | none |
| B201 | Speaker names and guesses | `Life/Settings/Areas/PendantMorePage.swift`, `Life/Settings/Areas/VoiceRecognitionPage.swift` | `voice.speakers`, `voiceNaming`, `voiceGuessesShown` | present: `settings/SettingsMap.kt`, generic rows | Switches | none |
| B202 | Teach Life the owner’s voice by recording, and see it drawn, one ray for each sample | `Life/HeyLife/HeyLifePage.swift`, `Life/Settings/Areas/VoiceRecognitionPage.swift`, `Kit/ServerAPI/OwnerVoiceTeaching.swift` | voice server owner-voice routes | missing | `AudioRecord` | none |
| B203 | "Is this you?" clips to confirm or refuse | `Life/Settings/OwnerVoiceClipsSheet.swift` | voice server | present: `settings/PendantPages.kt` (`Clips`), `voice/ClipPlayer.kt` | `ExoPlayer` rows | none |
| B204 | Practise "Hey Life" and see if it was heard | `Life/Settings/OwnerVoiceDemo.swift`, `LifeWire/Models/HeyLifeReadiness.swift` | `read_hey_life_readiness` | missing | Same | none |
| B205 | Hey Life on or off, sensitivity, transcriber | `Life/Settings/Areas/PendantPage.swift` | `voice.heyLife*` | partial: the settings; Android doesn’t hear “Hey Life” yet | Generic rows | none |
| B206 | Replace or forget the pendant | `Life/Settings/Areas/PendantMorePage.swift` | Bluetooth bond | present #4974 | Dialog; `BluetoothDevice` bond | none |
| B207 | Pendant sync on or off | `Life/Settings/SettingRow.swift` | `phone.androidSyncOn` | present: `pendant/PendantSheet.kt`, `SyncSwitch.kt` | Move it into Pendant settings | none (Android's own key; the iPhone app hides it) |

## Diagnostics

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B208 | Checks on one page: Life answers, voice server answers, pendant, audio waiting, version | `Life/Settings/DiagnosticsView.swift`, `Life/Settings/Areas/DiagnosticsPage.swift` | none | partial: split over the Pendant and Connection pages; no one page, no version | Screen | none |
| B209 | Run all checks | `Life/Settings/DiagnosticsView.swift` | none | missing | Button | none |
| B210 | Copy a report without any token or address | `Life/Settings/DiagnosticsView.swift` | none | missing | Clipboard, marked not sensitive | none |

## Accessibility and language

| Id | Feature | iOS source | Calls and fixtures | Android today | On Android | Server assumes an iPhone |
|---|---|---|---|---|---|---|
| B211 | Text grows with the system's text size everywhere | `Life/Settings/Areas/TextSizePage.swift`, `Life/Root/CompactTabBar.swift` | none | partial: `sp` text, never checked at 200%; tab words stop at 150% | `sp` and scrolling layouts; non-linear scaling is built in | none |
| B212 | Large text turns side-by-side rows into stacked ones | `Life/Settings/ConnectorAddress.swift`, `Life/Settings/Areas/PendantPage.swift` | none | partial: some rows stack in large text; rows with a button or switch beside them don’t | Read `LocalDensity.fontScale` | none |
| B213 | Motion is cut when the system asks for less | `Life/Root/LaunchSplashView.swift`, `Life/Settings/UpdatesPage.swift` | none | not needed: Compose and the system follow Remove animations by themselves | `ANIMATOR_DURATION_SCALE` 0 | none |
| B214 | Glass turns solid when the system asks for less transparency | `Life/Root/CompactTabsSlot.swift` | none | not needed: Android draws no glass | Solid Material surfaces | none |
| B215 | Every control has a spoken name; pictures are described or skipped | `Life/Root/PhoneControls.swift`, `Life/ComputerScreen/ComputerScreenKeys.swift` | none | partial: not checked with TalkBack; status dots say no more than the word beside them | `semantics`, checked with TalkBack | none |
| B216 | Gestures have a spoken action too (map, choice bars, toasts) | `Life/Settings/Areas/DataSharingMap.swift` | none | partial: toasts have Dismiss; the sharing map isn’t built | `customActions` | none |
| B217 | The app is in English only; dates and numbers follow the phone | `Life/Settings/Areas/TextSizePage.swift` | none | present: English, dates and numbers by the phone | `strings.xml` from the start; English is the parity bar | Life's texts arrive in English from the server |

## iOS-only

None in this area. Four features need an Android counterpart rather than a port, and all four exist:

| iPhone | Android |
|---|---|
| Siri's switch and its people | App Functions or App Actions for the phone's assistant (area C builds them; this area owns the switch) |
| TestFlight | Play internal testing, or a signed APK channel |
| App Attest, for the computer's web address | Play Integrity, or Keystore key attestation |
| The key in the Secure Enclave | Keystore, in StrongBox where the phone has it |

“Not needed” rows are what Android does by itself, or what the iPhone no longer has. Layouts for the folding iPhone and the glass itself are layout, not features.

## What the server assumes

- **Phone powers are open to Android today.** The `phone` claim follows the QR's secret (`phoneProof`), not the platform or
  the transport, and `LifeOAuth.kt` sends it. Every `isHisPhone` route works from Android over HTTPS, except the computer's
  screen, which also demands the Mac link.
- **Blocks a feature:** the web relay accepts Apple App Attest only (`apps/web-relay/app-attest.ts`), and pushes go through Apple
  until #5083.
- **Shared by every phone:** `phone.*` and the design catalog. An iPhone and an Android phone paired to one computer change
  each other's theme, haptics and text. Fine for one phone, a decision for two.
- **Words only:** six settings in `setting-rows.json`, `unlock-mac.ts`, `unlock-host-ask.ts`, `face-id-check.ts`,
  `owner-request-tools.ts`, `activity-words.ts` ("Notified your iPhone"), `life-nodes.ts`, `source-nodes.ts`, and in the Mac
  app `PairStep.swift`, `AddressStep.swift`, `UnlockStep.swift`, `OverviewModel.swift`, `ScreenView.swift`. "Phone" fits all.
- **Privacy text:** `SECURITY.md` and the sharing map name Apple. Google must be named in the same change that adds its push.

## Shared logic to port exactly

Paths are under `apps/ios`. Tests are under `Kit/Tests`. A Kotlin port should run the same cases.

| Logic | Swift | Tests that specify it |
|---|---|---|
| Pairing link, kept halves, one proof | `Kit/Sources/MacLink/PairLink.swift`, `MacLinkAddress.swift` | `MacLinkTests/MacLinkTests`, `LifeConnectorTests/MacLinkPairingTests`, `fixtures/wire/pairing-links.json` |
| The phone's link key: 32-byte secret, SHA-256(secret + role), proof `code\nphoneProof\nids` | `MacLink/MacLinkSecret.swift`, `MacLinkURLProtocol.swift` | `MacLinkTests`, `LifeConnectorTests/CredentialKeysTests` |
| HTTP over a link stream: HTTP/1.0, close, body read to the end, 10 s dial, 60 s idle upload, let go on a cancel, 401 means not paired | `MacLink/MacLinkURLProtocol.swift` (server: `mac-link.ts`) | `MacLinkTests`; server `mac-link.test.ts` |
| Sign-in, refresh, one retry after 401 | `LifeTransport/OAuth.swift`, `LifeToken.swift`, `MCPClient.swift`, `Credentials.swift` | `OAuthTests`, `KeptTokenTests`, `MCPClientTests`; Kotlin `ConnectorTest` exists |
| What each settings page shows, fallback for unknown keys | `LifeNavigation/Navigation/SettingsMap.swift`, `SettingsRoutes.swift` | `SettingsMapTests` |
| Settings decoding, editors, facts, older computers | `LifeWire/Sources/LifeWire/Models/SettingsView.swift`, `SettingEditor.swift`, `SettingsParts.swift`, `SettingsFacts.swift` | `SettingsViewTests`, `SettingsEditorsTests`, `SettingsPartsTests`, `SettingsFactsTests`, `OlderComputerSettingsTests` |
| Optimistic change, rollback, order of saves | `LifeReadState/SettingSaves.swift` | `LifeReadStateTests/SettingSavesTests` |
| The phone's own settings and first move to Life | `LifeWire/Sources/LifeWire/Models/PhoneSettingsCoordinator.swift` | `SettingsViewTests`, `FieldDictationTests/PhoneDictationRoutingTests` |
| Text and spacing catalog | `LifeWire/Sources/LifeWire/Models/DesignCatalog.swift` | `DesignCatalogTests` |
| Hidden sources, automation parts | `LifeWire/Sources/LifeWire/Models/HiddenSources.swift`, `AutomationParts.swift` | `HiddenSourcesTests`, `SettingsPartsTests` |
| Who gets what | `LifeNavigation/Navigation/PrivacyFacts.swift` | `PrivacyFactsTests` |
| AI account shares, words, yesterday at a level | `LifeNavigation/Navigation/AccountShare.swift`, `AIUsageWords.swift`, `YesterdayAtLevel.swift` | `AIUsageTests`, `AIAccountChangeTests`, `SettingsMapTests` |
| Update state, protocol range, which device first | `LifeTransport/HostUpdate.swift`, `PhoneVersionFit.swift`, `LifeReadState/HostUpdates.swift` | `HostUpdatesTests` |
| Unlock message, short code, hex | `LifeTransport/HostUnlock.swift` | `HostUnlockTests` |
| Screen frames, picture order, numbered input batches | `LifeTransport/ComputerScreen.swift`, `ComputerScreenView.swift` | `ComputerScreenViewTests`; server `computer-screen-routes.test.ts` |
| Site sign-in steps and choices | `LifeTransport/SiteSignIn.swift` | `SignInChoicesTests` |
| Saved logins: exact origin, 10 minutes pending, 8 second offer | `MacLink/SavedLogins.swift` | `MacLinkTests/SavedLoginsTests` |
| Setup's steps | `LifeOnboarding/OnboardingFlowMachine.swift` | `LifeOnboardingTests/OnboardingFlowMachineTests`, `OnboardingTests` |
| Network sign-in steps | `LifeWire` step models, `Life/Settings/NetworkReconnectPage.swift` | `NetworkReconnectTests` |
| Export, restore, import | `Kit/Sources/Export/` | `ExportTests/BackupTests` |
| Offline reads | `Kit/Sources/LifeCache/ReadCache.swift` | `ReadCacheTests` |

No Swift test covers `ConnectionCheck`, `ConnectionToast`, `SettingsFind`, `UnlockState` or `UnlockKey`: they live in the app
target. Their rules are in the code alone.

## Build order

The Mac link, pairing, connection states, the Settings engine and the first setup steps are on main. Left:

1. Merge the open PRs named above.
2. The computer’s steps in setup and on Settings’ home (B218 to B226, B231, B235).
3. The computer’s screen (B113 to B128), and backup, export and restore on the phone (B142 to B146, B238).
