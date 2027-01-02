# apps/android

The Android app: Life's phone, chat first. Three tabs once paired: Life (his thread: read, ask, open a card, with
one line at the top while something Life needs is broken), Messaging (his chats: read, send, mark, and read receipts where he allowed them) and Search (anything but his chats, `search/`; no swipe changes tab), with the pendant and Settings one tap
from each. Under it, it drains an Omi over Bluetooth, keeps each record on disk and
sends it raw to the voice server, which decides what is speech and what gets transcribed (`docs/voice/sync.md`, "Raw pages
from a thin phone"). Kotlin, Jetpack Compose, Android 13 (API 33) and later.

Android is the twin of the iPhone and Mac apps (`apps/ios/AGENTS.md`). Ship what a person sees on all three together, unless the owner approved a difference.

## How to

```sh
cd apps/android
./gradlew testDebugUnitTest assembleDebug       # as `.github/workflows/android.yml` runs it; needs JDK 17+ and the Android SDK
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

The SDK is found through `ANDROID_HOME`, else `~/Library/Android/sdk`. The gate (`bun run check`) never builds Android: the workflow does,
on a push to main that touches the app or what it reads (its `paths`). On a branch run it once, when the change is finished
(`gh workflow run android.yml --ref <branch>`), and not again after review fixes or a merge of main: main runs it anyway.

Pictures of the screens, for a person to look at: `gh workflow run android-pictures.yml --ref <branch> -f screens=MatterPictures` (GitHub's emulator, never the Mac), artifact `android-pictures`. Name only the classes in `androidTest/…/pictures` your change touches, separated by commas; `all` holds five machines for half an hour, so once at most, at the end.
Add one with a `picture(name, screen, shows) { the taps to it }` test in a class of `Pictures` (`app/src/androidTest`, as `ShellPictures`); what Life answers is `MadeUpLife(mapOf(tool to json))`, else its shared fixture.

The release build is minified (`app/proguard-rules.pro`): a class reached by name, reflection or native code needs a keep rule there,
and only `release/try.sh`, on the run's emulator, shows a missing one: main does it, a branch with `-f release=true`. `LIFE_FIREBASE_KEY` in the environment gives a build its pushes; without it there are none. Its version is Life's (`LIFE_VERSION`), and only GitHub signs it
(`docs/releasing.md`, "The Android app").

## Where things go

One package per feature under `com.ericedouard.life`, so a feature is added as files, not as edits to shared ones:

- `<feature>/`: its `…Route.kt` (its pages, wired to `App`), its screen, its model, its `…Store.kt`. Today `thread`, `cards`,
  `messaging`, `onboarding`, `evidence` (what a `life:` ref names, in Life's words), `people` and `matters` (a person's, an organization's or a matter's page, kept in memory only), `share` (what another app shared), `files` (what he puts in a field for his next ask, up to Life and back), `pairing`, `pendant` (with what drains
  and uploads its records), `settings` and `update` (Life’s own updates: the computer’s, followed by `HostUpdates`, and this app’s), `signin` (a card’s form for a site’s login, 1Password’s logins for it and the page that connects 1Password: what he types is in no saved state, record or log; the logins he saved on this phone, `SavedLogins`). `Pairing.kt` stands beside `Store`, in no package of its own.
- `answers/` decides what is sent in his name, and draws nothing: a card's shapes and rules, its answer, the queue, its words.
  Every screen and notification answers through `Answers` (`Store.answers`), the only caller of `answerRequestForOwner`.
- `shell/`: the tabs and the pages open over each (`TabbedPages`), a page's frame (`PageFrame`), the app's links
  (`LinkAction`, `LifeRef`) and what it says over any page (`News`). `toasts/`: the toasts. `ui/`: the theme, the brand, the
  look he set (`Design`) and the shared parts.
- `App` holds what outlives a rotation: the models, the open pages, the toasts, the words in each Ask Life field.
  `MainActivity` keeps only what needs an activity (permissions, links, coming to the front).
- `Store` only joins the features' parts, all over one preferences file. A value that ends with a pairing starts its
  name with a prefix listed in `PairingStore.OF_PAIRING`.
- `<feature>/<Feature>API.kt`: a feature's calls, as extensions of `LifeAPI`, and the shapes it reads. `connector/` holds only the transport (`LifeAPI`, `MCPClient`, `LifeOAuth`) with no imports from feature packages.

A new page is a class of `Page` in its feature, opened with `app.pages.open`; a `life:` kind with a page of its own is one
more case of `pageOf` (`App.kt`).

## The shell

- A page is pushed on its tab's stack, the pendant and Settings too: nothing draws over the thread but the toasts, and
  `ToastHost` alone draws them. Any screen posts one through `app.toasts`. Backup says itself that the computer is out of reach, so that toast waits undrawn there (`saidOnPage`): it would cover the key. A page leaves room for one that stands (`ToastRoom`).
- Only the thread in front tells (`TabbedPages.isThreadInFront`): a page over it, another tab or the app away, and what
  it reads still counts as untold. Uncovered, it reads again at once. A notification opens `ScreenLink.THREAD_LINK`.
- A link navigates, never acts. One stamped for another pairing opens nothing, nor does a ref holding words or an address
  (`LinkAction.isPlain`): Life repeats a ref it does not know, and any page can send one. In Life's words only web, mail, phone and
  `life:` addresses are links, and a pairing link there does nothing.
- One read that failed says nothing: the second in a row does, by a toast while Life is out of reach
  (`ThreadModel.outOfReachSince`), else by a line over the page kept (`staleBecause`). A phone with no network
  (`PhoneNetwork`; a VPN alone is none) is out of reach at once and says "You’re offline"; with one, it is the computer that isn’t answering.
  The toast counts his answers that wait, then those that went. Each new network reads the thread at once.
- With sync on, the service tells him by one notification that his computer stayed silent for 2 minutes with the phone online,
  and by its replacement that it is back (`ComputerReach`, the iPhone's `MacReach`). A proxy that answers 502, 503, 504 or 530 for it
  counts as silent. With sync off nothing watches, and what was told is forgotten.
- `ReadCache` keeps the last answer of a read worth showing before Life answers (the thread, the look), per pairing: another
  pairing's is never read and goes as the pairing does. A pairing unread drops nothing. What waits to be sent never goes there.
- His chats stay in memory only (`messaging/Chats`): no chat goes into `ReadCache` without a line in `SECURITY.md`. A changed list
  has a new version, and then every page shown is read again and swapped at once. The tab's count is Life's own.
  While Messaging is in front one held `events/poll` of `chat.changed` says when to read (`Chats.follow`): its cursor is asked before the list and kept only
  once the list was read. Elsewhere the list is read once a minute. Nobody says when typing stops, so it ends after 15 seconds.
- An open chat (`messaging/ChatPageModel`) keeps every page read; a change reads its newest page whole and folds it in, and with nothing in
  common that page stands alone, so there is never a hole. Its list counts from the foot (`reverseLayout`, keyed by
  message), so older messages move nothing; only his finger, a jump, or a new message while he is at the newest does.
- His marks (`messaging/ChatMarking`): one tap is one change in Life, shown at once and taken back with why; the taps lie over what Life said (`Taps`) until
  a read begun after the save, each list and page dropping its own. Out of reach nothing is asked, nor kept for later.
- A chat is read once its newest message is on screen with the app in front (`ChatPageModel.keepRead`), at most every 2 s. A read receipt goes only where his
  switch for the network and the chat both allow it (`readReceipt` alone makes one), and is that chat's read in Life too: never both calls for one chat. One
  Life answered, or that may have gone, goes again only by his tap (`Chats.receiptsGone`): until the app closes, reading that far again is Life's alone. A sheet or menu over the chat is no reading.
- A failed read is asked again only by a tap, a wait or a successful read: never by a layout change it caused itself. A poll waits 0 only while something is owed.
- A face is `ui/Face`; a network's mark comes from `assets/marks/networks`, packed as the app's assets.
- Life's words are Markdown: `Markdown` reads them (the iPhone's `ContextMarkdown`, same cases), `MarkdownWords` draws them. Their
  links are made by `linkTo` alone (`Words.kt`), which says where each really goes; HTML is text and an image a link, never fetched. What someone else wrote (`evidence`) is drawn by
  `WrittenWords`, as written but for the marks that turn text around.
- Words Life wrote and he taps go under a tapped key (`AskKey`): by its start Life never takes them as his word to send, delete or publish. A
  question's key is its entry's, the same on each phone, so it is answered once. A new tap that sends words uses one.
- The look follows his design catalog (`Design`, checked against the iPhone's `design-basics.json`) and the brand
  (`Brand`, checked against `assets/brand/tokens.css`); colours are never Material's own.
- Every icon button has a spoken name, every heading is one, a gesture has a spoken action too, and what stands side by
  side stacks in large text (`isLargeText`). Haptics go through `LocalHapticFeedback`, which his switch turns off.

## Setup

- Setup opens once, at the first pairing, in place of the tabs (`onboarding/`): `Setup` holds which steps are left and the
  way through them, `SetupRecord` what he answered, kept by the phone and not the pairing.
  A phone paired before setup existed finds it in Settings only.
- A feature adds its step as a `SetupStep` in its own package, listed in `App.setup`. It says only what the app does
  today, and uses `AskPermission` for a permission: Android asks twice, then only its Settings can allow it; a question closed unanswered counts for nothing (`PermissionRefusals`). Health Connect never says it stopped asking, so one refusal there leads to its settings, and a failed read is neither (`HealthAccess`).
- "Not now" leaves a step in Settings' "Set up your phone"; "Not now" from there is for good, except on
  the pendant's: only "I don't have one" ends it. A permission is asked by its step alone, never beside another.
- On a thread Life says is empty it asks its first question (`Setup.isInterviewing`), until his first words there or "Later"; words sent under it go from the screen `INTERVIEW_TAB`.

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
- `connection/` asks each half whether it works (`ConnectionCheck`: his thread, the voice server's `/switches`) as Settings'
  Connection opens and on Check now, line by line; the first line that failed is the last one shown.
- `connector/` is Life's connector transport, ported from the iPhone's `LifeConnector`: `LifeOAuth` (discovery,
  registration, PKCE, the pairing code as the approval, refresh), `MCPClient` (JSON-RPC tool calls and `events/poll` over POST, JSON
  or SSE, one retry after a 401, refreshes one at a time), and `LifeAPI` (whose `…API.kt` extensions live in each owning feature package). `LifeWireTest` decodes Life's real answers in `fixtures/wire/life/`;
  `ConnectorTest` runs the sign-in and calls against a made-up Life on the loopback.
- `answers/` ports the iPhone's `LifeActions`, `ActionRuns`, `AnswerRoute`, `AnswerTaps`, `QueuedAnswers` and the rules of
  `RequestForOwner` and `Need`; its tests are the iPhone's cases, on the same fixtures. Change both or say why not.
- `thread/` ports the iPhone's `LifeThreadState` (`ThreadModel` is `LifeThread`): Life's record beside this phone's own asks, with
  the iPhone's cases as its tests, run over the real client against a scripted Life (`ThreadKit`). Never test it on an error
  the client cannot make.
- An ask is on disk before it leaves (`PhoneSide`) and keeps one key through every repeat and restart; Life's word on it makes the
  next try a new ask. From before its call leaves until Life's own result it may have gone (`ThreadEntry.mayHaveGone`), whatever a
  later try meets: it keeps its key, and is stopped, never let go. Its Stop is owed (`PhoneSide.owedStops`) until Life confirms it, and the ask is
  never sent again meanwhile. One that never reached Life waits. All go through one door, in the
  order he wrote them (`ThreadModel.sendWaiting`), each once the one before is Life's. Nothing is tried again while the app
  is behind: the read of his coming back sends it. Life's record takes an ask over in the same row, matched by its key, never by
  its words or its time.
- What Life is at work on for another phone is seen only by reading again: every 10 seconds while `isFollowing`.
- `ThreadScrollState` alone says how the thread scrolls (`docs/design/thread-scroll-acceptance.md`): its rows run oldest first, so
  what grows below or is read above never moves what he reads. A streaming answer draws only its own row again, and the last row
  is always the list's last item: what stands under it is drawn inside it. A row never changes for what comes in above it: the gap
  and the day over the next row are drawn under it.
- In a field each key keeps its own place, and what fills the field never moves one under his finger: a second tap never sends or stops.
- `Shortcuts` are what the app's icon offers when held; Ask Life among them is also Life's place in the share sheet's top row. One that acts starts an activity no other app can (`SyncNowActivity`): a `life://` link only ever navigates.
- What another app shares goes through `App.share` to `SharedInbox`, on disk, then into the thread's field, unsent: not over setup, nor while a pairing link is on its page (`canTakeShares`), for "Try again" there empties every field. A share is removed only once the field's words are on disk.
- `files/`: `FileIntake` copies what he picked, took or shared into the app at once (only another app's `content:` addresses, a
  picture shrunk as on the iPhone); `FileTray` keeps it on disk by field and pairing until an ask carries it, and sends it up by
  `POST /files`: the same bytes are one file for Life, so a cut one goes again. An ask leaves only once Life has every file. The names other apps give are
  words, never paths. `ThreadModel.pagesRead` moving is what starts again what waited for Life.
- `FieldWords` holds the words not sent of every Ask Life field, on disk as he leaves the app and as he sends. `PhoneNotes` tells Life the page he
  opened and a permission that changed, with his next words only.
- An answer that may have gone offers Check (`Answers.checked`): Life's read showing the card open with no answer held settles it,
  and only that brings Send back.
- An answer names the version of the card drawn. Its key is made at the tap and kept on disk until Life gives a result
  (`AnswerTaps`), so a retry, even after a restart, is the same tap, which Life answers once. A connection that broke
  repeats it; a silence once it left (`LifeError.TimedOut`) never does. A send that may have gone is never offered or sent
  again (`mayHaveGone`), and never shown as sent: Life's own record beats this phone's last try.
- A run of messages that stopped partway offers nothing more from its card (`isSentInPart`): the rest goes by the Send of the card Life
  asks for it, which shows exactly that. The iPhone's Try again (`retried`) answers that card from the first one instead.
- Out of reach, only his word about himself waits (`AnswerQueue`); a send, a sign-in, a check of him or a draft's change is off
  (`SendTap`).
- A chat draft is changed in its chat's composer (`DraftEditorField`, on the chat page and the draft's own): it has no send path, so
  nothing typed there can go to the person. Words said for a draft stay with it (`isPinnedTarget`), and those of a draft that
  went wait in `ComposerStore.stranded` to be copied. Which draft his own message removes is `ComposerStore.removes`.
- A draft he discards leaves every page at once, and `Discards` gives it to Life only once its Undo is over or he leaves the app: an
  Undo reverses nothing. Then his answer's own state says whether it is gone. Life's record of an answer takes the phone's copy
  away (`Answers.saw`), so a card he opens again from another device is open here.
- `ownerVerified` goes only as an `OwnerProof`, which only a check that passed makes: a pass itself (`SaysItIsHim`) can't be made elsewhere without opting in. `OwnerPrompt` is that check: Android's own prompt over
  `MainActivity`, one at a time, each hearing only its own end. What passed counts for the card he tapped alone: `Answers` looks at the
  card as it stands (`cardNow`) before it sends. Unlocking his computer runs through `UnlockStore` (`BIOMETRIC_STRONG` + `CryptoObject` over the Mac link).
- A send is offered only when the screen draws every field that goes out, verbatim (`DRAWN_DRAFT_FIELDS`, beside
  `DraftBlock`): a draft holding any other (a field added later) says "Review and send
  on your computer". Add a field there only with its drawing. Whom an `@name` notifies is not drawn apart: Life refuses a name that is
  not theirs as the card is asked (`mentionProblemOf`).
- Both pairings live in app-private preferences, sealed by a Keystore key (`PairingStore`, `Kept`, no backup). Life's has a pairing id new on
  each pairing: every call, refresh and clear is bound to the pairing it started under (`TokenStore.swap`), and
  pairing again drops the thread and what was under way.
- What the Keystore cannot open now, or was written in a shape or with an address this version does not know (`unknown`), is `unread`, never "none": nothing is written, erased or called "Not paired" for it. A
  key is dropped only as he pairs, when it fails and another key works (`Seal.renewIfBroken`).
- Saved logins and payment cards (`SavedLogins`) have one Keystore key of their own (`KeystoreAesGcmKey.savedLogins()`), which asks for his check at each use and dies with
  the screen lock: they are then dropped, and said gone. A Keystore that only fails now drops nothing.
- `api/` is the voice server's client, generated at build time from `apps/voice-server/openapi.json` cut to the one call the
  phone makes, the page upload (`api/build.gradle.kts`, `trimSpec`): the whole contract doesn't compile in Kotlin.
  Nothing generated is committed: a contract change needs only a rebuild.
- Read `docs/voice/research/omi.md` before any Omi work, and `docs/voice/research/pendant.md` before any Limitless work.
- `Omi.kt` ports the ring commands and notifications of the iPhone's `Omi.swift`; both test suites read
  `fixtures/wire/omi-ring.json`, so a drift fails the Android run. The phone never reads inside a record; the server does.
- Each Omi is its own source, `android-omi-<its address>` (`Uploader.sourceOf`), whichever phone holds it: never the iPhone's
  `omi-pendant`, never one per phone. The server hears a source as one recorder in order, and keeps each Omi's speech apart
  (`isOwnRecorder`, `@voice/db`). A waiting file's name carries its source. What went to `android-omi`, once every Omi's, stays there (`PendantStore.sharedThrough`). Page indices are the flash life times 2^40 plus the
  ring number; a new ring id (custody firmware, 3.0.24) or a write number at or below the newest stored record starts
  a new life (`PendantStore.newLife`).
- `RingDrain` copies window after window from the ring's oldest record, and frees (the ACK) only up to `DrainedRun.advanceTo`: one
  past the run of records the outbox fsync'd from the window's start, never across a hole, as ADVANCE_ID with the ring's id
  when INFO names one. The next window waits for the ACK. CLEAR is not representable. A ring without an id frees records on
  delivery anyway (the owner accepted that risk: if the phone dies in a copy, what came since the last flush, about a second, and what
  Bluetooth still held is lost, never a whole window); its windows stay as large, for each stop lengthens a copy during which it may drop audio. `FakeOmi` is the firmware's side in tests.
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
- Settings' pages are `SettingsPathPage(path)` and, for one setting or a few read as one, `SettingDetailPage`; a tap or a link opens
  them through `App.openSettings`. A new page is a case of `SettingsPathContent` and leaves `isBuilt`'s list: until then no row and
  no search leads to it. Every row shows `SettingsModel.shown`, never `setting.value`; a value not known
  says nothing on a row, and `Setting.CANT_TELL` on its own page.
  "Are you sure?" (`SettingsQuestion`) shows over a `SettingsPlace` alone, and leaving Settings is a no. Pairing is its own `PairPage`.
- The look (text size, spacing) is Life's design catalog: `Design` holds every basic of the shared `design-basics.json`, which the build puts in the
  app, and `DesignBasic` names the ones Android draws. Settings offers them all and says which Android doesn't show yet. `LookChanges` sends his changes in order.
- Light or dark is Android's own night mode for the app (`FollowAppearance`), never a second theme state.
- `settings/` is the iPhone's Settings logic, split into top-level routing/core (`SettingsModel`, `SettingsMap`, `SettingsRoute`, `Setting*`, `Automation*`, `Instructions*`) and subpackages `settings/ai` (with shared `AiCatalog`), `settings/agents`, `settings/networks`, `settings/privacy`, and `settings/phone`: `SettingsModel` is the one path that reads and changes a
  setting (asks first, shows the pick at once, puts it back with why), `SettingsMap` says where each is found,
  `SettingsStore` keeps the `phone.*` values this phone uses out of reach. A setting that needs a permission or an
  upload first is handed over with `carryOut`. A change whose answer was lost shows as not known (`shown` is null). A new row in `setting-rows.json` without a place fails `SettingsMapTest`.
- `InstructionsModel` is the one path that reads and changes what he told Life in his words (exceptions, defaults, earlier ones): one change at a time,
  sent once; an answer lost is settled by what Life holds, read before anything more goes. New words for a line with an effect or an end go to Life as an ask.
- The automation level is four settings under one name: `AutomationModel` changes them as one (`SettingsModel.changeTogether`), and offers Life's own Undo, sent back as it came, on that visit of the page alone.
- `AgentsModel` reads and changes his agents. A change is under way until Life's own read shows it (`watch`, while the page is in front): a move by the ask Life gave it, a lost answer by how the agent stands. Stopping one never waits for its move. With the service off Life may name no agent: that is said, never "None yet".
- AI usage draws T3's own readings (`AiOverview`): a share not known is null, never full nor empty. `SettingSwitch` is one tap to another account with Undo, for that visit of the page alone; `SpendingModel` keeps what Life used, by month. `AiChoicePages` marks an AI first and uses it on a second tap, through the same `SettingSwitch`. `AiAccountActs` sends an act on an account once (a spent reset can't be put back): one that may have happened holds back the next until T3 has read the account again.
- `NetworksModel` holds how each messaging network stands and how its drafts tell him; `MessagingNetwork` joins that with its sign-in (`Integration.setup`). One he turned off, or never set up, is never flagged.
- `ChatFiltersModel` holds his chat filters and what each keeps out: one change after the other, each sent once, then Life is read again.
- `NetworkSignIn` signs in to one, a step at a time, while its page is open. What he types stays in memory until it is sent, once; only a wait, which carries nothing of his, is asked again by itself.
- `voice/` is what his computer knows of his voice: `OwnerVoiceAPI` calls the voice server's `/owner-voice` routes by hand, over
  the pairing's own way (`Store.ownerVoice`), `OwnerVoice` keeps the answers for every page, `NewVoicesAPI` and `NewVoices` keep `/new-voices` clips and words strictly in memory (never disk, HTTP cache, logs, search, or agent context, and never requested while `voice.keptVoices` is `"everyone"`), and `PlaybackStore` plays clips from memory or `ClipAudio` (a 404 on `/transcripts/{jobId}/audio` shows "Audio not kept" with no retry; saving a stricter Recording privacy choice empties `ClipAudio` alone).
- Sync on is his setting on the Mac (`phone.androidSyncOn`), read and changed through `SettingsModel`: the app follows
  Life's on every foreground resume without echoing the value back. What he sets here holds at once and is owed to Life
  (`PendantStore.syncOwed`) until Life has it, as is a sync already on before Life held the switch;
  `PendantStore.isSyncOn` is the copy a reboot reads. Sync starts again
  after a reboot or an update of the app only if it is on (`BootReceiver`) and Nearby devices is still granted.
- `SyncService` alone owns the pendant's link (`LinkKeeper`). Nothing scans but the choice of an Omi: a pending connect waits in the
  Bluetooth controller. It holds the link when INFO says the ring is written meanwhile (`OmiRingInfo.recordsWhileHeld`), copying
  every 5 minutes; an older Omi drops its audio while a phone holds it, so it is let go of between copies. Never
  subscribe to live audio to keep a link: it wakes the phone 50 times a second. A wakelock lasts only while a copy moves.
- `OmiCopies` is one Omi's copies around the ring: stored, settled and sent on before its battery and version are asked for. `pendantKeeper` joins the
  link to the page and the alerts. Both are tested without Bluetooth (`OmiCopiesTest`).
- `PendantStatus` holds facts, `PendantReading` turns them into one line and the problems (the iPhone's `CaptureCondition`), `PendantSheet` draws them. A new problem is
  one case of `PendantProblem`, with what it means, what to do and its fix. Neither the page nor an alert says what only the pendant knows: that it records, or keeps what it recorded. While the page is in front, a held link is copied every 10 seconds (30 in battery saver);
  an Omi that is let go of is never connected to more often, unless he taps Sync now (`NextCopy`).
- `PendantWidget` is the pendant on the home screen: `PendantGlance` shortens the same reading. The app draws it as that changes; the launcher reads resources alone, so its colours are a tested copy of `Brand`'s.
- `SyncSwitch.access` is Nearby devices for the page and setup alike: refused once, Android still asks; refused for good, or taken back with sync on, only its Settings help (`NearbyAccess`).
- `PairPendant`, on its page and in setup alike, finds the pendants near and he always picks, even when one is heard; `SyncSwitch.pair` is the one way a pendant becomes this phone's. Android's companion question comes before the sync service gets his pick: an Omi
  already connected no longer advertises, so it couldn't be found for it. Paired means it answered (`PendantPairing`).
  A Limitless Pendant is bonded first (`bond`), as he picks it: Android alone shows and keeps that bond, and forgetting the pendant leaves it. `forgetPendant` is the phone's
  side alone: nothing is ever sent to the Omi, and what waits on the phone still uploads. `PendantLight` is the one table of its lights. A bond that is gone is ended the same way, by "Pair again".
- `OmiUpdater` is an Omi's one firmware update, each step taken by the loop that owns the link: a whole copy, model, version and battery read on
  that link (never remembered ones), the link let go of, `McuMgrUpload`, then the version on a new link. Only that version says how it ended.
  An `OmiImage` exists only of the released bytes. The rules are in `OmiUpdate`; no way back exists, so in doubt it doesn't start.
- `SyncService.start` is the one way in, from the app in front, `BootReceiver` (a reboot, an update) and `PendantPresence` (Android sees the paired Omi in range,
  even after it ended the app; its scan takes an address for a public one, an Omi's is random: not proved to see it). `UploadWorker` sends the outbox, whether or not the service lives.
- `PendantAlerts` decides what he is told about his Omi (the iPhone's `IncidentReducer` and `PendantChangeReducer`): each alert once, cleared only on
  proof that its problem is over. Those to come (10 minutes lost, a day without contact) wait in WorkManager and are said only if still
  true. The day counts from the last records copied, never from an answer alone. A pendant is restarted its own way (`PendantKind.restart`): a Limitless one
  held through purple erases itself. One he paused is never missed, however long: no alert but the pause itself. An Omi never says it paused or stopped: those alerts are the Limitless Pendant's.
- The Limitless Pendant is a second `serve` for `LinkKeeper` (`LimitlessCopies`), never a second service. `Limitless.kt` ports the iPhone's
  `PendantProtocol` on its fixtures; a command that erases, resets or unpairs is not representable. Its link is held for good: the clock is
  set, its pages asked for once, and each new one comes by itself. One is freed only once fsync'd here (files found at a start
  are forced to disk first: a killed app may have left them in memory), every 25 pages and at each look, never across a hole: a missing page is asked for once more, then the link starts over. A page nobody can read is kept, uploaded and
  freed like any other; the server marks the gap.
- Its source is `android-limitless`, on the shared timeline. Its outbox entries carry a length, for its pages vary. Each page goes up with the time it
  opened (`startMs`): its uptime plus the offset of the first page opened after this phone set its clock (`LimitlessClock`). Until that page
  comes, those of the same start wait while this phone still holds that Pendant (`isAwaited`), and the page says why: the server keeps the first copy it gets. Other bytes at a page held here, or another
  flash identity in its device info, start a new flash life.
- He pauses it with the Recording switch (`RecordingControl`, the iPhone's with its tests): done only once its status, asked for after the command,
  says so; refused or silent for 10 seconds is said as not confirmed, never as done. It also reports "not recording" in plain silence, so that
  alone is never called a pause. A switch moved with no link up is not kept for a later one.
- A short press (one Omi tap) pauses nothing. `PressGate` filters Limitless status replays. `Presses` remembers each pendant's
  last event and suppresses repeats less than 1 s apart before assigning an id. `PressCoordinator` saves it before showing “On it” on Life’s working line and
  asking from up to 30 s of live audio. `Uploader` sends the same id ahead of recordings. A listening wake holds the press until
  a wordless `markedWakeEnd: noRequest` releases it. Drop unresolved holds after a refused mark and fresh history, or after 24 h.
  Keep waiting and held presses across re-pairing only for the same server and verified computer key.
  A failed press never blocks recordings. Omi taps go to `GattLink.hear`, separate from ring answers.
- It takes one Bluetooth bond at a time: `BondLost` when this phone has none, `NoAnswer` when another device holds it.
- `push/` receives Google's pushes, which hold a kind, a level and ids, never a word (`Push`; never log more). `PushWake` does what the
  service does every few minutes: it reads his thread (`Store.tellNews`), which notifies what he was not told, so a push that comes twice or late tells nothing twice.
  No answer in 8 s of Google's 10: the kind's fixed words stand in (`StandIns`), until a later read takes their place without a second sound. With his thread in front, that
  reads and nothing is notified. `PushToken` is the one use of Firebase: no token before he is paired and lets Life notify, deleted when either
  ends, before another computer gets one, and never on a phone without Play services. A push counts only while the token held is this pairing's. Firebase starts nothing by itself (the manifest), and no other product of it is added.
- The read posts one local notification per answer to his asks he was not told of (`Told`, `ToldStore`), never an agent's own notice, and one per card
  Life lets ring by its `pushLevel` (`CardsTold`: `none` is seen and never rings, no level is not decided yet and not seen). The screen in
  front tells too. A first look notifies nothing. What he was told belongs to the pairing, and pairing again takes the
  old one's notifications down. The app and the service share one connector client (`Store.api`): two refreshing apart
  would end the pairing.
- A card's notification (`CardNotification` its words and buttons, `SystemCardNotices` the shade) answers through `CardTaps`: it reads
  the card again and answers only the version it showed, through `Answers`, once. A button stands only when all its words are measured to show;
  one that needs more than the tap opens the card, and a card that checks him, signs him in or unlocks his computer is never answered there. All but Later need the unlocked phone, checked
  again at the tap (`CardTaps`) and waited for up to 3 s (`isUnlockedSoon`: a tap on the lock screen comes before Android's lock is gone): an app with notification access presses a button without Android's own check. Android draws every button under a banner's one cut line, even with a layout of the
  app's own, so the notification that has them never alerts (`GROUP_ALERT_SUMMARY`): a second one without buttons does, for a few seconds, and only for the loudest new card of a read.
- A reminder's ring (`WireEntry.reminder`) is one notification per reminder, its newest ring's, until he answers it or it no longer matters; Done and
  Later there and in the thread (`ReminderAnswers`) are `LifeAPI.answerReminder`, which names the ring, so a late or repeated one changes no newer ring.
  A reply typed on a notification goes through `ReplyActivity`, not exported, into the app's own `ThreadModel.ask`. Both ask again whether the phone is unlocked. Of what comes together only one rings, a reminder first.
- The brand is Life's (`assets/brand/tokens.css`, `.claude/skills/life-ui-ux-design/SKILL.md`): colours copied in
  `ui/Brand.kt`, the system sans to read, IBM Plex Mono bundled to count (OFL, licence in `fonts/`), no borders but the
  draft's dashed outline.

## Hand check on a real phone

1. Enable USB debugging on the phone, plug it in, then `adb install -r app/build/outputs/apk/debug/app-debug.apk`.
2. Open Life, tap "Pair with Life", then "Scan the code" (or "Paste the link"), confirm "Pair this phone". Setup opens once Life is
   paired, then the thread; an emulator reaches a Life on the Mac with `adb reverse` and a loopback link.
3. In setup allow Notifications, then pick Omi, "Pair a pendant", grant Nearby devices and pair yours (or later: Settings, Pendant). Keep the Omi near the phone and away from any other
   phone's Omi app.
4. Record a minute on the Omi, wait for a copy (up to 5 minutes): the page says "Synced", "To this phone at" the time, Waiting to upload
   goes to Nothing and Last upload shows the time.
5. On the Mac, `GET /sources/android-omi-<the Omi's address, lower case, no colons>/ingest` shows `highestPage`. Transcripts follow once the server processes page
   sources (`docs/voice/processing.md`).
