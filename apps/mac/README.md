# Life.app

The macOS app (SwiftUI, macOS 14+) that installs and runs Life, in the Dock and the menu bar.

- `Sources/LifeApp`: the app, one line each:
  - `LifeApp.swift`: the app and its one scene (the menu bar item), its menus, Sparkle's updater, and which window a launch opens.
  - `AppLauncher.swift`: opens or reopens `Contents/Helpers/Life.app` on macOS 26.5 or later. The client owns `life://`, the host owns `life-setup://`. Only the host that won the lock asks its own client to quit. Helper Macs can check for updates manually without running the host supervisor.
  - `LaunchOrigin.swift`: who launched Life: a person, whose window opens, or a machine, whose never does. `Quitting.swift`:
    the one way a person quits, and what a script's quit leaves alone.
  - `RunningLife.swift`: how a second launch asks the running Life to come forward (`LifeAppCore/OneLife.swift` decides). A
    `dist/` build shares the installed Life's data, so quit that one first.
  - `Overview/`: Life's window once it is set up (`OverviewWindow`), a native resizable `NSWindow` hosting the shared
    `/overview` web page (`apps/server/src/host/status/overview/`) in a `WKWebView` with a native `lifeHost` bridge.
  - `SetupWindow.swift`: the setup window, and the ports its model runs on this Mac (`SetupHost.mac`).
  - `SetupSteps/`: one view per setup step, from this Mac to his phone, and `SetupView` (the step shown).
  - `SetupComponents/`: the shared pieces the steps are drawn from (the page, its parts, the question, the cards, the rows);
    `Browser.swift` (his browsers for a page) and `QR.swift` (the pairing QR).
  - `MenuBar.swift`: the menu-bar window (one row per integration that is on, Open Life, the Voice export, setup and Quit).
    `IntegrationRow.swift` draws each row, `MenuRow.swift` its hit area and hover, and `MenuBarIcon.swift` the L with a flag dot.
  - `IntegrationIcon.swift`: an integration's icon.
  - `NetworkSignInView.swift`, `NetworkSignInWindow.swift` and `MacSignInWebView.swift`: a messaging sign-in's view, window (floating above setup while Life is the active app) and web view (LifeAppCore's `NetworkSignIn` drives it).
  - `Brand.swift`: Life's colours, type, radii and the L, copied from `assets/brand/tokens.css` (`docs/brand.md`).
  - `Helper.swift`: runs the helper with `LIFE_CODE_DIR`, `LIFE_OWNER_DATA_DIR` and `LIFE_STATE_DIR` (Life's secrets are
    files there), and reads its `app` and `computer` answers.
- `Sources/LifeAppWire`: what the app decodes: `life app` and `life computer`'s answers, the gateway's
  status reads (`Status`, with `LifeWire.Integration` shared with the phone and Mac-only projections) and a network sign-in's
  request, step and reply; also what a second launch asks the running Life (`SecondLaunchAsk`). The pure wire package is `apps/ios/LifeWire`, with no external dependencies.
  `Tests/LifeAppWireTests` decodes
  the fixtures the server's tests write (`fixtures/wire/life/`), so a shape changed on one side fails the gate.
- `Sources/LifeAppCore`: the app's rules without its windows (SwiftUI only for `Layout`): `NetworkSignIn.swift` (a
  messaging sign-in, step by step; what its web view catches and where it may go is `apps/ios/LifeWire`'s `BridgeSignIn/`, shared with the phone), `SetupRules.swift` (setup's steps in the setup catalog's order, which `life app` sends,
  the phone check) and `WrapLayout.swift` (the pills' wrapping, kept beside its tested pure placement algorithm). Setup's state lives here too, behind the ports Life.app passes (`SetupHost`:
  the helper, his browser, the window, the defaults): `Setup.swift` (shared state and navigation), `SetupAI.swift`,
  `SetupLanguages.swift`, `SetupSources.swift`, `SetupFar.swift`, `SetupBackup.swift` and `SetupPair.swift` (each step's state and actions), `Flow.swift` (a flow's lines) and
  `WebAddressPicker.swift` (step 10, through `WebAddressGateway`). `Tests/LifeAppCoreTests` runs them and replays setup
  (`SetupFlowTests`).
  - `Supervisor.swift`: keeps the helper commands a host keeps running (`supervised`), starts the nightly tick at its
    interval, and reads `life app` and the integrations every minute. Failed commands use one capped exponential backoff, suspended during sleep and rechecked on wake; failures stay visible in the menu without clearing the last integrations read. Secondary failures can be dismissed; the same operation succeeding clears its status too. Setup read failures also clear when its window closes.
- `Sources/LifeListen`: `life-listen`, which hears the owner's calls for `life call-sound`, only while Listens to calls is on; when it counts as a call, how the two sides are mixed and what it writes are `Sources/ListenRules`.
- `Sources/LifeEventKit`: `life-eventkit`, the permissions helper: one-shot commands for an access card (`access status|ask`) and the Past calendar through EventKit.
- `Sources/LifeScreen`: `life-screen`, his computer's screen on his phone and his hands on it, run by Life's server only while
  his phone watches (`stream`; `release` lets go of a button or modifier a killed one left down). It draws the menu bar sign with Stop,
  so the sign lasts exactly as long as the view. Its rules (frames, how much picture may be on its way, what his hand
  holds) are `Sources/ScreenRules`, tested by `Tests/ScreenRulesTests`. `life-screen words <apps left out…>` is another life of it: the
  front window's words, one JSON line each time it changed and settled, for the archive process while Remembers your
  screen is on. The picture stays in memory; it asks macOS for nothing. `life-screen still` writes one small picture for the
  phone's Settings > Computer and leaves: no sign, nothing asked, nothing when locked.
- The app never reads Life's files: it asks the helper (`life app`, `life settings`, …).

Build it from the repository root with `bun scripts/packaging/app.ts [out]` (it fetches the pinned Sparkle, compiles the helper
and signs with `LIFE_SIGN_IDENTITY`, else ad hoc). Releases: `docs/releasing.md`.
Downloads and the built git are kept in `~/Library/Caches/app.life.build`; deleting it makes the next build fetch them again.

## Concurrency

LifeApp and LifeAppCore state belong to the main actor. Process and timer callbacks hop there before reading or changing state. LifeAppWire values are Sendable; this package has no unchecked annotations. Swift tests and the swift-toolchain gate enforce these boundaries.
