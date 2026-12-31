import XCTest

/// MS23, regression case `draft-send-moves-nothing-in-a-long-chat`: a three-bubble draft sent in a chat longer than the
/// screen, under a message he had not read, with Life's reads landing as a real network's do: each message about a second
/// after the last, the third after the send is done. His bubbles become the real ones where they stand. The same after a
/// Send that did not go (MS24): why it did not, and Try again, keep their room too.
/// And his own message that does not go (MS25) never blinks as its bubble says so.
@MainActor internal final class MS23DraftSendsStillInALongChatTests: FlowTest {
    internal func testNothingMoves() throws { try sendsStill("MS23") }

    internal func testNothingMovesOnTryAgain() throws {
        try sendsStill("MS24") { send in
            send.tap()
            poll("Try again in Send's place") { send.isHittable && send.label == "Try again" }
        }
    }

    internal func testAMessageThatDoesNotGoNeverBlinks() throws {
        let words = "Running ten minutes late"
        launch("MS25")
        tap(AID.messagingTab)
        tap(AID.chatRow)
        let composer = app.textFields.matching(identifier: AID.chatComposer).firstMatch
        poll("the composer") { composer.exists && composer.isHittable }
        composer.tap()
        app.typeText(words)
        app.buttons.matching(NSPredicate(format: "label == 'Send' AND NOT identifier BEGINSWITH 'ask.answer.'"))
            .firstMatch.tap()
        appears(app.buttons["Try again"].firstMatch, "his message, not sent")
        Thread.sleep(forTimeInterval: 1)
        let frames = try drawnFrames()
        let opacity = frames.map { ($0.m["bubble: \(words)"] ?? []).reduce(0) { $0 + ($1.last ?? 0) } }
        let shown = try XCTUnwrap(opacity.firstIndex { $0 >= 0.55 }, "his bubble, drawn")
        XCTAssertGreaterThanOrEqual(opacity[shown...].min() ?? 0, 0.55, "his bubble blinked")
        let captions = frames.flatMap { ($0.m["caption"] ?? []).map { $0[0] + $0[2] } }
        XCTAssertFalse(captions.isEmpty, "Sending… under it")
        let slid = (captions.max() ?? 0) - (captions.min() ?? 0)
        XCTAssertLessThanOrEqual(slid, 1, "its status slid sideways")
    }

    private func sendsStill(_ scenario: String, after first: (XCUIElement) -> Void = { _ in }) throws {
        launch(scenario, clock: "2026-12-09T12:00:00Z")
        tap(AID.messagingTab)
        tap(AID.chatRow)
        let send: XCUIElement = element(AID.askAnswer(Self.ask, "send"))
        poll("the draft's Send") { send.exists && send.isHittable }
        first(send)
        let sentBefore = sends().count
        Thread.sleep(forTimeInterval: 1.5)
        try nothingMoves(during: 9, mayGo: ["answer: "]) {
            steps(at: [0.8, 2.6, 3.4, 5.2])
            send.tap()
        }
        appears(app.staticTexts["Sent"].firstMatch, "one status, under the last")
        XCTAssertEqual(sends().count, sentBefore + 1, "one answer, sent once")
    }

    deinit { _ = () }
}
