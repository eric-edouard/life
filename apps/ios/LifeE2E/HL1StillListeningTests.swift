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

    /// × on the rest: the row closes at once, and the request that went stays (his report of 23 Dec 2026).
    internal func testCancellingTheRestClosesTheRow() {
        takesOver(in: .dark)
        app.buttons["Cancel Hey Life"].tap()
        vanishes(app.buttons["Cancel Hey Life"], "the pendant's row", within: 2)
        XCTAssertFalse(text("and keep Friday free").exists, "his cancelled words")
        XCTAssertTrue(text("Hey Life, plan my week").exists, "the request that went")
        keep("5 cancelled")
    }

    /// The ring turns in place while the field around it grows (his report of 23 Dec 2026): the film shows it.
    internal func testConfirmingItsHimLight() { confirms(in: .light) }
    internal func testConfirmingItsHimDark() { confirms(in: .dark) }

    private func confirms(in appearance: XCUIDevice.Appearance) {
        launch(
            "HL1", extraArguments: ["-e2eHeyLife", "YES", "-appearance", appearance == .light ? "Light" : "Dark"])
        appears(field, "the thread")
        step(4)
        appears(text("Confirming it’s you…"), "Life checking his voice")
        settles(text("Hey Life, plan my week"), "his words")
        Thread.sleep(forTimeInterval: 2)
        keep("6 confirming")
    }

    /// The recording never came: no spinner, the reason in plain words, his words kept with Send and Cancel.
    internal func testWordsWaitForHisTap() {
        launch("HL1", extraArguments: ["-e2eHeyLife", "YES"])
        appears(field, "the thread")
        step(5)
        appears(text("Waiting for the recording…"), "the wait")
        appears(text("Couldn’t confirm your voice."), "why it stopped waiting", within: 30)
        settles(text("Hey Life, plan my week"), "his words")
        Thread.sleep(forTimeInterval: 1)
        keep("7 waits for his tap")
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
        let (place, fieldTop) = (request.frame, field.frame.minY)
        keep("3a speaking again")
        step(3)
        let words = text("and keep Friday free")
        appears(words, "his new words")
        vanishes(line, "Still listening, in the composer now")
        settles(words, "the composer, grown to his words")
        XCTAssertLessThan(words.frame.minY, fieldTop)
        XCTAssertEqual(request.frame, place)
        keep("3b his new words")
    }

    /// Waits until `element` holds one frame over five reads, a tenth of a second apart: what it grows in has stopped.
    private func settles(_ element: XCUIElement, _ what: String) {
        appears(element, what)
        var (last, held) = (CGRect.null, 0)
        poll("\(what), at rest") {
            let now = element.frame
            (last, held) = (now, now == last ? held + 1 : 0)
            return held >= 4
        }
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (
            "\(name), \(XCUIDevice.shared.appearance == .light ? "light" : "dark")", .keepAlways
        )
        add(shot)
    }
}
