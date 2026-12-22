import XCTest

/// Acceptance `#15`: Copy and Reply sit under a settled answer, and Reply names that answer to Life.
@MainActor internal final class AnswerActionsTests: FlowTest {
    internal func testReplyNamesTheAnswerAndTheRowWaitsForAWholeAnswer() {
        launch("AnswerActions")
        let reply: XCUIElement = element("thread.answer.reply")
        appears(reply, "Reply under the settled answer")
        XCTAssertTrue(element("thread.answer.copy").exists, "Copy beside it")
        XCTAssertGreaterThanOrEqual(reply.frame.height, 40, "a full target for the finger")

        // Dropped, the bar leaves his words alone.
        field.tap()
        appears(app.keyboards.firstMatch, "the keyboard")
        field.typeText("Move it")
        tapAtRest(reply)
        appears(app.staticTexts["Replying to Life"], "the composer's reply bar")
        app.buttons["Cancel reply"].tap()
        vanishes(app.staticTexts["Replying to Life"], "the dropped reply")
        XCTAssertEqual(field.value as? String, "Move it")

        tapAtRest(reply)
        appears(app.staticTexts["Replying to Life"], "the reply bar again")
        app.buttons["Send"].tap()
        appears(app.buttons["Stop"], "Stop, while Life answers")
        XCTAssertEqual(rows, 1, "no row under an answer still being written")
        vanishes(app.staticTexts["Replying to Life"], "the sent reply")
        poll("the new answer settles with its own row") { self.rows == 2 }
        let ask: [String: Any]? = calls().first { $0["tool"] as? String == "ask_life" }
        XCTAssertEqual(ask?["words"] as? String, "Move it")
        XCTAssertEqual(ask?["about"] as? String, "Reply to #2 · Ask: When is the dentist? · Life: An answer.")
    }

    private var rows: Int { app.buttons.matching(identifier: "thread.answer.reply").count }

    deinit { _ = () }
}
