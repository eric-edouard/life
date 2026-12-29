import XCTest

/// Acceptance `#6` / `#7`: he comes back with his last question's answer room still below it. Life speaking first
/// arrives inside that room without jumping his question; nothing to say leaves it where it was.
@MainActor internal final class SF1SpeaksFirstTests: FlowTest {
    internal func testLifeSpeakingFirstArrivesInsideAnswerRoomWithoutJumping() {
        let bubbleEnd = askAndLeave()
        step(1)
        app.activate()
        appears(question, "his question")
        let stands = question.frame.maxY
        if !said.exists { XCTAssertEqual(stands, bubbleEnd, accuracy: 2, "still at the top") }
        poll("Life's message") { self.said.exists }
        Thread.sleep(forTimeInterval: 2)
        // Life's short message consumes the answer room beneath his bubble; nothing jumps in one cut.
        XCTAssertEqual(question.frame.maxY, bubbleEnd, accuracy: 2, "bubble end stays put as room is used up")
        XCTAssertGreaterThan(said.frame.minY, question.frame.maxY, "Life's message sits below his bubble")
        XCTAssertLessThan(said.frame.maxY, field.frame.minY, "Life's message is visible above the composer")
        XCTAssertEqual(app.staticTexts.matching(identifier: "Plan my week").count, 1, "his question once")
        keep("Life spoke")
    }

    internal func testNothingToSayLeavesHisQuestionAtTheTop() {
        let bubbleEnd = askAndLeave()
        app.activate()
        Thread.sleep(forTimeInterval: 3)
        XCTAssertEqual(question.frame.maxY, bubbleEnd, accuracy: 2)
        XCTAssertFalse(said.exists)
    }

    private var question: XCUIElement { app.staticTexts["Plan my week"].firstMatch }
    private var said: XCUIElement { text("Your train leaves at six") }

    /// Where his question's end stands once he left the app.
    private func askAndLeave() -> CGFloat {
        launch("SpeaksFirst")
        poll("the thread") { self.text("What should I pack?").exists }
        field.tap()
        appears(app.keyboards.firstMatch, "the keyboard")
        field.typeText("Plan my week")
        app.buttons["Send"].tap()
        appears(text("Tuesday is the full day"), "the answer")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.4)).tap()
        vanishes(app.keyboards.firstMatch, "the keyboard put away")
        Thread.sleep(forTimeInterval: 2)
        let bubbleEnd = question.frame.maxY
        XCTAssertLessThan(bubbleEnd, app.frame.height / 3, "his question at the top")
        keep("His question in answer room")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10), "in the background")
        return bubbleEnd
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    deinit { _ = () }
}
