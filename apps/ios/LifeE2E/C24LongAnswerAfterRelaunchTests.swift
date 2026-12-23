import XCTest

/// Regression case `relaunched-ask-keeps-its-pin`, acceptance `#1` and `#6`: he closes the app while Life writes a long
/// answer and opens it again. The answer the first read brings stands under his question, with no touch from him.
@MainActor internal final class C24LongAnswerAfterRelaunchTests: FlowTest {
    internal func testTheAnswerReadAfterARelaunchIsOnTheScreen() {
        launch("LongAnswer")
        askLife("Plan my week")
        appears(text("Here is your"), "the answer being written")
        app.terminate()
        step(1)
        launch("LongAnswer", reset: false)
        appears(text("Waiting for a connection"), "his question, kept, before the read")
        XCTAssertTrue(isOnScreen(text("Plan my week")), "his question, at arrival")

        let answer: XCUIElement = text("Here is your whole week")
        poll("the answer on the screen, untouched") { self.isOnScreen(answer) }
        XCTAssertTrue(isOnScreen(text("Plan my week")), "his question above it")
        // It stays: the empty chat lasted as long as nobody scrolled.
        Thread.sleep(forTimeInterval: 3)
        XCTAssertTrue(isOnScreen(answer), "the answer, still there")
        XCTAssertTrue(isOnScreen(text("Plan my week")), "his question, still there")
        XCTAssertEqual(calls().filter { $0["tool"] as? String == "ask_life" }.count, 1, "asked once")
    }

    /// Its first line stands between the top of the screen and the composer.
    private func isOnScreen(_ row: XCUIElement) -> Bool {
        row.exists && row.frame.minY > 0 && row.frame.minY < field.frame.minY
    }

    deinit { _ = () }
}
