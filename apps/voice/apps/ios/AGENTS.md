# apps/ios

`Life/` is the SwiftUI app: one `@Observable` store per feature, the long-lived ones built at launch. `Kit/` is the
Swift package with everything that doesn't need UIKit, so it builds and tests on the Mac in seconds. `Watch/` and
`Widgets/` are the glances; `Shared/` holds code and copy that the app and its extensions share. `LifeUI/` is the
static framework of the card UI the app and the expanded notification both draw (type, motion, glyphs, Life's words,
a card's parts and its draft), with `Shared/Palette.swift` and `Shared/Metrics.swift`; anything either uses from it is
`public`. `project.yml` generates the gitignored `.xcodeproj`. Life's answer blocks live in
`Life/DesignSystem/*Block.swift` (`Thread/BlockViews.swift` only switches over them); a card's parts live in
`LifeUI/CardBlocks.swift`, drawn by its one body, `LifeUI/CardBody.swift`.

What the phone shows and how it behaves is in `docs/product.md` ("The phone") and the dated picks in
`docs/design/philosophy.md`; this file keeps the rules for its code.

Once paired and past onboarding, `RootView` draws the system `TabView` (Life and Messaging; never before, so no tab bar in
onboarding). In compact width (not on the Duo's side rail) its bar is hidden for Life's own `CompactTabBar` under the field, drawn once over the tab view (`CompactTabs`, so its pill slides between tabs) in the room each tab keeps in its own bottom bar (`CompactTabsSlot`; which tabs
show is `TabbedPages.tabsShown`: none from the keyboard's `willShow` notice (never the field's focus, which comes a beat earlier) to its `willHide`, while Life's field is focused with no software keyboard (a hardware keyboard, dictation), or under a page that `hidesTabs`). The Life tab keeps a `NavigationStack` (iPhone Duo's vertical rail stays native): `ThreadView` is its root, and
Asks, Matters, Profiles and files (Quick Look, `FilePage`) are pushed on it (`OutsideThreadDoor.lifePath`, `OverlayPage`; `TabbedPages` keeps each tab's path, `lifePath` and `messagingPath`; `MessagingTab` binds its own stack to `messagingPath`), all under the one
`AskField` (`.safeAreaBar(edge: .bottom)` on the thread and on each page but a file's, which keeps the field's words for the page below: `fieldPages`). No custom transitions: a page opened from a row zooms out of it (`pageZoomSource`, `.navigationTransition(.zoom)`), others push; the system draws both and their swipe back.

Everything over the thread (pushed Asks/Matters/Profiles, Settings and a setting's info sheet, Pendant and its sheets, confirmations, Files picker) is a case of `Root/OutsideThread.swift`, opened through `OutsideThreadDoor` and presented there alone. The Messaging tab is the door's second holder: its pages (a chat page and what opens from it) are cases of the same enum on `messagingPath`, so opening a page of the other tab selects that tab, and a chat page is never in `lifePath`, never a field page and never asks Life. The door's pages per tab are Kit's `TabbedPages` (`Navigation/`, beside `AppTab`, `launchTab`: back from 5 minutes or more in the background the app opens on Life, sooner on the tab it left; a link or push picks its own tab). The thread and every pushed page stay mounted together, so a screen-wide event (the keyboard opening) acts only where `\.isTopLayer` is true. Rows like `ItemRow` draw in both; a thread-only effect checks `\.isInThread`, and new `ThreadAsks` state resets in `startOver()`.

Sending in `AskField` while an Ask, Matter or Profile is open goes through `LifeThread.tell` (that matter's worker when
it has one, else Ask Life with the item), then `door.closeOverlays()`. A draft's Edit and "Change something…" chips use the same field, the app's
one text input (`ThreadAsks.draftEdit`: `answer_decision` `edit`, or `revise` under "What do you want to change?"). Its words and keys are `AskComposer` (`DesignSystem/AskComposer.swift`); which
key shows and when the words take their own row are Kit's (`Composer`). Each attachment uploads to Life's `POST /files`
the moment he picks it (`AskAttachment`: photos as JPEG 0.8, long edge at most 3072 px); the phone's copy
(`LifeStore.keptFile`) goes once no entry of `read_thread` shows it.

A pill answers by its option's id, never its words (`AnswerPills.Answer`). A failure shows Kit's line as is
(`ActionFailure.line(sends:checking:)`); what an answer did reads from Kit's `AnswerOutcome`. Life's own checks answered stay
settled in place (`ThreadAsks.keepAnswered`). A matter's holder goes through `correct_memory` `matter-holder`.

`LifeThread.scroll` owns all scroll intents; the thread applies them with `ScrollPosition`.

`LinkAction` (Kit's `Navigation/`) decides what a link does: one pairing at a time. A file a page shows that needs a URL (a card's file, a GIF, a `video` sticker) is that page's temp file (`PageTempFiles`): the door's close paths delete it, a tab switch keeps it, launch sweeps what is left; a photo stays in memory. Sheets are centred, the system's default: no `presentationPlacement` (`.leading` is missing on iOS 27.0 and crashes). Actions go through `LifeStore`'s `ActionState`.

SF Pro handles all legible body/UI text (`<= 19 pt`) and the brand display face handles large titles (`>= 24 pt`) (`LifeUI/Typography.swift`).

`Shared/Palette.swift` is the phone's one copy of Life's brand (`assets/brand/tokens.css`), checked by `scripts/brand.test.ts`: no colour literal elsewhere, except a chat's bubbles, drawn in each network's own colours (`ChatColours` in Kit, where `ChatColoursTests` checks every bubble's text contrast; `ChatLook` in `LifeUI/MessageBubble.swift` draws them). `docs/architecture.md` names every store and owner and says where a new screen or derived value goes.

Every free-text field is a `DictationField` (`DesignSystem/DictationField.swift`): typing, two glass discs, the microphone and, with a single submit, Send; Ask Life's field (`AskComposer`) runs the same dictation (`FieldDictationRun`). A tap on the microphone talks until the next tap, a hold talks while held, a hold slid up sends (Kit's `DictationPress`); each run is one `DictationCapture`, driven by Kit's `Dictation`; no screen draws a `TextField` of its own, except the system's `.searchable` field (Messaging's search, the gallery's). The spec's components live in `Life/DesignSystem/Pieces.swift` and screens draw none of their own; one radius per job (`Metrics.Radius`). `scripts/design-system.test.ts` counts what screens still draw by hand; its caps only go down.

The design data (`apps/voice/fixtures/design/`, one JSON file per connector read, wire shape) is test data for Kit's models, read by `DesignReplies`.

## How to

- **Look up Apple facts, never guess an API.** Read Apple's docs, HIG and WWDC talks through `https://sosumi.ai/<developer.apple.com path>` (Markdown of the same page); no owner data in a query.
- **Build, preview and Apple-API work** goes to the `ios-builder` agent (`.claude/agents/ios-builder.md`), the only one that starts Xcode's MCP.
- **Regenerate the project** after editing `project.yml`: `bun run ios:project`.
- **Test Kit alone**, from Life's root: `swift test --package-path apps/voice/apps/ios/Kit --scratch-path .build/kit`.
- **Run in the simulator.** Debug builds take `-fixtureLibrary` (a demo library with audio), `-fakePendant <scenario>` (see `FakeScenario.swift`), `-offline` and `-serverFlaky`; launch with `xcrun simctl launch <udid> <app id> <args>` (`<app id>`: `PHONE_BUNDLE_ID`, project.yml).
  The device token goes in through `SIMCTL_CHILD_VOICE_DEVICE_TOKEN` with `SIMCTL_CHILD_VOICE_SERVER_URL`, read from the file without printing it.
- **Run the end-to-end flows** with `bun run e2e:phone [TestClass …]` (failures only); `--watch O7` runs one flow on a visible simulator, slowed, and records it. The flows
  are in `LifeE2E/`, each with its scenario in `LifeE2E/scenarios/`; the app's fake Life is `Life/E2E/` (Debug
  only). Screens are found by the ids in `Life/Root/AccessibilityIDs.swift`: keep them when a screen changes, and never put
  an id on a container (it overrides its children's).
- **A UI change reruns the flow that reaches it** (`bun run e2e:phone <TestClass>`): its prototype scene is in
  `docs/design/2026-11-23-chat-first/2026-11-25-app-v4.html`, drawn over made-up data.
- **Check Release before an install.** The gate builds Debug only and `install:phone` builds Release, so anything
  DEBUG-only that leaks out of `#if DEBUG` breaks the install:
  `xcodebuild -project apps/voice/apps/ios/Life.xcodeproj -scheme Life -configuration Release -destination 'generic/platform=iOS Simulator' build`.
- **Install on the phone** with `bun run install:phone -- --no-watch`; include the Watch only when the Watch app
  changed. If the Watch install fails with "Connection invalid", the owner restarts the Watch on its charger and you
  retry once.
- **Remote OTA install** with `bun run install:phone:ota [--notes "…"]` (full `Life` in Release, Watch + extensions +
  Bluetooth, served over private tailnet HTTPS on `:8445`) or `bun run install:phone:dev [--notes "…"]` (slim
  phone-only `LifeDev` target, `$(PHONE_BUNDLE_ID).dev`, `DEV_VARIANT` — no Watch/extensions, Pendant Bluetooth off,
  `life-dev://` scheme, Debug, served on `:8444`). Both archive the current working tree, export an Ad Hoc `.ipa`, and
  serve it via `tailscale serve` so the phone installs away from the Mac.
- **Write SwiftUI** after reading Xcode's own `swiftui-whats-new-27` and `swiftui-specialist` skills, in
  `/Applications/Xcode.app/Contents/PlugIns/IDEIntelligenceChat.framework/Versions/A/Resources/`, and the iOS UI & motion skills in `.claude/skills/` (`apple-motion-feel`, `liquid-glass`, `liquid-glass-motion`, `swiftui-ui-patterns`) when designing or animating interfaces.

## Worth knowing

- Every bundle id, the app group and the background task derive from `PHONE_BUNDLE_ID` in `project.yml` (beside
  `DEVELOPMENT_TEAM`); code reads them from the bundle's Info.plist (`AppGroup`, `SyncStore.backgroundTaskID`, `Keychain`). The Keychain
  service is `<app's bundle id>.server`, named from `LifeBundleID` in every target that reads it (`Keychain`), which
  for the owner's build is the name it always had, so his stored token stays readable; changing the bundle id starts
  unpaired.
- The app is the Pendant's capture and upload, and Life's connector client. No screen
  reads the library; its cache of the server's feed stays, and any screen that returns reads the cache first
  (`docs/architecture.md`, "Local first").
- A source's `sentThrough` (on the server) means everything before it was sent or decided. A new install's uploader
  starts there (`Uploader.restore`) and never reads derived files below it: `derived/` and `upload/` are kept out of
  backups, `timeline.sqlite` is not, so a migrated phone has an index of sidecars it lacks. A lost sidecar is
  unanalyzed audio, never skipped (unlabelled audio counts as possible speech); from the cursor on it is rebuilt and
  uploads wait for it (`TimelineScanner.scan`).
- The phone's quiet ranges are `OwnerIntent`s sent with `SyncStore.perform`, queued in the outbox. Every setting is
  drawn from Life's `read_settings` and written through `change_setting` (`LifeStore+Settings`), with `confirmed`
  after "Are you sure?"; no setting's key or words live in Swift, but the `phone.*` keys the phone carries out
  itself (`PhoneSettingValues`, applied from each read by `PhoneSettings`). Settings draws only the design system's rows and pills.
- Pairing goes one way: a `life://pair` link (Camera or pasted) is opened by `RootView` as `LifeStore.pairOffer`,
  asked in the pairing turn (`PairingCard`: in place of the thread before a first pairing, else Settings' Pair page): it
  confirms naming each server, and only then `SyncStore.pair` or `LifeStore.pair` stores it. A server's token is checked
  against the server before it is kept (`Pairing.pair`), so a failed pairing leaves the old one working. A link never
  repoints the app alone, and a token is never drawn.
- `SyncStore` is the one driver: uploads, the outbox, the feed and the status. Debug builds pair from
  `VOICE_DEVICE_TOKEN` and `VOICE_SERVER_URL` in the environment (`DeviceToken.importFromEnvironment`), the one
  debug path.
- The app talks to Life only through its connector, in Kit's `LifeConnector`: its OAuth (pairing by the code in the
  `life` and `code` of the pairing link), one `MCPClient`, and `LifeAPI`, the only place tool names appear. Every read
  is a `ReadState` (`LifeStore` shows its `shown`), never a bare value, and runs one at a time per kind within a pairing with one more pass (`ReadFlights`), so an older read never lands last; a pass queued under an earlier pairing never begins, and one begun under it applies nothing (`PairingGeneration`). One exception: Messaging's list, page and search reads run side by side and apply only the newest asked for their slot (`LatestRead`), since `ReadFlights` would let a later query join an earlier queued pass and never be read; they reach `LifeConnection` only through the `noteRead` and `isOutOfReach` `LifeStore` injects into `MessagingStore` (`readChatFile` is never noted). `MessagingStore` holds Messaging's stores, `ChatListStore` (the list, the archived one, the badge), one `ChatPageStore` per opened chat and `ChatSearchStore`, all emptied with the pairing; its held `chat.changed` poll stays on `ReadFlights` (one at a time), runs only while Messaging is in front, applies each fact to the list and the open pages, and on any failure but the way there drops its cursor and reads the list whole (never the same refused cursor again). Out of reach (no network path, or the newest read found no way to Life: `LifeConnection`, `LifeStore.whyOutOfReach`, `isOutOfReach`) the app is read-only: one inline mark says why at the top of the content column, never a toast over it (`NoticeBlock` with `OutOfReachNotice`'s words: the thread's `Notices`, every Messaging screen's `MessagingOutOfReach`), and each action control reads `life.isOutOfReach` and is off (an ask row's answers hidden, a matter's controls disabled). An answer that still gets through is routed by `AnswerRoute` in `LifeStore`: a screen's is kept for when Life is back (`queued`, flushed by `flushQueued`), a notification's is tried at once. The one `NWPathMonitor` is `NetworkPath`, which the pendant's sync reads too. The reads that run: coming forward (`refreshOnForeground`, unless read in the last 30 s), back on a network path while out of reach, on a card's push, and after an answer lands; nothing reads on a timer but Messaging's: its held poll while it is in front, and its tab badge (`read_chat_list {ifNot}`) every 60 s while Life is (`MessagingStore.follow`). The fixtures in `fixtures/wire/life/` are written
  by Life's server tests alone, through `wire-fixture.ts` (`WRITE_WIRE=1` with the tests that import it;
  `scripts/wire-fixtures.test.ts` fails on a file none writes); the E2E
  flows' hand-made reads are in `fixtures/e2e/` (`scripts/e2e-asks.test.ts` checks their asks); a flow's chat reads are
  always the server's (`read_chat_list*`, `read_chat_page*`), and the fake Life answers the held poll with no news after
  a short hold, never an error.
- Every action on Life (an answer, a start, stop, resume, model, his edit of a matter) runs in `LifeActions` and shows
  as an `ActionState` in `LifeStore.runs` (Kit's `ActionRuns` over an `ActionBook`, one pairing's: a new pairing empties it, and a late event of
  an earlier one's action applies nothing; an answer's repeats go only while its pairing holds; `AnswerRoute` decides whether an answer is refused, queued or sent): running with the steps
  as they stream, succeeded with proof, failed with its step, reason and whether a retry is allowed. Only the server ends one; past its `limitSeconds` it is late, never
  failed. An answer carries one `life/answerKey` (made at his tap, kept while the same tap repeats after a dropped
  connection, new after any result Life gave or for another answer to the same card), so Life sends nothing twice: a repeat of an answered card's same answer gets its first result under any key. Every action ends with one `life.action` event (steps with their seconds, limit, late, outcome): read it with `bun run events life.action` to see where a slow one spent its time; a call that streams no progress ends with one `life.call.failed` (tool, kind), and a Mac link the Mac dropped with `maclink.dropped` then `maclink.redialed` (the Mac's id prefix), read with `bun run events life.call` or `bun run events maclink`. How a card draws (its options, context, needs, pay code, bank app, `doneSeen`) is in `docs/product.md` ("The
  phone"); Kit decides each (`Decision.answer`, `Decision.contextLinkTitle`, `ContextMarkdown`, `Decision.shownNeedRows`,
  `Decision.payCode`, `Decision.bankApp`); the phone decides nothing Life decides (what is open, a goal's steps): a matter's edits and Mark
  as done go by its id. A card's push is rewritten with the card's words by the notification extension (`NotificationService/`, `DecisionNotification`), which reads Life at the pairing's origin and no other and stamps the card with that origin (`DecisionNotification.read`); a draft's card takes the send category, so Send shows on the Watch too (`DecisionNotification.sendCategory`); expanded, it shows the draft as its chat strip (`DraftBlock`), the card's one-tap answers and Send (`NotificationContent/`), which the app answers in the background through `LifeStore.answer` (`IncidentNotifier`), on the card as the Life paired now has it (`LifeStore.notifiedCard`, `DecisionNotification.card`: the kept card only under the pairing it was read from, else Life's read of its `pushId`), never the kept card as it is; every answer goes to the Life it was decided for (`PairedLife`, captured at the tap, a row's when its answer was sent): each try and retry at that origin with that Life's bearer (`MCPClient.call(at:)`), and none once another pairing began; a tapped push routes by `pushId` with the card the extension kept (`NotificationRoute.decision`) and opens that card at once, from the cached inbox or the kept card, while one whole read checks it (`PushedCard`, the pager's spinner); with neither, the card-shaped skeleton waits for Life's read of its `pushId`, beside the whole read; a push while
  the app is in front reads the thread's asks again (`LifeStore.refreshItems`). The asks are one read, `read_thread` (`ThreadRead`, only its `ask` items; entries are `LifeThread`'s): Life gives each ask its state, the phone adds only `queued`, an answer taken while Life is out of reach (`QueuedAnswers`, kept in the read cache, sent in order with its own tap key once Life answers again, never Undo). Later is `answer_decision` with `options:["later"]` and, from its when-menu, `until` (`LaterChoice`), Undo `undo:true`; items and pictures blocks draw live rows from `Life/Items/`, a `life:` link is a profile turn (`Life/Profile/`), unfolds its ask, or unfolds in place. The heartbeat carries `focus` and `onCall`, beside `phone` (Focus asks one permission).
- A server enum decodes unknown values as `unknown` (`UnknownTolerant`, Kit's `Wire`) and belongs in a mirror list:
  voice's against its `openapi.json` in `ContractTests.swift` (`mirroredEnumsMatchTheSpec`, which also checks every
  path the client calls), Life's against `apps/server/src` in `LifesEnumsTests.swift` (`lifesEnumsAreTheServers`).
- An Omi drains through the same `DrainCoordinator` as the Limitless Pendant, by its `DeviceCodec`. **Any work on the
  Omi starts by reading the latest Omi firmware release notes** (`docs/research/omi.md`, first section). Ring custody
  shipped in 3.0.24 (`OmiFirmware.custodyFixedIn`): older firmware gets the in-app update prompt. Pairing another model moves `CaptureStore.deviceID` to its slot, so
  the first model's pages not uploaded yet stop uploading: Replace (`CaptureStore.replacePendant`) refuses until
  `whatIsNotOnTheMac` is empty, and a lost pendant is replaced only after the cost line and an explicit confirm.
  `.forget` clears only the phone's remembered pendant, never the pendant's own pairing or its audio.
- A widget's `configurationDisplayName` and `description` take a literal or a `String`: an interpolated literal is
  formatted text, and WidgetKit traps on it when the extension launches.
- Never write `<=` or `>=` between two `Date`s in the phone's Swift: write `!(a < b)`. macOS 27.2 beta lacks those
  two operators, so a test suite that uses one dies at launch (`Symbol not found … Date.<=`, or signal 11) and the
  gate goes red. That is this rule broken, never an OS bug to push past. Drop the rule once
  `print(Date() <= Date())` runs as a Swift program on the Mac.
