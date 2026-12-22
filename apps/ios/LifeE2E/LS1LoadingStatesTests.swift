import XCTest

/// LS1: while a first read runs, a page shows Life's spinner and nothing made up (`PageLoading`): an ask no answer it
/// could tap, the thread no words of its own. Then the content takes its place. Made-up asks and words only; the
/// scenario slows the one read both wait for.
@MainActor internal final class LS1LoadingStatesTests: FlowTest {
    internal func testAnAskWaitsUnderTheSpinnerThenShows() {
        launch("LS1", open: "life://open?ref=\(Self.ask)")
        let send: XCUIElement = element(AID.askAnswer(Self.ask, "send"))
        appears(element(AID.pageLoading), "the spinner")
        XCTAssertFalse(send.exists, "an answer before its ask")
        shot("ask loading")
        appears(send, "the ask's answer")
        vanishes(element(AID.pageLoading), "the spinner, gone")
    }

    internal func testTheThreadWaitsUnderTheSpinnerThenShows() {
        launch("LS1Thread")
        appears(element(AID.pageLoading), "the spinner")
        XCTAssertFalse(text("Ask Life anything").exists, "the empty thread's words before it is read")
        XCTAssertFalse(element(AID.onboarding("Later")).exists, "the interview's prompt before the thread is read")
        shot("thread loading")
        appears(text("When is the dentist?"), "his words, read")
        vanishes(element(AID.pageLoading), "the spinner, gone")
    }
}
