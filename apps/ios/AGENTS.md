# apps/ios

`Life/` is the SwiftUI app: one `@Observable` store per feature, the long-lived ones built at launch. `Kit/` is the
Swift package with everything that doesn't need UIKit, so it builds and tests on the Mac in seconds. `Watch/` and
`Widgets/` are the glances; `Share/` is Life in the share sheet, which hands what he shares to the composer through the
app group (Kit's `SharedInbox`) and links no connector; `Shared/` holds code and copy that the app and its extensions share. `LifeUI/` is the
static framework of the card UI the app and the expanded notification both draw (type, motion, glyphs, Life's words,
a card's parts and its draft), with `Shared/Palette.swift` and `Shared/Metrics.swift`; anything either uses from it is
`public`. `project.yml` generates the gitignored `.xcodeproj`, all but its tracked `Package.resolved` (the pinned packages). Life's answer blocks live in
`Life/Blocks/` (`QuestionsBlock`, `RichVisualView`), with contact/place answers in
`Life/Thread/`, items/pictures in `Life/Items/`, and settings in `Life/Settings/` (`Thread/BlockView.swift` switches
over them); a card's parts live in `LifeUI/CardBlocks.swift`, drawn by its one body, `LifeUI/RequestCard.swift`.

What the phone shows and how it behaves is in `docs/product.md` ("The phone") and the dated picks in
`docs/design/philosophy.md`; this file keeps the rules for its code.
This code builds the iPhone and the Mac app; Android (`apps/android/AGENTS.md`) is their twin. Ship what a person sees on all three together, unless the owner approved a difference.
`apps/ios/Life/` also builds the Mac desktop app (Mac Catalyst): keep shared logic and views in shared files, put platform-only UI/services in sibling `Phone/` vs `Mac/` folders (never `#if targetEnvironment(macCatalyst)` in `apps/ios/Life/`, enforced by `scripts/gates/ios-destinations.test.ts`), and check whether `Mac/` needs wide-pane, keyboard, hover, or copy treatment whenever editing shared UI or `Phone/` seams (`/unlock`, `/admin/run`, and `/computer-screen` stay permanently phone-only).

Once paired and past onboarding, `RootView` draws the tabs (Life, Messaging and Search; never before, so no tab bar in
onboarding). With no system vertical bar on the side (every pose but the Duo on its side or folded and held sideways, where the system's tabs sit in that bar; never a sidebar) every page stays mounted in `TabStack`, which shows one and hides the others (the system's `TabView`, kept for that side bar, takes a page out of the window at each tap: three times the work), over Life's own `CompactTabBar` under the field, drawn once over them (`CompactTabs`, so its pill slides between tabs) in the room each tab keeps in its own bottom bar (`CompactTabsSlot`; which tabs
show is `TabbedPages.tabsShown`: none from the keyboard's `willShow` notice (never the field's focus, which comes a beat earlier) to its `willHide`, while Life's field is focused with no software keyboard (a hardware keyboard, dictation), or under a page that `hidesTabs`). The Life tab keeps a `NavigationStack` (iPhone Duo's vertical rail stays native): `ThreadView` is its root (a pure, continuous bottom-anchored chat with automatic scroll-up pagination via `read_life_conversation(before:beforeId:)`), and
Asks, Matters, Profiles and files (`FilePage`: a photo drawn at once with pinch zoom, anything else Quick Look) are pushed on it (`OutsideThreadDoor.lifePath`, `OverlayPage`; `TabbedPages` keeps each tab's path, `lifePath` and `messagingPath`; `MessagingTab` binds its own stack to `messagingPath`), all under the one
`AskField` (`.safeAreaBar(edge: .bottom)` on the thread and on each pushed Life page but a file's, which keeps the field's words for the page below: `fieldPages`). No custom transitions: a page opened from a row zooms out of it (`pageZoomSource`, `.navigationTransition(.zoom)`), others push; the system draws both and their swipe back. Search (`Life/Search/`) is the third tab, on its own `searchPath`: his computer's four reads (`search_phone`'s tiers) join what the phone holds in Kit's `SearchBoard`, which alone decides what shows and when it is settled; chats are never in it, its last row hands his words to Messaging (`searchChats(for:)`). No swipe changes tab. A chat page hides the system's bar for its own header, so it lets the system's swipe begin itself (`ChatPageBar`). Each page follows the keyboard by itself, natively; hidden, it doesn't (`TabStack`). A tab reads whether it is in front through `tabRoot`, never in its own body, and the root hands closures down once made (`RootLinks`): either one drawn again draws every mounted page at each change of tab. What the phone holds is looked through off the main thread (`HeldFinds`): nothing per letter runs on it. A zoom source never sits in a `GlassEffectContainer` nor inside a `ToolbarItem` (the system finds none, and the page grows from the middle of the screen), nor on one (the system hides the item while its page is up, and the Back that takes its place with it): a bar's button uses `zoomPlace` and `BarZoomSources`. A place in Settings tapped in the app opens as its page (`OutsideThreadDoor.openSettings`, `openPage`), never the Settings sheet, which is for links from outside.

Everything over the thread (pushed Asks/Matters/Profiles, Settings and a setting's info sheet, Pendant and its sheets, confirmations, Files picker) is a case of `Root/OutsideThread.swift`, opened through `OutsideThreadDoor` and presented there alone. The Messaging tab is the door's second holder: its pages (a chat page and what opens from it) are cases of the same enum on `messagingPath`, so opening a page of the other tab selects that tab, and a chat page is never in `lifePath`, never a field page and never asks Life, with two exceptions: the sparkle in its composer asks Life for a draft for that chat (`DraftReplyAsk`, `ask_life`; what he picks or types when Life suggests what to write goes the same way, `DraftReply.write(about:)`), and its own draft's change (the sparkle in the draft's row: a chip, or typed in its composer) answers that draft's card with `revise` through `answer_request_for_owner` (`ChatSends.reviseDraft`), never `ask_life`. The door's pages per tab are Kit's `TabbedPages` (`Navigation/`, beside `AppTab`, `launchTab`: back from 5 minutes or more in the background the app opens on Life, sooner on the tab it left; a link or push picks its own tab). The thread and every pushed page stay mounted together, so a screen-wide event (the keyboard opening) acts only where `\.isTopLayer` is true. Rows like `ItemRow` draw in both; a thread-only effect checks `\.isInThread`, and new `ThreadRequests` state resets in `startOver()`.

An open chat draft's own page (`RequestForOwner.chatPage`) has that chat's `ChatComposer` in place of Life's field (`ask:`; it reads the draft from the card, waits for the chat's read before it sends, and opens the chat after). Words written for a draft never reach a chat's slot: when the draft goes they wait in `ThreadRequests.strandedEdits`, and a dictation lands only in the field it was said for (`Dictation.claimLanded`). Which draft a message he writes would remove is `ComposerStore.removes`; which ones a message he sent took the place of, from his tap, is `ChatSends.takesPlace`.

Sending in `AskField` while any other Ask, Matter or Profile is open goes through `LifeThread.tell` (that matter's worker when
it has one, else Ask Life with the item), then `door.closeOverlays()`. A draft's pencil (his words, one message at a time) and sparkle (what Life should change) use the field of the page they are on, the app's
one text input (`ThreadRequests.draftEdit`: `answer_request_for_owner` `edit`, or `revise` under "What should Life change?"). Its words and keys are `AskComposer` (`Life/Field/AskComposer.swift`); which
key shows and when the words take their own row are Kit's (`Composer`). Each attachment uploads to Life's `POST /files`
the moment he picks it (`AskAttachment`: photos as JPEG 0.8, long edge at most 3072 px, any other file cloned as it is, never
held in memory), through the app's one queue (`LifeStore.uploads`, Kit's `Uploads`), so leaving a page stops nothing; its tile alone reads `Upload.share`. The phone's copy
(`LifeStore.keptFile`) goes once no entry of `read_life_conversation` shows it.

His computer's screen (`Life/ComputerScreen/`) is a cover: Kit's `ComputerScreenView` holds the view (its phase, numbered batches one at a time, acknowledgements), `ComputerScreenHands` turns gestures and keys into input, and both calls go straight on the Mac link (`MCPClient+ComputerScreen`), never through `URLSession`. Settings > Computer's laptop shows stills of it (`ComputerStill`, Kit's `ComputerStills`): one request at a time, only while that page is in front, in memory only. Opened for a card (`ComputerScreenPresentation`, whose `computerScreen(isOutOfReach:)` alone decides when a tap or push skips the card's page) it frames the option's `computerFocus` (`ComputerScreenFocus`), takes the card's one plain answer as Done, and reads the card every 2 s while open: only a withdrawal with nothing in its place says Solved (`ComputerScreenCardEnd`).

A pill answers by its option's id, never its words (`AnswerPills.Answer`). A failure shows Kit's line as is
(`ActionFailure.line(sends:checking:)`); what an answer did reads from Kit's `AnswerOutcome`. Life's own checks answered stay
settled in place (`ThreadRequests.keepAnswered`). A matter's holder goes through `correct_memory` `matter-holder`.

`LifeThread.scroll` owns explicit scroll jumps (`.bottom` or `.entry(UUID)`); `ThreadView` anchors to `.bottom` for initial offset/alignment and uses `keepsBottomOnSizeChange` for `.sizeChanges` so scroll-up pagination and streaming never fight each other.

A chat row draws at its final height from its data: anything it loads later (a thumb, a GIF, a link's picture, a
translation) draws into room already reserved, never growing or shrinking the row. A chat's messages are a plain `VStack` at their real
heights, never a `LazyVStack`. A translation still being made keeps the room of the words it translates, whoever makes it (`TranslationComing`). A picture's tile is `ChatTile`'s alone; loading, loaded and failed draw in it.

`LinkAction` (Kit's `Navigation/`) decides what a link does: one pairing at a time. A file a page shows that needs a URL (a card's file, a GIF, a `video` sticker) is that page's temp file (`PageTempFiles`): the door's close paths delete it, a tab switch keeps it, launch sweeps what is left; a photo stays in memory. Sheets are centred, the system's default: no `presentationPlacement` (`.leading` is missing on iOS 27.0 and crashes). Actions go through `LifeStore`'s `ActionState`.

SF Pro handles all legible body/UI text (`<= 19 pt`) and the brand display face handles large titles (`>= 24 pt`) (`LifeUI/Typography.swift`).

`Shared/Palette.swift` is the phone's one copy of Life's brand (`assets/brand/tokens.css`), checked by `scripts/gates/brand.test.ts`: no colour literal elsewhere, except a chat's bubbles, drawn in each network's own colours (`ChatColours` in Kit, where `ChatColoursTests` checks every bubble's text contrast; `ChatLook` in `LifeUI/MessageBubble.swift` draws them), and a product's mark, in its brand's (`KnownProduct`, checked by `KnownProductTests`, drawn by `ProductTile`). `docs/voice/architecture.md` names every store and owner and says where a new screen or derived value goes.

Every free-text field is a `DictationField` (`Dictation/DictationField.swift`): typing, two glass discs, the microphone and, with a single submit, Send; Ask Life's field (`AskComposer`) runs the same dictation (`FieldDictationRun`). A tap on the microphone talks until the next tap, and a hold talks while held and stops on release (Kit's `DictationPress`); each run is one `DictationCapture`, driven by Kit's `Dictation`; no screen draws a `TextField` of its own, except the system's `.searchable` field (Settings', the gallery's); the Search tab's and Messaging's search is `AskComposer` with `isSearch`: one row, whose Return searches. The spec's components live in `Life/DesignSystem/` (one file each) and screens draw none of their own; one radius per job (`Metrics.Radius`). `scripts/gates/design-system.test.ts` counts what screens still draw by hand; its caps only go down.

The design data (`fixtures/design/`, one JSON file per connector read, wire shape) is test data for Kit's models, read by `DesignReplies`.

## How to

- **Apple APIs.** Check Apple’s documentation, HIG and WWDC talks. Keep owner data out of queries.
- **Build and preview** with your preferred tools. Claude Code users can optionally use [ios-builder](../../.claude/agents/ios-builder.md) for Xcode’s MCP.
- **Regenerate the project** after editing `project.yml`: `bun run ios:project`.
- **Not on the owner's Mac:** Swift, and the `xcodebuild` and simulator steps below, run on another Mac you have or on hosted CI. If neither can show it, say it is unverified.
- **Test one Kit suite**, from Life's root: `swift test --package-path apps/ios/Kit --scratch-path .build/kit --filter <Suite>`. All of them run on [hosted CI](../../CONTRIBUTING.md#what-you-can-run), `group=apple`.
- **Share simulators in T3.** Use up to two free simulators together for comparisons. Leave `e2e-1` and `life-e2e-*` to the test runners. If `device_open` names another thread, close only your panel without shutdown and use a free simulator or arrange a handoff.
- **First boot matters.** T3's device hub lists iOS simulators after their first boot. Stagger cold starts to keep the Mac responsive.
- **Claim before installing.** The panel alone reserves nothing. On a free iOS simulator use the bound command with `open com.apple.Preferences --wait 60000` before install. For an already installed app, start with `open <bundle-id> --wait 60000`. Proceed only after a successful open. Keep that session through the check.
- **Release even on failure.** Run the bound `close` for your own session, then `device_close`. Shut down only a simulator you booted and still have to yourself.
- **Run in the simulator.** Debug builds take `-fixtureLibrary` (a demo library with audio), `-fakePendant <scenario>` (see `FakeScenario.swift`), `-offline` and `-serverFlaky`. In T3 use the bound `agent-device` command. Outside T3 launch with `xcrun simctl launch <udid> <app id> <args>` (`<app id>`: `PHONE_BUNDLE_ID`, project.yml).
- **Run the end-to-end flows** with `bun run e2e:phone [TestClass …]` (failures only); `--watch O7` runs one flow on a visible simulator, slowed, and records it. The flows
  are in `LifeE2E/`, each with its scenario in `LifeE2E/scenarios/`; the app's fake Life is `Life/E2E/` (Debug
  only). Screens are found by the ids in `Life/Root/AccessibilityIDs.swift`: keep them when a screen changes, and never put
  an id on a container (it overrides its children's).
- **Compare two commits for zero iPhone regression** with `bun run ios:regression [--base origin/main] [--head WORKTREE]` (`scripts/e2e/ios-regression/`): captures `-catalog` (light & dark) and main `LifeE2E` flow screens on iPhone 18 Pro and iPhone Duo poses, compares pixels, inspects the built `Life.app` (`Info.plist`, entitlements, extensions, Watch app, linked frameworks), and writes a report with differing pictures to `/tmp/` (nothing committed).
- **A UI change reruns the flow that reaches it** (`bun run e2e:phone <TestClass>`): its prototype scene is in
  `docs/design/2026-11-23-chat-first/2026-11-25-app-v4.html`, drawn over made-up data.
- **Check Release before an install.** The gate builds Debug only and `install:phone` builds Release, so anything
  DEBUG-only that leaks out of `#if DEBUG` breaks the install:
  `xcodebuild -project apps/ios/Life.xcodeproj -scheme Life -configuration Release -destination 'generic/platform=iOS Simulator' build`.
- **Install on the phone** with `bun run install:phone -- --no-watch`; include the Watch only when the Watch app
  changed. If the Watch install fails with "Connection invalid", the owner restarts the Watch on its charger and you
  retry once.
- **Remote OTA install** with `bun run install:phone --delivery ota [--notes="…"]` (full `Life` in Release, Watch + extensions +
  Bluetooth, served over private tailnet HTTPS on `:8445`). It archives the current working tree, exports an Ad Hoc
  `.ipa`, and serves it via `tailscale serve` so the phone installs away from the Mac.
- **SwiftUI references** are optional. Xcode includes `swiftui-whats-new-27` and `swiftui-specialist`. See the [surface rules](../../.claude/rules/surfaces.md) for Life’s design references.

## Worth knowing

- Every bundle id, the app group and the background task derive from `PHONE_BUNDLE_ID` in `project.yml` (beside
  `DEVELOPMENT_TEAM`); code reads them from the bundle's Info.plist (`AppGroup`, `SyncStore.backgroundTaskID`, `Keychain`). The Keychain
  service is `<app's bundle id>.server`, named from `LifeBundleID` in every target that reads it (`Keychain`), which
  for the owner's build is the name it always had, so his stored token stays readable; changing the bundle id starts
  unpaired.
- The app is the Pendant's capture and upload, and Life's connector client. No screen
  reads the library; its cache of the server's feed stays, and any screen that returns reads the cache first
  (`docs/voice/architecture.md`, "Local first").
- A source's `sentThrough` (on the server) means everything before it was sent or decided. A new install's uploader
  starts there (`Uploader.restore`) and never reads derived files below it: `derived/` and `upload/` are kept out of
  backups, `timeline.sqlite` is not, so a migrated phone has an index of sidecars it lacks. A lost sidecar is
  unanalyzed audio, never skipped (unlabelled audio counts as possible speech); from the cursor on it is rebuilt and
  uploads wait for it (`TimelineScanner.scan`).
- The phone's quiet ranges are `OwnerIntent`s sent with `SyncStore.perform`, queued in the outbox. Every setting is
  drawn from Life's `read_settings` and written through `change_setting` (`LifeStore+Settings`), with `confirmed`
  after "Are you sure?"; a setting's key lives in Swift only in the page map (`SettingsMap`: which
  area shows it; an unmapped key goes under its section's More, an unknown section is a row of Computer's Connection and setup), the phone's shorter names (`SettingNames`), the `phone.*` keys the phone carries out
  itself (`PhoneSettingValues`, applied from each read by `PhoneSettings`), and `memory.hiddenSources`, which Privacy's
  Data sources draws per source by the source name Life sends (`HiddenSources`, the owner's exception of 21 Dec 2026). Settings draws only the design system's rows and pills.
- Pairing goes one way: a `life://pair` link (Camera or pasted) is opened by `RootView` as `LifeStore.pairOffer`,
  asked in the pairing turn (`PairingCard`: in place of the thread before a first pairing, else Settings' Pair page): it
  confirms the computer before Life pairs. Voice probes the paired endpoint with the phone's Life grant before keeping the address.
- `SyncStore` drives uploads, the outbox, the feed and status. Voice and the connector share one Life session.
- The app talks to Life only through its connector, in Kit's `LifeTransport` over `LifeWire`: its OAuth (pairing by the code in the
  `life` and `code` of the pairing link), one `MCPClient`, and `LifeAPI`, the only place tool names appear. Every read
  is a `ReadState` (`LifeStore` shows its `shown`), never a bare value, and runs one at a time per kind within a pairing with one more pass (`ReadFlights`), so an older read never lands last; a pass queued under an earlier pairing never begins, and one begun under it applies nothing (`PairingGeneration`). One exception: Messaging's list and page reads run side by side and apply only the newest asked for their slot (`LatestRead`), since `ReadFlights` would let a later query join an earlier queued pass and never be read; they reach `LifeConnection` only through the `noteRead` and `isOutOfReach` `LifeStore` injects into `MessagingStore` (`readChatFile` is never noted). `MessagingStore` holds Messaging's stores, `ChatListStore` (the list, the archived one, the badge) and one `ChatPageStore` per opened chat, all emptied with the pairing; its held `chat.changed` poll is one task at a time, runs only while Messaging is in front, applies each fact to the list and the open pages, and on any failure but the way there drops its cursor and reads the list whole (never the same refused cursor again). Out of reach (no network path, or the newest read found no way to Life: `LifeConnection`, `LifeStore.whyOutOfReach`, `isOutOfReach`) the app is read-only: one connection toast says why for the whole app (`ConnectionToast`, `OutOfReachNotice`'s words), drawn by `RootView` floating at the top over the tab view (the owner's exception to nothing over the thread, 17 Dec 2026); a sheet, which covers it, repeats it inline (`MessagingOutOfReach`), and each action control reads `life.isOutOfReach` and is off (an ask row's answers hidden, a matter's controls disabled). An answer that still gets through is routed by `AnswerRoute` in `LifeStore`: a screen's is kept for when Life is back (`queued`, flushed by `flushQueued`), a notification's is tried at once. The one `NWPathMonitor` is `NetworkPath`, which the pendant's sync reads too. The reads that run: coming forward (`refreshOnForeground`, unless read in the last 30 s), back on a network path while out of reach, on a card's push, and after an answer lands; the paired computer’s update status reads while active (`HostUpdates`, once a minute, every five seconds during an update, after a decision, on a lost connection or while Updates is open, never replay a decision), alongside Messaging's: its held poll while it is in front, and its tab badge (`read_chat_list {ifNot}`) every 60 s while Life is (`MessagingStore.follow`). The fixtures in `fixtures/wire/life/` are written
  by Life's server tests alone, through `wire-fixture.ts` (`WRITE_WIRE=1` with the tests that import it;
  `scripts/gates/wire-fixtures.test.ts` fails on a file none writes); the E2E
  flows' hand-made reads are in `fixtures/e2e/` (`scripts/gates/e2e-owner-requests.test.ts` checks their requests for the owner); a flow's chat reads are
  always the server's (`read_chat_list*`, `read_messaging_chat_page*`), and the fake Life answers the held poll with no news after
  a short hold, never an error.
- Every action on Life (an answer, a start, stop, resume, model, his edit of a matter) runs in `LifeActions` and shows
  as an `ActionState` in `LifeStore.runs` (Kit's `ActionRuns` over an `ActionBook`, one pairing's: a new pairing empties it, and a late event of
  an earlier one's action applies nothing; an answer's repeats go only while its pairing holds; `AnswerRoute` decides whether an answer is refused, queued or sent): running with the steps
  as they stream, succeeded with proof, failed with its step, reason and whether a retry is allowed. Only the server ends one; past its `limitSeconds` it is late, never
  failed. An answer carries one `life/answerKey` (made at his tap, kept while the same tap repeats after a dropped
  connection, new after any result Life gave or for another answer to the same card), so Life sends nothing twice: a repeat of an answered card's same answer gets its first result under any key. Every action ends with one `life.action` event (steps with their seconds, limit, late, outcome): read it with `bun run events life.action` to see where a slow one spent its time; every ask of Life ends with one `life.ask` (`AskTrace`: seconds to Life's first status, step, words and its end, tries, reconnects, outcome); a call that streams no progress ends with one `life.call.failed` (tool, kind), and a Mac link the Mac dropped with `maclink.dropped` then `maclink.redialed` (the Mac's id prefix), read with `bun run events life.call` or `bun run events maclink`. How a card draws (its options, context, needs, pay code, bank app, `doneSeen`) is in `docs/product.md` ("The
  phone"); Kit decides each (`RequestForOwner.answer`, `RequestForOwner.contextLinkTitle`, `ContextMarkdown`, `RequestForOwner.shownNeedRows`,
  `RequestForOwner.payCode`, `RequestForOwner.bankApp`); the phone decides nothing Life decides (what is open, a goal's steps): a matter's edits and Mark
  as done go by its id. A card's push is rewritten with the card's words by the notification extension (`NotificationService/`, `OwnerRequestNotification`), which reads Life at the pairing's origin and no other and stamps the card with that origin (`OwnerRequestNotification.read`); a draft's card takes the send category, so Send shows on the Watch too (`OwnerRequestNotification.sendCategory`); expanded, it shows the draft as its chat strip (`DraftView`, the one draft view every surface draws; in the app each is a `DraftCard` over its `DraftAnswerBar`), the card's one-tap answers and Send (`NotificationContent/`), which the app answers in the background through `LifeStore.answer` (`IncidentNotifier`), on the card as the Life paired now has it (`LifeStore.notifiedCard`, `OwnerRequestNotification.card`: the kept card only under the pairing it was read from, else Life's read of its `pushId`), never the kept card as it is; every answer goes to the Life it was decided for (`PairedLife`, captured at the tap, a row's when its answer was sent): each try and retry at that origin with that Life's bearer (`MCPClient.call(at:)`), and none once another pairing began; a tapped push routes by `pushId` with the card the extension kept (`NotificationRoute.requestForOwner`) and opens that card at once, from the cached read or the kept card, while one whole read checks it (`PushedCard`, the pager's spinner); with neither, `PageLoading` waits for Life's read of its `pushId`, beside the whole read; a push while
  the app is in front reads the thread's asks again (`LifeStore.refreshItems`); a thread push's banner shows only once the open thread shows its entry (`PushedExchange`: the extension's kept exchange at once, else the read, waited up to 3 s), and coming forward merges every kept exchange before reading (`adoptNotifiedExchanges`). The asks are one read, `read_life_conversation` (`ThreadRead`, only its `ask` items; entries are `LifeThread`'s): Life gives each ask its state, the phone adds only `queued`, an answer taken while Life is out of reach (`QueuedAnswers`, kept in the read cache, sent in order with its own tap key once Life answers again, never Undo). Later is one-tap `answer_request_for_owner` with `options:["later"]` and no `until` (Life binds its chosen return time and reports it in `changed.until`), Undo `undo:true`; items and pictures blocks draw live rows from `Life/Items/`, a `life:` link is a profile turn (`Life/Profile/`), unfolds its ask, or unfolds in place. The heartbeat carries `focus` and `onCall`, beside `phone` (Focus asks one permission).
- A server enum decodes unknown values as `unknown` (`UnknownTolerant`, Kit's `Wire`) and belongs in a mirror list:
  voice's against its `openapi.json` in `ContractTests.swift` (`mirroredEnumsMatchTheSpec`, which also checks every
  path the client calls), Life's against `fixtures/wire/life/server_enums.json`, emitted by the server's `server-enums.test.ts`, in `LifesEnumsTests.swift` (`lifesEnumsAreTheServers`).
- A device id is one of `DeviceTraits.all`, matched whole (`DeviceKind.init(deviceID:)`). Pages stored under any other id are kept as they are: never scanned, decoded or acknowledged, their job pending.
- An Omi drains through the same `DrainCoordinator` as the Limitless Pendant, by its `DeviceCodec`. **Any work on the
  Omi starts by reading the latest Omi firmware release notes** (`docs/voice/research/omi.md`, first section). Ring custody
  shipped in 3.0.24 (`OmiFirmware.custodyFixedIn`): older firmware gets Life's own update (`OmiFirmwareUpdater`, its rules in `docs/voice/research/omi.md`, "Updating it"). Below 3.0.20
  (`OmiFirmware.oldestSpoken`), or with no revision read, the drain never starts (`DrainCoordinator`'s firmware gate). Pairing another model moves `CaptureStore.deviceID` to its slot, so
  the first model's pages not uploaded yet stop uploading: Replace (`CaptureStore.replacePendant`) refuses until
  `whatIsNotOnTheMac` is empty, and a lost pendant is replaced only after the cost line and an explicit confirm.
  `.forget` clears only the phone's remembered pendant, never the pendant's own pairing or its audio.
- Siri's tools (`Life/Siri/`, while `phone.siri` is on, off by default) are thin: what goes to Life and what Siri says is Kit's
  `SiriLife`, the only part a test reaches. They need iOS 27.3, so the files compile only with that SDK or later (GitHub's
  older Xcode leaves them out), and Siri uses them only in a development-signed install, never an Ad Hoc one. `AskLifeShortcut.swift` is the exception: an
  ordinary App Shortcut ("Ask Life") that compiles and works on every build, so never gate or merge it into the tools. Siri's model reads
  every entity property and every error: add none that `SECURITY.md` doesn't list. Every Siri tool requires the iPhone itself unlocked (`requiresLocalDeviceAuthentication`, never a nearby Watch); Ask Life hands his words to the main session like the app's field (the owner's ruling of 19 Dec 2026); no tool sends, edits or deletes by itself.
- A widget's `configurationDisplayName` and `description` take a literal or a `String`: an interpolated literal is
  formatted text, and WidgetKit traps on it when the extension launches.
