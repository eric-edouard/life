import XCTest

/// RQ1: requests in the thread, each on its own card: folded, then one open. Its title shows once, and the next one keeps
/// its distance. Keeps a picture of each state. No model.
@MainActor internal final class RQ1RequestCardsTests: FlowTest {
    override internal func tearDown() async throws {
        XCUIDevice.shared.appearance = .dark
        try await super.tearDown()
    }

    internal func testRequestsStandOnTheirCardsLight() { foldedThenOpen(in: .light) }
    internal func testRequestsStandOnTheirCardsDark() { foldedThenOpen(in: .dark) }

    private func foldedThenOpen(in appearance: XCUIDevice.Appearance) {
        XCUIDevice.shared.appearance = appearance
        let name = appearance == .light ? "Light" : "Dark"
        launch("RQ1", extraArguments: ["-appearance", name])
        let row = element(AID.askRow("dec_000000000043"))
        appears(row, "the last request")
        keep("Folded, \(name)")
        let next = text("I will look at the boiler")
        XCTAssertGreaterThan(next.frame.minY - row.frame.maxY, 12, "room under the last one")
        row.tap()
        appears(app.buttons["Friday"], "its answers, in place")
        XCTAssertEqual(
            app.staticTexts.matching(NSPredicate(format: "label == 'Choose the boiler visit'")).count, 1,
            "its title once")
        keep("Open, \(name)")
    }

    private func keep(_ name: String) {
        Thread.sleep(forTimeInterval: 1.5)
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    deinit { _ = () }
}
