import XCTest

/// One flow: the app launched in the simulator against the fake Life inside it (`Life/E2E`), a scenario file for its
/// script, and `calls.jsonl` for what Life was asked. One class per flow, so Xcode spreads the flows over the simulators.
@MainActor
class FlowTest: XCTestCase {
    var app: XCUIApplication!
    private(set) var dir = URL(filePath: "/")
    internal var scheduledSteps: [DispatchWorkItem] = []
    private static let ios = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    static let ask = "dec_000000000001"
    /// The pairing links of the scenarios' two Lifes.
    static func link(_ origin: String, code: String) -> String {
        "life://pair?life=https%3A%2F%2Flife-\(origin).e2e.test&code=\(code)"
    }

    /// `bun run e2e:phone --watch <flow>`: animations on, a pause after each step, for a person watching.
    private static let isWatched: Bool = ProcessInfo.processInfo.environment["E2E_WATCH"] != nil
    /// Flows that keep animations on: with them off the system never ends a swipe back, nor does a jump travel.
    private static let animatedFlows: Set<String> = [
        "AR2AnswerRoomTests", "BT1CheckoutTests", "C24LongAnswerAfterRelaunchTests", "DN1DuoNavigationTests",
        "DS1DraftSettlesInThreadTests",
        "MS19DraftSuggestionsOnChatTests", "MS21TranslatedDraftSendsStillTests",
        "MS23DraftSendsStillInALongChatTests", "MS23OwnMessageTakesTheDraftsPlaceTests", "NP1SwipeBackTests",
        "PH1PhoneHeaderTests",
        "SB1SentBubbleRisesTests",
        "SF1SpeaksFirstTests",
    ]
    private func watchPause() { if Self.isWatched { Thread.sleep(forTimeInterval: 1.5) } }

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
        executionTimeAllowance = 90
        // One folder per test and account: another's can't be written, and parallel/re-run tests never collide.
        dir = URL(filePath: "/tmp/voice-e2e-\(getuid())/\(type(of: self))-\(UUID().uuidString)")
        try? FileManager.default.removeItem(at: dir)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        for item in scheduledSteps { item.cancel() }
        scheduledSteps.removeAll()
        app.terminate()
        try? FileManager.default.removeItem(at: dir)
    }

    /// Starts the app on `scenario` (a file of `scenarios/`). `paired`: the fake Life it starts paired to. `reset: false`
    /// is a relaunch: what the app kept stays.
    func launch(
        _ scenario: String, paired: String? = "a", reset: Bool = true, open: String? = nil,
        extraArguments: [String] = [], clock: String = "2026-11-18T10:00:00Z"
    ) {
        let fixtures = Self.ios.deletingLastPathComponent().deletingLastPathComponent().appending(path: "fixtures")
        var arguments = [
            "-e2eScenario", Self.ios.appending(path: "LifeE2E/scenarios/\(scenario).json").path,
            "-e2eFixtures", fixtures.path, "-e2eDir", dir.path, "-e2eClock", clock,
        ]
        if let paired { arguments += ["-e2ePaired", paired] }
        if reset { arguments += ["-e2eReset", "YES"] }
        if let open { arguments += ["-e2eOpenURL", open] }
        if Self.isWatched || Self.animatedFlows.contains("\(type(of: self))") {
            arguments += ["-e2eKeepAnimations", "YES"]
        }
        app.launchArguments = arguments + extraArguments
        app.launchEnvironment["TZ"] = "UTC"  // the made-up times read the same on every Mac
        app.launch()
    }

    /// Moves the scenario to its step `n` (Life's state changes, the app reads again).
    func step(_ n: Int) { try? String(n).write(to: dir.appending(path: "step"), atomically: true, encoding: .utf8) }

    /// Life's slow answers wait, from now until `letSlowAnswersLand`: a scene set by hand is never in a race with one.
    internal func holdSlowAnswers() { XCTAssertNoThrow(try Data().write(to: dir.appending(path: "held"))) }
    internal func letSlowAnswersLand() {
        XCTAssertNoThrow(try FileManager.default.removeItem(at: dir.appending(path: "held")))
    }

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
                XCTFail(
                    "Waited \(seconds) s for: \(what)\n\(app.debugDescription.split(separator: "\n").filter { $0.contains("identifier") || $0.contains("Button") || $0.contains("StaticText") }.joined(separator: "\n"))"
                )
                return
            }
            Thread.sleep(forTimeInterval: 0.1)
        }
        watchPause()
    }

    /// The field at the bottom of the thread: shown once the thread is.
    var field: XCUIElement {
        app.descendants(matching: .any).matching(
            NSPredicate(format: "label IN %@", ["Ask Life or hold to talk", "Ask Life…"])
        )
        .firstMatch
    }

    /// Types `words` until the field holds them: a busy simulator drops keys.
    internal func write(_ words: String) {
        for _ in 0..<4 {
            field.typeText(words)
            let held = field.value as? String ?? ""
            if held == words { return }
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: held.count + 8))
        }
        XCTFail("The simulator never typed: \(words)")
    }

    /// His words to Life, typed and sent; the fake Life answers with the scenario's `items` (or `text`).
    func askLife(_ words: String = "What's waiting on me?") {
        appears(field, "the thread")
        field.tap()
        // A tap while a sheet over the thread still slides away doesn't reach the field.
        if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { field.tap() }
        write(words)
        let send = app.buttons["Send"]
        appears(send, "Send")
        send.tap()
        // The keyboard stays up after Send; a person swipes the thread down to read it (the thread dismisses it).
        // A drag from the thread down past the keyboard's top: a short swipe never reached it. It starts in the right
        // margin, where no row (a button that takes the touch) reaches.
        for _ in 0..<3 where app.keyboards.firstMatch.exists {
            dragTheKeyboardAway()
            Thread.sleep(forTimeInterval: 1)
        }
        vanishes(app.keyboards.firstMatch, "the keyboard put away")
    }

    /// His ask of Life, then the ask it brings back unfolded.
    internal func openTheAsk() {
        askLife()
        let rows: XCUIElementQuery = app.descendants(matching: .any).matching(identifier: AID.askRow(Self.ask))
        poll("the ask in the thread") { rows.firstMatch.exists && rows.element(boundBy: rows.count - 1).isHittable }
        rows.element(boundBy: rows.count - 1).tap()
    }

    /// Opens a card in the running app by its link, as its notification does.
    func openCard(_ ref: String = FlowTest.ask) { openLink("life://open?ref=\(ref)") }

    func openLink(_ link: String) {
        guard let url = URL(string: link) else {
            XCTFail("no link: \(link)")
            return
        }
        app.open(url)
    }

    /// A new draft arrives (the scenario's step 1 adds it): opens its card and sends in one tap.
    func sendTheBroughtDraft() {
        appears(field, "the thread")
        step(1)
        openCard()
        tap(AID.askAnswer(Self.ask, "send"))
        poll("the send, asked of Life") { !self.answers().isEmpty }
        vanishes(back, "the ask's page, closed once sent")
    }

    /// The page's Back, while a page (an ask, a matter, a person) is open over the thread.
    var back: XCUIElement { app.buttons["Back"] }

    /// Back to the thread, by the page's Back.
    func goBack(_ page: String) {
        appears(back, "\(page)'s Back")
        back.tap()
        vanishes(back, "\(page), closed")
    }

    /// Words on the screen, in a label or in Life's selectable text (a text view).
    func text(_ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    /// The element that says exactly `words`: a draft's message is a button while a tap on it edits, else plain text.
    func saying(_ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", words)).firstMatch
    }

    static let settled = "Settled"
    /// `UICopy.queued`: an answer taken while Life is out of reach.
    static let queued = "Waiting for your computer…"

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

    /// A row of the Pendant page's settings, below its state until the page is scrolled.
    func tapPendantRow(_ id: String) {
        let row = element(id)
        appears(row, id)
        for _ in 0..<4 where !row.isHittable { app.swipeUp() }
        tap(id)
    }

    /// Every call the app made to a fake Life, in order.
    func calls() -> [[String: Any]] {
        let text = (try? String(contentsOf: dir.appending(path: "calls.jsonl"), encoding: .utf8)) ?? ""
        return text.split(separator: "\n").compactMap {
            (try? JSONSerialization.jsonObject(with: Data($0.utf8))) as? [String: Any]
        }
    }

    func answers() -> [[String: Any]] { calls().filter { $0["tool"] as? String == "answer_request_for_owner" } }
    func undos() -> [[String: Any]] { answers().filter { $0["undo"] as? Bool == true } }

    /// The answers Life took as new (never a repeat of one it had, never one it refused): the sends.
    internal func sends() -> [[String: Any]] {
        answers().filter { ["answered", "dropped"].contains($0["outcome"] as? String) }
    }
}

extension FlowTest {
    /// Verifies that outward Send is disabled with its reason while out of reach, queues the draft's Later (an answer
    /// that sends nothing), checks "Waiting for your computer…" and Cancel on the ask page, then returns to the thread
    /// and checks its row.
    internal func queueTheAskSend() {
        let send = element(AID.askAnswer(Self.ask, "send"))
        appears(send, "Send, disabled out of reach")
        XCTAssertFalse(send.isEnabled, "outward Send is disabled out of reach")
        appears(text("Sending needs your computer."), "out-of-reach reason under Send")
        tap(AID.askAnswer(Self.ask, "later"))
        appears(text(Self.queued), "Waiting for your computer…, on the ask's page")
        appears(element(AID.askCancelQueued(Self.ask)), "Cancel on the queued answer")
        goBack("the ask's page")
        rowSays(Self.queued)
    }
}
