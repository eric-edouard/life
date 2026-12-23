import XCTest

/// Regression case `relaunched-ask-keeps-its-pin`, acceptance `#1` and `#6`: the first read after a cold start brings
/// something long. Rows stay on the screen, with no touch from him.
@MainActor internal final class C24LongAnswerAfterRelaunchTests: FlowTest {
    /// He closes the app while Life writes a long answer and opens it again: the answer stands under his question.
    internal func testTheAnswerReadAfterARelaunchIsOnTheScreen() {
        relaunchWhileLifeAnswers()
        XCTAssertTrue(isInUpperHalf(question), "his question at the top, at arrival")
        aRowShowsOnceRead()

        poll("the answer's first line on the screen, untouched") { self.startsOnScreen(self.answer) }
        // It stays: the empty chat lasted as long as nobody scrolled.
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue(startsOnScreen(answer), "the answer, still there")
        XCTAssertTrue(isInUpperHalf(question), "his question above it")
        XCTAssertEqual(calls().filter { $0["tool"] as? String == "ask_life" }.count, 1, "asked once")
    }

    /// The same, but he scrolled up and back down before the read: the thread rests at its bottom, its pin released.
    internal func testTheAnswerReadAfterHeScrolledBackDownIsOnTheScreen() {
        relaunchWhileLifeAnswers()
        app.swipeDown()
        app.swipeUp()
        app.swipeUp()
        XCTAssertTrue(waiting.exists, "back at the bottom before the read")
        aRowShowsOnceRead()
    }

    /// Everything was answered when he closed the app, and Life wrote something long meanwhile (asked on his computer):
    /// the thread rests at its bottom as the first read adds it.
    internal func testALongEntryReadAfterAColdStartIsOnTheScreen() {
        launch("LongAnswer")
        poll("the thread, all answered", showsKeptRow)
        // The thread is written to disk just after it is drawn.
        Thread.sleep(forTimeInterval: 1)
        app.terminate()
        step(1)
        launch("LongAnswer", reset: false)
        poll("the kept thread at its bottom", showsKeptRow)
        XCTAssertFalse(answer.exists, "the kept thread is drawn before the read")

        poll("the new entry on the screen, untouched") { self.isInView(self.answer) }
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue(isInView(answer), "the new entry, still there")
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "ask_life" }, "nothing asked here")
    }

    private var question: XCUIElement { text("Plan my week") }
    private var answer: XCUIElement { text("Here is your whole week") }
    private var waiting: XCUIElement { text("Waiting for a connection") }

    private func relaunchWhileLifeAnswers() {
        launch("LongAnswer")
        poll("the thread read, and kept", showsKeptRow)
        askLife("Plan my week")
        appears(text("Here is your"), "the answer being written")
        app.terminate()
        step(1)
        launch("LongAnswer", reset: false)
        appears(waiting, "his question, kept, before the read")
    }

    /// The empty chat itself: the read settled his question and no part of any row is on the screen.
    private func aRowShowsOnceRead() {
        vanishes(waiting, "the read, which settles his question")
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(
            isInView(question) || isInView(answer) || showsKeptRow(), "EMPTY CHAT: no part of any row on the screen")
    }

    /// A row of the thread as the first launch kept it.
    private func showsKeptRow() -> Bool {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "since this morning"))
            .allElementsBoundByIndex.contains { isInView($0) }
    }

    /// Some of it stands between the top of the screen and the composer: at the bottom, a long answer shows its end.
    private func isInView(_ row: XCUIElement) -> Bool {
        row.exists && row.frame.height > 0 && row.frame.maxY > 0 && row.frame.minY < field.frame.minY
    }

    private func startsOnScreen(_ row: XCUIElement) -> Bool { isInView(row) && row.frame.minY > 0 }

    /// The upper half of the room above the composer.
    private func isInUpperHalf(_ row: XCUIElement) -> Bool {
        startsOnScreen(row) && row.frame.midY < field.frame.minY / 2
    }

    deinit { _ = () }
}
