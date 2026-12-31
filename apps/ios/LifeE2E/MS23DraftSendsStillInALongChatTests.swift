import XCTest

/// MS23, regression case `draft-send-moves-nothing-in-a-long-chat`: a three-bubble draft sent in a chat longer than the
/// screen, under a message he had not read, with Life's reads landing as a real network's do: each message about a second
/// after the last, the third after the send is done. His bubbles become the real ones where they stand.
@MainActor internal final class MS23DraftSendsStillInALongChatTests: FlowTest {
    internal func testNothingMoves() {
        launch("MS23", clock: "2026-12-09T12:00:00Z")
        tap(AID.messagingTab)
        tap(AID.chatRow)
        let send: XCUIElement = element(AID.askAnswer(Self.ask, "send"))
        poll("the draft's Send") { send.exists && send.isHittable }
        Thread.sleep(forTimeInterval: 1.5)
        nothingMoves(during: 9, mayGo: ["answer: "]) {
            steps(at: [0.8, 2.6, 3.4, 5.2])
            send.tap()
        }
        appears(app.staticTexts["Sent"].firstMatch, "one status, under the last")
        XCTAssertEqual(sends().count, 1, "one answer, sent once")
    }

    deinit { _ = () }
}
