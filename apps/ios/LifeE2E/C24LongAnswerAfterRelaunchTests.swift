import XCTest

/// Regression case `long-entry-after-a-cold-start`, acceptance `#1`: the thread rests at its bottom after a launch, and
/// the first read brings something long. Its end stands above the composer, with no touch from him.
@MainActor internal final class C24LongAnswerAfterRelaunchTests: FlowTest {
    func testSessionPillStaysLevelWhileReadingHistory() {
        relaunchAllAnswered()
        // Both tabs are on the screen's row, each with its own two buttons: Life's come first.
        let pill = app.buttons["thread.sessionPill"]
        let settings = app.buttons["thread.settings"].firstMatch
        let pendant = app.buttons["Pendant, not recording"].firstMatch
        appears(pill, "session model")
        appears(settings, "settings")
        comesToRest(pill)
        let y = pill.frame.midY
        func checkHeader() {
            XCTAssertEqual(pill.frame.midY, y, accuracy: 1)
            if settings.frame.midX < pill.frame.midX && (!pendant.exists || pendant.frame.midX > pill.frame.midX) {
                XCTAssertEqual(pill.frame.midY, settings.frame.midY, accuracy: 1)
                if pendant.exists {
                    XCTAssertEqual(pill.frame.midY, pendant.frame.midY, accuracy: 1)
                    XCTAssertEqual(pill.frame.midX, (settings.frame.midX + pendant.frame.midX) / 2, accuracy: 2)
                }
            }
        }
        checkHeader()
        app.swipeDown(velocity: .fast)
        appears(app.buttons["Scroll to bottom"], "reading history")
        checkHeader()
        app.swipeUp(velocity: .fast)
        comesToRest(pill)
        checkHeader()
    }

    /// Everything was answered when he closed the app, and Life wrote something long meanwhile.
    internal func testALongEntryReadAfterAColdStartIsOnTheScreen() {
        relaunchAllAnswered()
        theAnswerEndsAboveTheComposer()
    }

    /// It opens at the end of what he hasn't read, and one tap takes him to where he left off (`#26`).
    internal func testThePillTakesHimBackToWhereHeLeftOff() {
        relaunchAllAnswered()
        theAnswerEndsAboveTheComposer()
        let pill = app.buttons["1 new message"]
        appears(pill, "the pill, over an answer that starts above the screen")
        keep("Catch up")
        pill.tap()
        let start = text("Here is your whole week")
        poll("the answer's start") { self.isInView(start) && start.frame.minY > 0 }
        vanishes(pill, "the pill, once he reads from there")
        keep("Where he left off")
        // Read once it stood in front of him for a moment, and the older page is in: this Life takes 7 s for a page.
        Thread.sleep(forTimeInterval: 8)
        app.terminate()
        launch("LongAnswer", reset: false)
        theAnswerEndsAboveTheComposer()
        XCTAssertFalse(pill.exists, "read once, read for good")
    }

    /// He reads older messages when it lands (`#3`): nothing under his eyes moves, and the
    /// arrow says a message came and takes him to its start (`#26`).
    internal func testReadingOlderMessagesIsNeverPulledDown() {
        relaunchAllAnswered(holdingTheRead: true)
        app.swipeDown(velocity: .fast)
        let arrow = app.buttons["Scroll to bottom"]
        appears(arrow, "the arrow, once he reads further up")
        Thread.sleep(forTimeInterval: 1)
        let before = questionsInView()
        XCTAssertFalse(before.isEmpty, "older messages on the screen")
        XCTAssertFalse(answerEnd.exists, "before the read")
        letSlowAnswersLand()
        poll("the read") { self.answerEnd.exists }
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(questionsInView(), before)
        let pill = app.buttons["1 new message"]
        appears(pill, "the arrow says what came below him")
        XCTAssertFalse(arrow.exists, "one button, never two")
        keep("Came while he read further up")
        pill.tap()
        let start = text("Here is your whole week")
        poll("the answer's start") { self.isInView(start) && start.frame.minY > 0 }
        vanishes(pill, "the pill, once he reads from there")
        keep("At its start")
    }

    /// He closes the app while Life writes a long answer and opens it again.
    internal func testTheAnswerReadAfterARelaunchIsOnTheScreen() {
        relaunchWhileLifeAnswers()
        theAnswerEndsAboveTheComposer()
        XCTAssertEqual(calls().filter { $0["tool"] as? String == "ask_life" }.count, 1, "asked once")
    }

    /// The same, but he scrolled up and back down before the read: the answer grows below his question, which stays where
    /// it is (`#6`).
    internal func testTheAnswerReadAfterHeScrolledBackDownMovesNothing() {
        relaunchWhileLifeAnswers(holdingTheRead: true)
        let question = text("Plan my week")
        comesToRest(question)
        let bottom = question.frame.minY
        app.swipeDown(velocity: .fast)
        XCTAssertGreaterThan(question.frame.minY, bottom + 100, "scrolled up")
        app.swipeUp(velocity: .fast)
        app.swipeUp(velocity: .fast)
        // Nothing of his touch is left when the answer lands: he rests where the launch had put him.
        comesToRest(question)
        XCTAssertEqual(question.frame.minY, bottom, accuracy: 1, "back at the bottom")
        XCTAssertFalse(answerEnd.exists, "before the read")
        letSlowAnswersLand()
        poll("the read") { self.answerEnd.exists }
        Thread.sleep(forTimeInterval: 3)
        XCTAssertEqual(question.frame.minY, bottom, accuracy: 1, "his question stays where it is")
        XCTAssertTrue(isInView(text("Here is your whole week")), "the answer starts under it")
        keep("The answer under his question")
    }

    /// The thread draws its newest turns first: scrolling up brings every turn it kept, and the arrow brings him back.
    internal func testScrollingUpReachesTheOldestKeptTurn() {
        launch("LongAnswer")
        poll("the thread read") { self.isInView(self.kept) }
        let oldest = text("Where did I park?")
        for _ in 0..<25 where !isInView(oldest) { app.swipeDown(velocity: .fast) }
        XCTAssertTrue(isInView(oldest), "the oldest turn")
        // His computer stops answering: his scrolling asks it again, nothing else does.
        step(2)
        app.swipeDown(velocity: .fast)
        Thread.sleep(forTimeInterval: 1)
        let failed = calls().filter { $0["unreachable"] != nil }.count
        Thread.sleep(forTimeInterval: 3)
        let more = calls().filter { $0["unreachable"] != nil }.count - failed
        XCTAssertLessThan(more, 10, "a failed read of earlier turns never repeats by itself")
        app.buttons["Scroll to bottom"].tap()
        poll("the newest turn again") { self.isInView(self.kept) }
    }

    /// Older turns drawn above a fling never throw him to their top (his report of 23 Dec 2026): one fling goes about as far
    /// as the next, and a turn he reads stays where it is while the ones above are drawn.
    internal func testOlderTurnsDrawnAboveAFlingNeverThrowHim() {
        launch("LongAnswer")
        poll("the thread read") { self.isInView(self.kept) }
        // The thread fades in: a swipe before that is lost.
        Thread.sleep(forTimeInterval: 1)
        let oldest = text("Where did I park?")
        app.swipeDown(velocity: .fast)
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertFalse(isInView(oldest), "one fling never crosses 40 turns")
        restsWhereHeReads()
        var flings = 1
        while !isInView(oldest), flings < 25 {
            app.swipeDown(velocity: .fast)
            flings += 1
        }
        XCTAssertGreaterThan(flings, 4, "40 turns take several flings")
    }

    /// A late reply takes him to the question it answers, far above every turn drawn at launch.
    internal func testALateReplyReachesItsOldQuestion() {
        launch("LongAnswer")
        poll("the thread read") { self.isInView(self.kept) }
        // The rows settle just after they are first drawn: a tap before that lands beside the button.
        Thread.sleep(forTimeInterval: 1)
        app.buttons["Where did I park?"].firstMatch.tap()
        poll("his old question") { self.isInView(self.app.staticTexts["Where did I park?"]) }
        Thread.sleep(forTimeInterval: 2)
        XCTAssertTrue(isInView(app.staticTexts["Where did I park?"]), "and it stays there")
    }

    /// A jump into the middle of the thread lands on its question, with older turns still to draw above it.
    internal func testALateReplyReachesAQuestionHalfwayUp() {
        launch("LongAnswer")
        poll("the thread read") { self.isInView(self.kept) }
        Thread.sleep(forTimeInterval: 1)
        let question = "When does the lake house open?"
        app.buttons[question].firstMatch.tap()
        poll("his old question") { self.isInView(self.app.staticTexts[question]) }
        Thread.sleep(forTimeInterval: 1)
        let place = app.staticTexts[question].frame
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(app.staticTexts[question].frame, place, "and it stays there")
        app.swipeDown(velocity: .fast)
        restsWhereHeReads()
        let oldest = app.staticTexts["Where did I park?"]
        XCTAssertFalse(isInView(oldest), "his next fling goes no further than another")
        for _ in 0..<10 where !isInView(oldest) { app.swipeDown(velocity: .fast) }
        XCTAssertTrue(isInView(oldest), "every older turn is still there")
    }

    /// At rest, five screens are drawn above him: not a point of it shows.
    private func restsWhereHeReads() {
        var read = questionsInView()
        poll("the fling's end") {
            defer { read = self.questionsInView() }
            return read == self.questionsInView()
        }
        XCTAssertFalse(read.isEmpty, "turns on the screen")
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(questionsInView(), read)
    }

    /// The last question of the thread as it was kept.
    private var kept: XCUIElement { text("What should I pack?") }
    /// The answer's last paragraph (each paragraph is its own element).
    private var answerEnd: XCUIElement { text("If the week fills up") }

    /// His questions on the screen, each with its place, from one look at the tree: asking row by row outlasts the read.
    private func questionsInView() -> [String] {
        var found: [String] = []
        func look(_ node: any XCUIElementSnapshot) {
            if node.elementType == .staticText, node.label.hasSuffix("?") || node.label.hasPrefix("Remind me"),
                node.frame.maxY > 0, node.frame.minY < 700
            {
                found.append("\(node.label) \(Int(node.frame.minY.rounded()))")
            }
            node.children.forEach(look)
        }
        (try? app.snapshot()).map(look)
        return found
    }

    private func relaunchAllAnswered(holdingTheRead: Bool = false) {
        launch("LongAnswer")
        poll("the thread, all answered") { self.isInView(self.kept) }
        // The thread is written to disk just after it is drawn.
        Thread.sleep(forTimeInterval: 1)
        app.terminate()
        step(1)
        if holdingTheRead { holdSlowAnswers() }
        launch("LongAnswer", reset: false)
        poll("the kept thread at its bottom") { self.isInView(self.kept) }
        XCTAssertFalse(answerEnd.exists, "the kept thread is drawn before the read")
    }

    private func relaunchWhileLifeAnswers(holdingTheRead: Bool = false) {
        launch("LongAnswer")
        poll("the thread read, and kept") { self.isInView(self.kept) }
        askLife("Plan my week")
        appears(text("Here is your"), "the answer being written")
        app.terminate()
        step(1)
        if holdingTheRead { holdSlowAnswers() }
        launch("LongAnswer", reset: false)
        appears(text("Plan my week"), "his question, kept, before the read")
        XCTAssertFalse(answerEnd.exists, "before the read")
    }

    /// Untouched, and still so later: the empty chat lasted as long as nobody scrolled.
    private func theAnswerEndsAboveTheComposer() {
        poll("the end of the answer above the composer") { self.isInView(self.answerEnd) }
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue(isInView(answerEnd), "still there")
        let room = field.frame.minY - answerEnd.frame.maxY
        // Its actions stand under it, and the pill clear of them.
        XCTAssertTrue((0..<150).contains(room), "right above the composer, not \(room) pt over it")
        keep("The end of the answer")
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    private func isInView(_ row: XCUIElement) -> Bool {
        row.exists && row.frame.height > 0 && row.frame.maxY > 0 && row.frame.minY < field.frame.minY
    }

    deinit { _ = () }
}
