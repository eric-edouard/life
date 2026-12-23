import XCTest

/// TL1: a visual in an answer draws its page, and a matter link inside it opens that matter's page. No model.
@MainActor internal final class TL1LinkInVisualTests: FlowTest {
    internal func testALinkInsideAVisualOpensItsMatter() {
        launch("TL1")
        askLife("How did the watch repair go?")
        let opens: XCUIElement = app.webViews.links["Shop quoted the repair"]
        appears(opens, "the visual's link to its matter")
        XCTAssertFalse(text("Getting the watch repaired").exists, "no matter page yet")
        opens.tap()
        appears(text("Getting the watch repaired"), "the matter's page")
    }

    deinit { _ = () }
}
