import XCTest

/// Acceptance `#15`: Copy, Reply and Share sit under a settled answer, and Reply names that answer to Life. An answer with
/// a visual has them under the visual, for its picture.
@MainActor internal final class AnswerActionsTests: FlowTest {
    internal func testReplyNamesTheAnswerAndTheRowWaitsForAWholeAnswer() {
        launch("AnswerActions")
        let reply: XCUIElement = element("thread.answer.reply")
        appears(reply, "Reply under the settled answer")
        XCTAssertTrue(element("thread.answer.copy").exists, "Copy beside it")
        XCTAssertTrue(element("thread.answer.share").exists, "Share beside it")
        photograph("words")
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

    /// A late reply is no turn of its own, and is replied to like any answer.
    internal func testALateReplyIsRepliedTo() {
        launch("LongAnswer")
        let origin: XCUIElement = app.buttons["When does the lake house open?"].firstMatch
        appears(origin, "the late reply, under the question it answers")
        Thread.sleep(forTimeInterval: 1)
        let replies: [XCUIElement] = app.buttons.matching(identifier: "thread.answer.reply").allElementsBoundByIndex
        guard let reply = replies.first(where: { $0.frame.minY > origin.frame.maxY }) else {
            XCTFail("no Reply under the late reply")
            return
        }
        tapAtRest(reply)
        appears(app.staticTexts["Replying to Life"], "the composer's reply bar")
    }

    /// Each visual has its own row, and the words none.
    internal func testTwoVisualsHaveARowEach() {
        launch("TwoVisuals")
        askLife("How did the watch repair go?")
        let copies: XCUIElementQuery = app.buttons.matching(NSPredicate(format: "label == 'Copy the picture'"))
        poll("a row under each visual") { copies.count == 2 && copies.allElementsBoundByIndex.allSatisfy(\.isEnabled) }
        XCTAssertFalse(app.buttons["Copy the answer"].exists, "none for the words")
        photograph("two visuals")
    }

    internal func testAVisualIsCopiedSharedAndRepliedToAsItsPictureDark() { visualAsItsPicture(in: "Dark") }
    internal func testAVisualIsCopiedSharedAndRepliedToAsItsPictureLight() { visualAsItsPicture(in: "Light") }

    private func visualAsItsPicture(in appearance: String) {
        launch("TL1", extraArguments: ["-appearance", appearance])
        askLife("How did the watch repair go?")
        let link: XCUIElement = app.webViews.links["Shop quoted the repair"]
        appears(link, "the visual")
        let copy: XCUIElement = app.buttons["Copy the picture"]
        poll("its picture can be taken") { copy.exists && copy.isEnabled }
        XCTAssertGreaterThan(copy.frame.minY, link.frame.midY, "under the visual")
        XCTAssertFalse(app.buttons["Copy the answer"].exists, "no second row for the words around it")
        photograph("visual")
        tapAtRest(copy)
        appears(app.buttons["Copied"], "the tick, once the picture is on the pasteboard")

        tapAtRest(app.buttons["Share the picture"])
        appears(app.otherElements["ActivityListView"], "the share sheet")
        photograph("share")
        app.swipeDown(velocity: .fast)
        vanishes(app.otherElements["ActivityListView"], "the closed share sheet")

        tapAtRest(app.buttons["Reply to this picture"])
        appears(app.staticTexts["Replying to Life"], "the composer's reply bar")
        appears(app.descendants(matching: .any)["Remove Watch repair.jpg"], "the picture in the tray")
        // The fake Life refuses every upload, so a tile that offers to try again is one whose upload began at the tap.
        let refused = NSPredicate(format: "label BEGINSWITH 'Try again:'")
        appears(app.buttons.matching(refused).firstMatch, "its upload, begun at the tap")
        photograph("reply")
    }

    private func photograph(_ name: String) {
        let shot: XCTAttachment = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private var rows: Int { app.buttons.matching(identifier: "thread.answer.reply").count }

    deinit { _ = () }
}
