# apps/android

The Android app: Life's phone, chat first. Its one screen is his thread with Life (read, ask, answer a card), with two
sheets outside it: the recorder and pairing. Under it, it drains an Omi over Bluetooth, keeps each record on disk and
sends it raw to the voice server, which decides what is speech and what gets transcribed (`docs/voice/sync.md`, "Raw pages
from a thin phone"). Kotlin, Jetpack Compose, Android 13 (API 33) and later.

## How to

```sh
cd apps/android
./gradlew testDebugUnitTest assembleDebug       # as `.github/workflows/android.yml` runs it; needs JDK 17+ and the Android SDK
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

The SDK is found through `ANDROID_HOME`, else `~/Library/Android/sdk`. The gate (`bun run check`) never builds Android: the workflow does,
on a push to main that touches the app, the shared fixtures or the voice server's contract.

## Where things go

One package per feature under `com.ericedouard.life`, so a feature is added as files, not as edits to shared ones:

- `<feature>/`: its `…Route.kt` (what `MainActivity` shows, wired to the store), its screen, its model, its `…Store.kt`.
  Today `thread`, `cards` (a card and its draft, drawn), `pairing`, `pendant` (with what drains and uploads its records), `settings` (its engine; screens to come). `ui` holds the brand and the shared parts.
- `answers/` decides what is sent in his name, and draws nothing: a card's shapes and rules, its answer, the queue, its words.
  Every screen and notification answers through `Answers` (`Store.answers`), the only caller of `answerRequestForOwner`.
- `Store` only joins the features' parts, all over one preferences file. A value that ends with a pairing starts its
  name with a prefix listed in `PairingStore.OF_PAIRING`.
- `connector/<Feature>API.kt`: a feature's calls, as extensions of `LifeAPI`, and the shapes it reads.
- `App` holds the models, kept when Android makes the activity again; `MainActivity` shows the routes, nothing else. A sheet is a value of `Sheet` (`Shell.kt`).

## Worth knowing

- `Pairing.kt` reads the Mac's pairing link as the iPhone's `PairLink.swift` does, both halves (Life's `life`+`code`,
  the voice server's `url`+`token`) and the Mac link (`mac`+`relay`); `PairingTest` reads the shared
  `fixtures/wire/pairing-links.json`.
  An `http` address without a Mac link is taken for Life on the loopback alone (`adb reverse` to a demo Life).
- `maclink/` is the Mac link, over iroh's own Android build, the server's version. `MacLink.client(address)` is one
  `OkHttpClient` per pairing, given to sign-in, the connector and the uploads: its interceptor writes each request once,
  as HTTP/1.0 on a stream of its own, and never falls back to the network. A computer that does not know the phone is
  `MacLinkNotPaired` (`LifeError.UnknownPhone`), never a 401. iroh cannot see a network change on Android, so each new
  network, and each minute unused, starts a new endpoint. The phone's key comes from `MacLinkSecret`, sealed by a
  Keystore key. Tests run both ends of real iroh in one process (`MadeUpComputer`), on JDK 21 as its classes ask;
  what only a phone shows is `docs/plans/2026-12-23-android-parity/mac-link-proof.md`.
- Pairing is `PairOffer`, the iPhone's: nothing is asked before his yes; each half is tried, then kept; a half that failed
  leaves the pairing he had, and trying again asks nothing of the half that worked and proves the code no second time.
- `connector/` is Life's connector client, ported from the iPhone's `LifeConnector`: `LifeOAuth` (discovery,
  registration, PKCE, the pairing code as the approval, refresh), `MCPClient` (JSON-RPC tool calls over POST, JSON
  or SSE, one retry after a 401, refreshes one at a time), `LifeAPI` with its `…API.kt` files (the one place tool names appear: `read_life_conversation`,
  `ask_life`, `answer_request_for_owner`, `read_settings`, `change_setting`, `read_integrations`). `LifeWireTest` decodes Life's real answers in `fixtures/wire/life/`;
  `ConnectorTest` runs the sign-in and calls against a made-up Life on the loopback.
- `answers/` ports the iPhone's `LifeActions`, `ActionRuns`, `AnswerRoute`, `AnswerTaps`, `QueuedAnswers` and the rules of
  `RequestForOwner` and `Need`; its tests are the iPhone's cases, on the same fixtures. Change both or say why not.
- An answer names the version of the card drawn. Its key is made at the tap and kept on disk until Life gives a result
  (`AnswerTaps`), so a retry, even after a restart, is the same tap, which Life answers once. A connection that broke
  repeats it; a silence once it left (`LifeError.TimedOut`) never does. A send that may have gone is never offered or sent
  again (`mayHaveGone`), and never shown as sent: Life's own record beats this phone's last try.
- Out of reach, only his word about himself waits (`AnswerQueue`); a send, a sign-in, a check of him or a draft's change is off
  (`SendTap`).
- `ownerVerified` goes only as an `OwnerProof`, which only a check that passed makes. The checks have no prompt yet
  (`Store.answers` passes ones that never pass), so no card that needs one is offered.
- A send is offered only when the screen draws every field that goes out, verbatim (`DRAWN_DRAFT_FIELDS`, beside
  `DraftBlock`): a draft holding any other (files, mentions, several messages, a field added later) says "Review and send
  on iPhone or Mac". Add a field there only with its drawing.
- Both pairings live in app-private preferences, sealed by a Keystore key (`PairingStore`, `Kept`, no backup). Life's has a pairing id new on
  each pairing: every call, refresh and clear is bound to the pairing it started under (`TokenStore.swap`), and
  pairing again drops the thread and what was under way.
- What the Keystore cannot open now is `unread`, never "none": nothing is written, erased or called "Not paired" for it. A
  key is dropped only as he pairs, when it fails and another key works (`Seal.renewIfBroken`).
- `api/` is the voice server's client, generated at build time from `apps/voice-server/openapi.json` cut to the one call the
  phone makes, the page upload (`api/build.gradle.kts`, `trimSpec`): the whole contract doesn't compile in Kotlin.
  Nothing generated is committed: a contract change needs only a rebuild.
- Omi only. The Limitless Pendant speaks another protocol (protobuf fragments, `apps/ios/Kit/Sources/PendantProtocol`);
  porting it is a project of its own. Read `docs/voice/research/omi.md` first, as for any Omi work.
- `Omi.kt` ports the ring commands and notifications of the iPhone's `Omi.swift`; both test suites read
  `fixtures/wire/omi-ring.json`, so a drift fails the Android run. The phone never reads inside a record; the server does.
- The source id is `android-omi`, never the iPhone's `omi-pendant`. The server hears a source as one recorder in order: speech of two Omis
  that overlaps, or comes older, may never be transcribed, though every page is stored (a source per Omi needs the server's part). Page indices are the flash life times 2^40 plus the
  ring number; a new ring id (custody firmware, 3.0.24) or a write number at or below the newest stored record starts
  a new life (`PendantStore.newLife`).
- `RingDrain` copies window after window from the ring's oldest record, and frees (the ACK) only up to `DrainedRun.advanceTo`: one
  past the run of records the outbox fsync'd from the window's start, never across a hole, as ADVANCE_ID with the ring's id
  when INFO names one. The next window waits for the ACK. CLEAR is not representable. A ring without an id frees records on
  delivery anyway (the owner accepted that risk); its windows stay as large, for each stop lengthens a copy during which it may drop audio. `FakeOmi` is the firmware's side in tests.
- INFO answered "storage not ready" is asked again, then said on screen: restarting the Omi is what fixes it (#4635).
- `Outbox` (one per process, `Store.outbox`) knows every record it holds: one that comes again is not written twice, one that comes back with
  other bytes is a cleared ring, and `count` counts each page once. Its files hold one upload's worth and go once the
  server answered 200; the file a drain writes to is never sent. Append, re-band and removal share its lock.
- A record leaves the outbox only on a 200. A 409 `page_conflict` means a cleared ring the drain missed (or a reinstall
  that forgot its band). It names the first index holding other bytes: that page and every later page of its band move
  to a new band (`Uploader.rebanded`), as the iPhone re-bands a clash; the pages before it go again as they are, which
  the server accepts once, so nothing is stored or paid for twice. The owner chose this on 22 Oct 2026.
  It holds on custody firmware too: unlike the iPhone, which clashes mid-drain while the ring still holds the record
  and so reads again on custody firmware (`DeviceKind.carriesDrainIntoNewLife`), Android clashes at upload, after the
  ADVANCE, when the outbox is the only copy. Custody firmware's ring id makes the clash rare: only a reinstall. A
  re-band takes a fresh band (`Bands`); it moves the active life only when the clash is in it, so an older ring's
  pages never detach the active ring from its id.
- `settings/` is the iPhone's Settings logic, one file per job: `SettingsModel` is the one path that reads and changes a
  setting (asks first, shows the pick at once, puts it back with why), `SettingsMap` says where each is found,
  `SettingsStore` keeps the `phone.*` values this phone uses out of reach. A setting that needs a permission or an
  upload first is handed over with `carryOut`. A change whose answer was lost shows as not known (`shown` is null). A new row in `setting-rows.json` without a place fails `SettingsMapTest`.
- Sync on is his setting on the Mac (`phone.androidSyncOn`), read and changed through `SettingsModel`: the app follows
  Life's on every foreground resume without echoing the value back. What he sets here holds at once and is owed to Life
  (`PendantStore.syncOwed`) until Life has it, as is a sync already on before Life held the switch;
  `PendantStore.isSyncOn` is the copy a reboot reads. Sync starts again
  after a reboot or an update of the app only if it is on (`BootReceiver`) and Nearby devices is still granted.
- `SyncService` alone owns the pendant's link (`LinkKeeper`). Nothing scans but the choice of an Omi: a pending connect waits in the
  Bluetooth controller. It holds the link when INFO says the ring is written meanwhile (`OmiRingInfo.recordsWhileHeld`), copying
  every 5 minutes; an older Omi drops its audio while a phone holds it, so it is let go of between copies. Never
  subscribe to live audio to keep a link: it wakes the phone 50 times a second. A wakelock lasts only while a copy moves.
- `SyncService.start` is the one way in, from the app in front, `BootReceiver` (a reboot, an update) and `PendantPresence` (Android sees the paired Omi in range,
  even after it ended the app; its scan takes an address for a public one, an Omi's is random: not proved to see it). `UploadWorker` sends the outbox, whether or not the service lives.
- `PendantAlerts` decides what he is told about his Omi (the iPhone's `IncidentReducer` and `PendantChangeReducer`): each alert once, cleared only on
  proof that its problem is over. Those to come (10 minutes lost, a day without contact) wait in WorkManager and are said only if still
  true. An Omi never says it paused or stopped: those alerts are the Limitless Pendant's.
- The Limitless Pendant will be a second `serve` for `LinkKeeper` with its own codec, never a second service.
- Android gets no push yet (Life's pushes go through Apple). Every few minutes the service reads his thread and posts one
  local notification per answer to his asks he was not told of (`Told`, `ToldStore`). Never a card or an agent's own
  notice: some are quiet by Life's rules (sensitive, muted), and the wire does not say which yet. The screen in
  front tells too. A first look notifies nothing. What he was told belongs to the pairing, and pairing again takes the
  old one's notifications down. The app and the service share one connector client (`Store.api`): two refreshing apart
  would end the pairing.
- The brand is Life's (`assets/brand/tokens.css`, `.claude/skills/life-design/SKILL.md`): colours copied in
  `ui/Brand.kt`, the system sans to read, IBM Plex Mono bundled to count (OFL, licence in `fonts/`), no borders but the
  draft's dashed outline.

## Hand check on a real phone

1. Enable USB debugging on the phone, plug it in, then `adb install -r app/build/outputs/apk/debug/app-debug.apk`.
2. Open Life, tap "Pair", then "Scan the code" (or "Paste the link"), confirm "Pair this phone". The thread loads once Life is
   paired; an emulator reaches a Life on the Mac with `adb reverse` and a loopback link.
3. Open "Recorder", tap "Start syncing" and grant Nearby devices and Notifications. Keep the Omi near the phone and away from any other
   phone's Omi app.
4. Record a minute on the Omi, wait for a copy (up to 5 minutes): Recorder says "Copied N records", Queue goes to 0
   and Last upload shows the time.
5. On the Mac, `GET /sources/android-omi/ingest` shows `highestPage`. Transcripts follow once the server processes page
   sources (`docs/voice/processing.md`).
