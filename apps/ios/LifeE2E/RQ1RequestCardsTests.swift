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
        launch("A1", extraArguments: ["-appearance", name])
        let rows = app.buttons.matching(
            NSPredicate(format: "identifier BEGINSWITH 'ask.row.' AND value == 'Collapsed'"))
        appears(rows.firstMatch, "a folded request")
        keep("Folded, \(name)")
        for page in 1...3 {
            app.swipeDown()
            keep("Folded \(page), \(name)")
        }
        guard let row = rows.allElementsBoundByIndex.first(where: \.isHittable) else {
            XCTFail("no folded request on the screen")
            return
        }
        let (id, title) = (row.identifier, row.label)
        row.tap()
        let open = app.buttons.matching(NSPredicate(format: "identifier == %@ AND value == 'Expanded'", id)).firstMatch
        appears(open, "\(title), open")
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
