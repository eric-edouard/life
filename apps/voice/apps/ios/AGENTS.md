# apps/ios

`Life/` is the SwiftUI app: one `@Observable` store per feature, the long-lived ones built at launch. `Kit/` is the
Swift package with everything that doesn't need UIKit, so it builds and tests on the Mac in seconds. `Watch/` and
`Widgets/` are the glances; `Shared/` holds code and copy that the app and its extensions share. `project.yml`
generates the gitignored `.xcodeproj`.

The app is chat-first: `RootView` keeps `NavigationStack` at the root (preserving iPhone Duo's right-side vertical toolbar) and hosts `ThreadView` + `InChatOverlayStack` inside one `ZStack` beneath one persistent context-aware bottom `AskField` (`.safeAreaBar(edge: .bottom)`, riding the keyboard across Chat, Ask, Matter, and Profile; covered only by Pendant/Settings modals), one round Liquid Glass Pendant button (Settings is a native row inside the Pendant's full-screen `NavigationStack`, native `Button(role: .close)` on the Duo rail; the button morphs into `<` Back when an overlay opens), and edge glow when enabled.

Asks and matters in chat render as text-first links (`ChatLinkRow`, regular weight, no underline, the chevron inline after the title; never inline Ask cards); tapping any Ask, Matter, or Person link opens a full-screen `ZoomPageShell` directly inside `InChatOverlayStack` with 120fps GPU `.thinMaterial` progressive backdrop blur, centered zoom (scroll offset kept on close), and horizontal swipe-to-dismiss (zero safe-area clipping).

Everything over the thread (in-chat Asks/Matters/Profiles, native `SettingsScreen` sheet, Pendant and its sheets, confirmations, Files picker) is a case of `Root/OutsideThread.swift`, opened through `OutsideThreadDoor` and presented there alone. The thread and every overlay stay mounted together, so a screen-wide event (the keyboard opening) acts only where `\.isTopLayer` is true.

A tapped card push notification opens `AskFullScreenView` immediately with zero chat flash and zero keyboard autofocus. Sending in the persistent `AskField` while an Ask, Matter, or Profile is open routes via `LifeThread.tell` (to that matter's worker when it has one, else Ask Life with item context) and returns to the main chat (`door.closeOverlays()`).

The field is one line (+, words, keys); once he is in it or it holds words, they take their own full-width row above +, mic and send (`DictationField`'s `ComposerLayout`). Photos and files go with an ask from the field's + (the system menu: Camera, Photos, Files; `AskField`, `AskAttachment`): each uploads to Life's `POST /files` the moment he picks it (photos as JPEG 0.8, long edge at most 3072 px; other files as they are), Send waits until all are up, his sent ask shows them (`SentFiles`, Quick Look through `OutsideThread`), and the phone's copy (`LifeStore.keptFile`) goes once no entry of `read_thread` shows it. A matter's conversation takes words only: with files, his words on its card go to Life about it (`LifeThread.tell`).

A draft's Edit chip routes into that same persistent `AskField` (`LifeStore.draftEdit`, `answer_check` `edit`), holding the matter while open and handing back if cancelled unchanged.

Ask actions sit inline right below the draft/card (Option A, `AskActionsSection`; the draft and its changes are `DraftChangeSection`), with no ticks under the draft (only its fill turns sent) and progress on the tapped button alone, the rest of the card keeping its shape, its other answers fading to muted (`Sending…` / `Confirming…` -> calm sage `✓ Sent` / `✓ Done`) with a 1-second auto-return, the row then settled in place (Life's own checks too: `LifeStore.answeredAsks`). A pill answers by its option's id, never its words (`AnswerPills.Answer`). A failure shows Kit's line as is (`ActionFailure.line(checking:)`), never auto-dismisses, and blocks re-send on uncertain (`May have gone`) deliveries; what an answer did reads from Life's result in Kit (`AnswerOutcome`).

A matter shows who moves next with "I'm handling it" / "Hand back" (`correct_memory` `matter-holder`), and closes or drops whole by his word there; an ask's Mark as done ends its step alone.

`LifeThread.scroll` owns all scroll intents; the thread applies them with `ScrollPosition`, `.scrollBounceBehavior(.always, axes: .vertical)`, and `.scrollDismissesKeyboard(.interactively)`. A phrase shown to someone fills its turn while the field and top controls fade (`PhraseShown`).

`LinkAction` (Kit) decides what a link does: one pairing at a time. Sheets are centred, the system's default: no `presentationPlacement` (`.leading` is missing on iOS 27.0 and crashes). Actions go through `LifeStore`'s `ActionState`.

SF Pro handles all legible body/UI text (`<= 19 pt`) and the brand display face handles large titles (`>= 24 pt`) (`DesignSystem/Typography.swift`).

`Shared/Palette.swift` is the phone's one copy of Life's brand (`assets/brand/tokens.css`), checked by `scripts/brand.test.ts`: no colour literal elsewhere, except a draft's chat strip, drawn in its platform's own colours (`ChatLook` in `DesignSystem/DraftBlock.swift`). `docs/architecture.md` names every store and owner and says where a new screen or derived value goes.

Every free-text field is a `DictationField` (`DesignSystem/DictationField.swift`): typing, two glass discs, the microphone and, with a single submit, Send. A tap on the microphone talks until the next tap, a hold talks while held, a hold slid up sends (Kit's `DictationPress`); each run is one `DictationCapture`, driven by Kit's `Dictation`; no screen draws a `TextField` of its own. The spec's components live in `Life/DesignSystem/Pieces.swift` and screens draw none of their own; one radius per job (`Metrics.Radius`). `scripts/design-system.test.ts` counts what screens still draw by hand; its caps only go down.

The design data (`apps/voice/fixtures/design/`, one JSON file per connector read, wire shape) is test data for Kit's models, read by `DesignReplies`.

## How to

- **Regenerate the project** after editing `project.yml`: `bun run ios:project`.
- **Test Kit alone**, from Life's root: `swift test --package-path apps/voice/apps/ios/Kit --scratch-path .build/kit`.
- **Run in the simulator.** Debug builds take `-fixtureLibrary` (a demo library with audio), `-fakePendant <scenario>` (see `FakeScenario.swift`), `-offline` and `-serverFlaky`; launch with `xcrun simctl launch <udid> <app id> <args>` (`<app id>`: `PHONE_BUNDLE_ID`, project.yml).
  The device token goes in through `SIMCTL_CHILD_VOICE_DEVICE_TOKEN` with `SIMCTL_CHILD_VOICE_SERVER_URL`, read from the file without printing it.
- **Run the end-to-end flows** with `bun run e2e:phone [TestClass …]` (failures only); `--watch O7` runs one flow on a visible simulator, slowed, and records it. The flows
  are in `LifeE2E/`, each with its scenario in `LifeE2E/scenarios/`; the app's fake Life is `Life/E2E/` (Debug
  only). Screens are found by the ids in `Life/AccessibilityIDs.swift`: keep them when a screen changes, and never put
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
  `/Applications/Xcode.app/Contents/PlugIns/IDEIntelligenceChat.framework/Versions/A/Resources/`, and the scoped iOS UI & motion skills in `apps/voice/apps/ios/.skills/` (`apple-motion-feel`, `liquid-glass`, `liquid-glass-motion`, `swiftui-ui-patterns`) when designing or animating interfaces.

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
- The owner's edits are `OwnerIntent`s sent with `SyncStore.perform`: queued in the outbox, shown at once. A value the
  server holds is never shown as known: asking, then the value (`serverValue`, `serverVocabulary`); a change shows at
  once, then Saved, or goes back with the reason. The settings turn draws only the design system's rows, pills and option cards.
- Pairing goes one way: a `life://pair` link (Camera or pasted) is opened by `RootView` as `LifeStore.pairOffer`,
  asked in the pairing turn (`PairingCard`: in place of the thread before a first pairing, else the "pair" phone turn): it
  confirms naming each server, and only then `SyncStore.pair` or `LifeStore.pair` stores it. A server's token is checked
  against the server before it is kept (`Pairing.pair`), so a failed pairing leaves the old one working. A link never
  repoints the app alone, and a token is never drawn.
- `SyncStore` is the one driver: uploads, the outbox, the feed and the status. Debug builds pair from
  `VOICE_DEVICE_TOKEN` and `VOICE_SERVER_URL` in the environment (`DeviceToken.importFromEnvironment`), the one
  debug path.
- The app talks to Life only through its connector, in Kit's `LifeConnector`: its OAuth (pairing by the code in the
  `life` and `code` of the pairing link), one `MCPClient`, and `LifeAPI`, the only place tool names appear. Every read
  is a `ReadState` (`LifeStore` shows its `shown`), never a bare value, and runs one at a time per kind within a pairing with one more pass (`ReadFlights`), so an older read never lands last; a pass queued under an earlier pairing never begins, and one begun under it applies nothing (`PairingGeneration`). Out of reach (no network path, or the newest read found no way to Life: `LifeConnection`, `LifeStore.whyOutOfReach`) the app is read-only: the screen says why above what it shows, every action control is off (`offWhileOutOfReach`), and `LifeStore` refuses a screen's tap before it holds or shows anything; a notification's answer, or one held before, is still tried. The one `NWPathMonitor` is `NetworkPath`, which the pendant's sync reads too; back on the network, every read screen reads again. What a page shows stands against the Mac as one mark, the toast at the top of its content column (Kit's `SyncMark`, the design `sync-status-2026-11-22.md`): no internet, Mac not answering, reconnecting, Life's reason, out of date (10 minutes), updating (after a second), and on home only the agents' trouble from `read_registered_agents` (`RegisteredAgents.trouble`). In front, the main reads are read again every minute (`SyncMark.readEvery`). The fixtures in `fixtures/wire/life/` are written
  by Life's server tests (`WRITE_WIRE=1 bun test apps/server/src/host/http/mcp-phone-reads.test.ts`, and the answer and
  agent tests through `wire-fixture.ts`).
- Every action on Life (an answer, a start, stop, resume, model, his edit of a matter) runs in `LifeActions` and shows
  as an `ActionState` in `LifeStore.actions` (`ActionBook`, one pairing's: a new pairing empties it, and a late event of
  an earlier one's action applies nothing; an answer's repeats go only while its pairing holds): running with the steps
  as they stream, succeeded with proof, failed with its step, reason and whether a retry is allowed. Only the server ends one; past its `limitSeconds` it is late, never
  failed. An answer carries one `life/answerKey` (made at his tap, kept while the same tap repeats after a dropped
  connection, new after any result Life gave or for another answer to the same card), so Life sends nothing twice: a repeat of an answered card's same answer gets its first result under any key. Every action ends with one `life.action` event (steps with their seconds, limit, late, outcome): read it with `bun run events life.action` to see where a slow one spent its time; a call that streams no progress ends with one `life.call.failed` (tool, kind), and a Mac link the Mac dropped with `maclink.dropped` then `maclink.redialed` (the Mac's id prefix), read with `bun run events life.call` or `bun run events maclink`. A
  card's buttons are its options' `label`s, and what an option `takes` (a person, a name, a note) is what the tap asks
  for (`Check.answer`; a `takes` this build doesn't know opens "Tell the agent…", on every agent card, never a dead
  button); a card's `context` is Markdown behind one link worded by the code (`Check.contextLinkTitle`; none without a context), which opens `ContextSheet` (`DesignSystem/ContextSheet.swift`: the system sheet, fit, medium and large; its blocks read in Kit by `ContextMarkdown`, the one reader of Markdown; a `life:` link's page, `fetch`, pushed inside with Back; a web link in Safari's view); a card's `needs` are drawn by `NeedsBlock` from `Check.shownNeedRows` (decided in Kit; a kind it doesn't know is
  its `line`; a link shows its full host and opens only on his tap), a QR with its text as the card's hero (`PayCodeBlock`, `Check.payCode`, drawn by Core Image), a transfer's account `scheme` adds its bank app's card (`Check.bankApp`, `BankApp.links`: the app's links, then its App Store page), its amount has a copy button, and Life's `doneSeen` is one line above the
  answers when seen or not found (`DoneSeenLine`); while Life is looking, one busy answer stands in their place; the phone decides nothing Life decides (what is open, a goal's steps): a matter's edits and Mark
  as done go by its id. A card's push is rewritten with the card's words by the notification extension (`NotificationService/`, `CardNotification`), which reads Life at the pairing's origin and no other and stamps the card with that origin (`CardNotification.read`); a draft's card takes the send category, so Send shows on the Watch too (`CardNotification.sendCategory`; not while his Face ID setting is on, `AppGroup.asksFaceIDToSend`, which only the phone can ask); expanded, it shows the draft as its chat strip (`DraftBlock`), the card's one-tap answers and Send (`NotificationContent/`, `CardNotification.isAnswerAllowed`), which the app answers in the background through `LifeStore.answer` (`IncidentNotifier`), on the card as the Life paired now has it (`LifeStore.notifiedCard`, `CardNotification.card`: the kept card only under the pairing it was read from, else Life's read of its `pushId`), never the kept card as it is; every answer goes to the Life it was decided for (`PairedLife`, captured at the tap, a row's when its answer was sent): each try and retry at that origin with that Life's bearer (`MCPClient.call(at:)`), and none once another pairing began; a tapped push routes by `pushId` with the card the extension kept (`NotificationRoute.card`) and opens that card at once, from the cached inbox or the kept card, while one whole read checks it (`PushedCard`, the pager's spinner); with neither, the card-shaped skeleton waits for Life's read of its `pushId`, beside the whole read; a push while
  the app is in front reads the thread's asks again (`LifeStore.refreshItems`). The asks are one read, `read_thread` (`ThreadRead`, only its `ask` items; entries are `LifeThread`'s): Life gives each ask its state, the phone adds only `queued`, an answer taken while Life is out of reach (`QueuedAnswers`, kept in the read cache, sent in order with its own tap key once Life answers again, never Undo). Later is `answer_check` with `options:["later"]` and, from its when-menu, `until` (`LaterChoice`), Undo `undo:true`; items and pictures blocks draw live rows from `Life/Items/`, a `life:` link is a profile turn (`Life/Profile/`), unfolds its ask, or unfolds in place. The heartbeat carries `focus` and `onCall`, beside `phone` (Focus asks one permission).
- A server enum decodes unknown values as `unknown` (`UnknownTolerant`) and belongs in the mirror list of
  `ContractTests.swift` (voice's against its `openapi.json` in `mirroredEnumsMatchTheSpec`, Life's against `apps/server/src` in `lifesEnumsAreTheServers`), which also checks
  every path the client calls.
- An Omi drains through the same `DrainCoordinator` as the Limitless Pendant, by its `DeviceCodec`. **Any work on the
  Omi starts by reading the latest Omi firmware release notes for the ring-custody fix** (`docs/research/omi.md`,
  first section). Once it ships, set `OmiFirmware.custodyFixedIn`, which turns the in-app warning into an update
  prompt, and say so to the owner in your report. Pairing another model moves `CaptureStore.deviceID` to its slot, so
  the first model's pages not uploaded yet stop uploading: Replace (`CaptureStore.replacePendant`) refuses until
  `whatIsNotOnTheMac` is empty, and a lost pendant is replaced only after the cost line and an explicit confirm.
  `.forget` clears only the phone's remembered pendant, never the pendant's own pairing or its audio.
- A widget's `configurationDisplayName` and `description` take a literal or a `String`: an interpolated literal is
  formatted text, and WidgetKit traps on it when the extension launches.
- Never write `<=` or `>=` between two `Date`s in the phone's Swift: write `!(a < b)`. macOS 27.2 beta lacks those
  two operators, so a test suite that uses one dies at launch (`Symbol not found … Date.<=`, or signal 11) and the
  gate goes red. That is this rule broken, never an OS bug to push past. Drop the rule once
  `print(Date() <= Date())` runs as a Swift program on the Mac.
