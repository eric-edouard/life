import XCTest

/// HL1: his "Hey Life" went; the working line says "Still listening" until the real window closes, and his new words
/// move it to the composer. His request and Life's step keep their place as the label leaves, and his request keeps it
/// while he adds to it (`docs/design/thread-scroll-acceptance.md` #6, #7). Keeps a picture of each state, light and dark.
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
        // The scenario's pace: the step comes at 9 s, the window closes at 13 s, the answer starts at 18 s.
        let step = text("Reading your asks")
        appears(step, "Life's step beside it")
        let request = text("Hey Life, plan my week")
        keep("2 still listening")
        // Read after the picture: the step has settled by then.
        let (place, stepPlace) = (request.frame, step.frame)
        XCTAssertTrue(line.exists)
        vanishes(line, "Still listening, once the window closed")
        XCTAssertEqual(step.frame, stepPlace)
        XCTAssertEqual(request.frame, place)
        keep("4 window closed")
    }

    private func takesOver(in appearance: XCUIDevice.Appearance) {
        send(in: appearance)
        step(2)
        Thread.sleep(forTimeInterval: 0.6)
        XCTAssertTrue(line.exists)
        let request = text("Hey Life, plan my week")
        let place = request.frame
        keep("3a speaking again")
        step(3)
        appears(text("and keep Friday free"), "his new words")
        vanishes(line, "Still listening, in the composer now")
        XCTAssertEqual(request.frame, place)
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
