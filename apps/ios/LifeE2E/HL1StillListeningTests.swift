import XCTest

/// HL1: his "Hey Life" went; the working line says "Still listening" until the real window closes, and his new words
/// move it to the composer. Nothing in the row moves. Keeps a picture of each state, light and dark.
@MainActor internal final class HL1StillListeningTests: FlowTest {
    private var line: XCUIElement { text("Still listening") }

    override internal func tearDown() async throws {
        XCUIDevice.shared.appearance = .dark
        try await super.tearDown()
    }

    internal func testItLeavesWithItsWindowLight() { closes(in: .light) }
    internal func testItLeavesWithItsWindowDark() { closes(in: .dark) }
    internal func testHisNewWordsTakeOverLight() { takesOver(in: .light) }
    internal func testHisNewWordsTakeOverDark() { takesOver(in: .dark) }

    /// × on the rest: the row closes at once, and the request that went stays (his report of 23 Dec 2026).
    internal func testCancellingTheRestClosesTheRow() {
        takesOver(in: .dark)
        app.buttons["Cancel Hey Life"].tap()
        vanishes(app.buttons["Cancel Hey Life"], "the pendant's row", within: 2)
        XCTAssertFalse(text("and keep Friday free").exists, "his cancelled words")
        XCTAssertTrue(text("Hey Life, plan my week").exists, "the request that went")
        keep("5 cancelled")
    }

    private func send(in appearance: XCUIDevice.Appearance) {
        XCUIDevice.shared.appearance = appearance
        launch("HL1", extraArguments: ["-e2eHeyLife", "YES"])
        appears(field, "the thread")
        step(1)
        appears(text("Hey Life, plan my week"), "his request")
        appears(line, "Still listening")
        keep("1 just sent")
    }

    private func closes(in appearance: XCUIDevice.Appearance) {
        send(in: appearance)
        appears(text("Reading your asks"), "Life's step beside it")
        // Life's answer may start before the window closes, so his own words are what must not move.
        let request = text("Hey Life, plan my week")
        let place = request.frame
        keep("2 still listening")
        vanishes(line, "Still listening, once the window closed")
        XCTAssertEqual(request.frame, place)
        keep("4 window closed")
    }

    private func takesOver(in appearance: XCUIDevice.Appearance) {
        send(in: appearance)
        step(2)
        Thread.sleep(forTimeInterval: 0.6)
        XCTAssertTrue(line.exists)
        keep("3a speaking again")
        step(3)
        appears(text("and keep Friday free"), "his new words")
        vanishes(line, "Still listening, in the composer now")
        keep("3b his new words")
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (
            "\(name), \(XCUIDevice.shared.appearance == .light ? "light" : "dark")", .keepAlways
        )
        add(shot)
    }
}
