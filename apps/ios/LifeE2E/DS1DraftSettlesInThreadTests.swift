import XCTest

/// DS1, regression case `draft-settles-in-thread`: a draft of three messages sent from its card in the thread. While it
/// goes nothing above or around it moves; then the card gives way to its one settled row. Made-up people only.
@MainActor internal final class DS1DraftSettlesInThreadTests: FlowTest {
    internal func testADraftSettlesInTheThread() {
        launch("DS1")
        tap(AID.draftExpand(Self.ask))
        let send: XCUIElement = element(AID.askAnswer(Self.ask, "send"))
        poll("the whole draft, its Send in reach") { send.exists && send.isHittable }
        let last: XCUIElement = text("Are you free the weekend after next?")
        // The card has opened and the thread rests.
        Thread.sleep(forTimeInterval: 1)
        let resting: CGFloat = last.frame.minY
        send.tap()
        appears(saying("Sending…"), "that it is going, where Send was")
        XCTAssertFalse(send.exists, "nothing left to tap while it goes")
        XCTAssertEqual(last.frame.minY, resting, accuracy: 1, "the draft stays put while it goes")
        step(1)  // Life has sent it.
        rowSays(Self.settled)
        vanishes(last, "the draft, once its row says it went")
        XCTAssertTrue(text("Reply to Lena about Sunday").exists)
        XCTAssertEqual(sends().count, 1)
    }

    deinit { _ = () }
}
