import XCTest

/// One flow: the app launched in the simulator against the fake Life inside it (`Life/E2E`), a scenario file for its
/// script, and `calls.jsonl` for what Life was asked. One class per flow, so Xcode spreads the flows over the simulators.
@MainActor
class FlowTest: XCTestCase {
    var app: XCUIApplication!
    private var dir = URL(filePath: "/")
    private static let ios = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    static let ask = "dec_000000000001"
    /// The pairing links of the scenarios' two Lifes.
    static func link(_ origin: String, code: String) -> String {
        "life://pair?life=https%3A%2F%2Flife-\(origin).e2e.test&code=\(code)"
    }

    /// `bun run e2e:phone --watch <flow>`: animations on, a pause after each step, for a person watching.
    private static let isWatched = ProcessInfo.processInfo.environment["E2E_WATCH"] != nil
    private func watchPause() { if Self.isWatched { Thread.sleep(forTimeInterval: 1.5) } }

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
        executionTimeAllowance = 90
        dir = URL(filePath: "/tmp/voice-e2e/\(type(of: self))")
        try? FileManager.default.removeItem(at: dir)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        app.terminate()
    }

    /// Starts the app on `scenario` (a file of `scenarios/`). `paired`: the fake Life it starts paired to. `reset: false`
    /// is a relaunch: what the app kept stays.
    func launch(
        _ scenario: String, paired: String? = "a", reset: Bool = true, open: String? = nil, asksFaceID: Bool = false
    ) {
        let fixtures = Self.ios.deletingLastPathComponent().deletingLastPathComponent().appending(path: "fixtures")
        var arguments = [
            "-e2eScenario", Self.ios.appending(path: "LifeE2E/scenarios/\(scenario).json").path,
            "-e2eFixtures", fixtures.path, "-e2eDir", dir.path, "-e2eClock", "2026-11-18T10:00:00Z",
        ]
        if let paired { arguments += ["-e2ePaired", paired] }
        if asksFaceID { arguments += ["-asksFaceIDToSend", "YES"] }
        if reset { arguments += ["-e2eReset", "YES"] }
        if let open { arguments += ["-e2eOpenURL", open] }
        if Self.isWatched { arguments += ["-e2eKeepAnimations", "YES"] }
        app.launchArguments = arguments
        app.launchEnvironment["TZ"] = "UTC"  // the made-up times read the same on every Mac
        app.launch()
    }

    /// Moves the scenario to its step `n` (Life's state changes, the app reads again).
    func step(_ n: Int) { try? String(n).write(to: dir.appending(path: "step"), atomically: true, encoding: .utf8) }

    func element(_ id: String) -> XCUIElement { app.descendants(matching: .any).matching(identifier: id).firstMatch }

    /// Waits for `element` by polling every tenth of a second, never a fixed sleep.
    func appears(_ element: XCUIElement, _ what: String, within seconds: Double = 20) {
        poll(what, within: seconds) { element.exists }
    }

    func vanishes(_ element: XCUIElement, _ what: String, within seconds: Double = 20) {
        poll(what, within: seconds) { !element.exists }
    }

    func poll(_ what: String, within seconds: Double = 20, _ isTrue: () -> Bool) {
        let end = Date.now.addingTimeInterval(seconds)
        while !isTrue() {
            if Date.now > end {
                return XCTFail(
                    "Waited \(seconds) s for: \(what)\n\(app.debugDescription.split(separator: "\n").filter { $0.contains("identifier") || $0.contains("Button") || $0.contains("StaticText") }.joined(separator: "\n"))"
                )
            }
            Thread.sleep(forTimeInterval: 0.1)
        }
        watchPause()
    }

    /// The field at the bottom of the thread: shown once the thread is.
    var field: XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Ask Life or hold to talk"))
            .firstMatch
    }

    /// His words to Life, typed and sent; the fake Life answers with the scenario's `items` (or `text`).
    func askLife(_ words: String = "What's waiting on me?") {
        appears(field, "the thread")
        field.tap()
        // A tap while a sheet over the thread still slides away doesn't reach the field.
        if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { field.tap() }
        field.typeText(words)
        let send = app.buttons["Send"]
        appears(send, "Send")
        send.tap()
        // The keyboard stays up after Send; a person swipes the thread down to read it (the thread dismisses it).
        // A drag from the thread down past the keyboard's top: a short swipe never reached it. It starts in the right
        // margin, where no row (a button that takes the touch) reaches.
        for _ in 0..<3 where app.keyboards.firstMatch.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.3)).press(
                forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.97)))
            Thread.sleep(forTimeInterval: 1)
        }
        vanishes(app.keyboards.firstMatch, "the keyboard put away")
    }

    /// His ask of Life, then the ask it brings back unfolded.
    func openTheAsk() {
        askLife()
        let row = element(AID.askRow(Self.ask))
        appears(row, "the ask in the thread")
        row.tap()
    }

    /// The draft Life brings once the screen is open (the scenario's step 1 adds it): its row lands at the bottom, opens
    /// the ask, then is sent in one tap and settled.
    func sendTheBroughtDraft() {
        appears(field, "the thread")
        step(1)
        tap(AID.askRow(Self.ask))
        tap(AID.askAnswer(Self.ask, "send"))
        rowSays(Self.settled)
        vanishes(back, "the ask's page, closed once sent")
    }

    /// The page's Back, while a page (an ask, a matter, a person) is open over the thread.
    var back: XCUIElement { app.buttons["Back"] }

    /// Back to the thread. In a Debug build the gallery's button, its glass still leaving the bar, can take that tap
    /// (about one run in three): its sheet is closed and Back tapped again. A Release build has no gallery.
    func goBack(_ page: String) {
        let gallery = app.navigationBars["Component gallery"]
        for _ in 0..<3 where back.exists {
            back.tap()
            if gallery.waitForExistence(timeout: 2) {
                gallery.buttons["Close"].tap()
                vanishes(gallery, "the gallery, closed")
            }
        }
        vanishes(back, "\(page), closed")
    }

    /// Words on the screen, in a label or in Life's selectable text (a text view).
    func text(_ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    static let settled = "Settled"
    /// `UICopy.queued`: an answer taken while Life is out of reach.
    static let queued = "Goes when you’re back"

    /// Waits for the ask's row in the thread to say `value` (its mark's words), under the ask's page or not.
    func rowSays(_ value: String, within seconds: Double = 20) {
        let row = element(AID.askRow(Self.ask))
        poll("the ask's row: \(value)", within: seconds) { row.exists && row.value as? String == value }
    }

    func tap(_ id: String) {
        let target = element(id)
        appears(target, id)
        target.tap()
        watchPause()
    }

    /// Every call the app made to a fake Life, in order.
    func calls() -> [[String: Any]] {
        let text = (try? String(contentsOf: dir.appending(path: "calls.jsonl"), encoding: .utf8)) ?? ""
        return text.split(separator: "\n").compactMap {
            (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any]
        }
    }

    func answers() -> [[String: Any]] { calls().filter { $0["tool"] as? String == "answer_decision" } }
    func undos() -> [[String: Any]] { answers().filter { $0["undo"] as? Bool == true } }

    /// The answers Life took as new (never a repeat of one it had, never one it refused): the sends.
    func sends() -> [[String: Any]] { answers().filter { ["answered", "dropped"].contains($0["outcome"] as? String) } }
}
