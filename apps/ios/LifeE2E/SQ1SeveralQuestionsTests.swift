import XCTest

/// SQ1: Life asks three questions in one answer. They all show with one open, his answers fold into lines and go as one
/// reply, and a changed answer goes as another without moving the questions. Keeps a picture of each state. No model.
@MainActor internal final class SQ1SeveralQuestionsTests: FlowTest {
    private static let largestText = [
        "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]

    override internal func tearDown() async throws {
        XCUIDevice.shared.appearance = .dark
        try await super.tearDown()
    }

    internal func testHeAnswersThenChangesOneLight() { answersThenChanges(in: .light) }
    internal func testHeAnswersThenChangesOneDark() { answersThenChanges(in: .dark) }
    internal func testLifeSettlesOneLight() { settles(in: .light) }
    internal func testLifeSettlesOneDark() { settles(in: .dark) }

    internal func testTheLargestText() {
        ask("SQ1", in: .light, extraArguments: Self.largestText)
        keep("largest text")
    }

    private func answersThenChanges(in appearance: XCUIDevice.Appearance) {
        ask("SQ1", in: appearance)
        XCTAssertFalse(button("Friday").exists, "one question open")
        keep("1 three questions, one open")
        button("Small").tap()
        appears(button("Friday"), "the next question")
        button("Friday").tap()
        appears(button("Tape"), "the last question")
        XCTAssertEqual(asks().count, 1, "nothing sent yet")
        button("Boxes, large").tap()
        button("Tape").tap()
        button("Done").tap()
        appears(text("Booked"), "Life's answer to all three")
        XCTAssertEqual(asks().last, "Van: Small\nDay: Friday\nThings: Boxes, large, Tape")
        keep("2 answered")

        let first = button("Van")
        let place = first.frame.minY
        button("Day").tap()
        appears(button("Saturday"), "the question again")
        button("Saturday").tap()
        appears(text("Moved to Saturday"), "Life's answer to the change")
        XCTAssertEqual(asks().last, "Day: Saturday")
        XCTAssertEqual(first.frame.minY, place, accuracy: 2, "the questions stayed where he read them")
        keep("3 one changed")
    }

    private func settles(in appearance: XCUIDevice.Appearance) {
        ask("SQ2", in: appearance)
        askLife("I told Sam Friday")
        appears(text("Friday it is"), "Life's answer")
        app.swipeDown()
        appears(button("Not right?"), "how Life knows")
        keep("settled")
    }

    private func ask(_ scenario: String, in appearance: XCUIDevice.Appearance, extraArguments: [String] = []) {
        XCUIDevice.shared.appearance = appearance
        launch(
            scenario, extraArguments: extraArguments + ["-appearance", appearance == .light ? "Light" : "Dark"])
        askLife("Help me plan the move")
        appears(button("Small"), "the first question")
    }

    /// A button by the start of what it says, or any words in it.
    private func button(_ words: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    private func asks() -> [String] {
        calls().filter { $0["tool"] as? String == "ask_life" }.compactMap { $0["words"] as? String }
    }

    private func keep(_ name: String) {
        // The open question and the rows still move for a moment.
        Thread.sleep(forTimeInterval: 1.5)
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (
            "\(name), \(XCUIDevice.shared.appearance == .light ? "light" : "dark")", .keepAlways
        )
        add(shot)
    }

    deinit { _ = () }
}
