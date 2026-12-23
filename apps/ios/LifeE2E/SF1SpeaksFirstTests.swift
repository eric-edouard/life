import XCTest

/// Acceptance `#7`: he comes back with his last question pinned at the top. Life speaking takes the thread to its
/// bottom; nothing to say leaves it where it was.
@MainActor internal final class SF1SpeaksFirstTests: FlowTest {
    internal func testLifeSpeakingFirstTakesTheThreadToItsBottom() {
        let pinned = askAndLeave()
        step(1)
        app.activate()
        appears(question, "his question")
        // The read is slow: until the message is there, nothing moves.
        let stands = question.frame.minY
        if !said.exists { XCTAssertEqual(stands, pinned, accuracy: 2, "still at the top") }
        poll("Life's message") { self.said.exists }
        Thread.sleep(forTimeInterval: 2)
        let room = field.frame.minY - said.frame.maxY
        XCTAssertTrue((0..<130).contains(room), "right above the composer, not \(room) pt over it")
        XCTAssertNotEqual(question.frame.minY, pinned, accuracy: 20)
        XCTAssertEqual(app.staticTexts.matching(identifier: "Plan my week").count, 1, "his question once")
        keep("Life spoke")
    }

    internal func testNothingToSayLeavesHisQuestionAtTheTop() {
        let pinned = askAndLeave()
        app.activate()
        Thread.sleep(forTimeInterval: 3)
        XCTAssertEqual(question.frame.minY, pinned, accuracy: 2)
        XCTAssertFalse(said.exists)
    }

    private var question: XCUIElement { app.staticTexts["Plan my week"].firstMatch }
    private var said: XCUIElement { text("Your train leaves at six") }

    /// Where his question stands, pinned, once he left the app.
    private func askAndLeave() -> CGFloat {
        launch("SpeaksFirst")
        poll("the thread") { self.text("What should I pack?").exists }
        // Not `askLife`: its drag puts the keyboard away and takes the question off the top.
        field.tap()
        appears(app.keyboards.firstMatch, "the keyboard")
        field.typeText("Plan my week")
        app.buttons["Send"].tap()
        appears(text("Tuesday is the full day"), "the answer")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.4)).tap()
        vanishes(app.keyboards.firstMatch, "the keyboard put away")
        Thread.sleep(forTimeInterval: 2)
        let pinned = question.frame.minY
        XCTAssertLessThan(pinned, app.frame.height / 4, "his question at the top")
        keep("His question pinned")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10), "in the background")
        return pinned
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    deinit { _ = () }
}
