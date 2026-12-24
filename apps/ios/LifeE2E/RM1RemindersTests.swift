import XCTest

/// RM1: his reminders as approved (`docs/design/2026-12-23-reminders`): one rings, several wait, one he just set, and all
/// he has. Keeps a picture of each state, light and dark.
@MainActor internal final class RM1RemindersTests: FlowTest {
    override internal func tearDown() async throws {
        XCUIDevice.shared.appearance = .dark
        try await super.tearDown()
    }

    internal func testOneRingsLight() { rings(in: .light) }
    internal func testOneRingsDark() { rings(in: .dark) }
    internal func testSeveralWaitLight() { waitTogether(in: .light) }
    internal func testSeveralWaitDark() { waitTogether(in: .dark) }
    internal func testOneJustSetLight() { isSet(in: .light) }
    internal func testOneJustSetDark() { isSet(in: .dark) }
    internal func testOneJustChangedLight() { isChanged(in: .light) }
    internal func testOneJustChangedDark() { isChanged(in: .dark) }
    internal func testAllHeHasLight() { areListed(in: .light) }
    internal func testAllHeHasDark() { areListed(in: .dark) }

    private func open(_ scenarioStep: Int, in appearance: XCUIDevice.Appearance) {
        XCUIDevice.shared.appearance = appearance
        step(scenarioStep)
        launch(
            "RM1", extraArguments: ["-AppleLocale", "en_GB", "-appearance", appearance == .light ? "Light" : "Dark"])
    }

    private func rings(in appearance: XCUIDevice.Appearance) {
        open(0, in: appearance)
        appears(button("Done: Take your vitamins"), "Done")
        keep("ring 1 alone")
        press("Later: Take your vitamins")
        appears(button("In an hour: Take your vitamins"), "Later's moments")
        keep("ring 2 when")
        press("Another time: Take your vitamins")
        appears(text("When should “Take your vitamins” come back?"), "the field asks when")
        keep("ring 3 another time")
        press("At 12:30: Take your vitamins")
        appears(text("Back at 12:30"), "when it comes back")
        appears(field, "the field at rest")
        keep("ring 4 put off")
        XCTAssertEqual(taps().map { $0["answer"] as? String }, ["later"])
        XCTAssertEqual(taps().first?["at"] as? String, "2026-11-18T12:30:00Z")
    }

    private func waitTogether(in appearance: XCUIDevice.Appearance) {
        open(1, in: appearance)
        appears(text("Three left from this morning."), "how many wait")
        keep("several 1 waiting")
        press("Done: Take your vitamins")
        appears(text("Two left from this morning."), "one less")
        press("Later: Call the bank about the card")
        appears(button("In an hour: Call the bank about the card"), "Later's moments")
        keep("several 2 one done, one asked when")
        press("Done: Call the bank about the card")
        press("Done: Pay the rent")
        appears(text("All done."), "all done")
        keep("several 3 all done")
        XCTAssertEqual(taps().map { $0["answer"] as? String }, ["done", "done", "done"])
    }

    private func isSet(in appearance: XCUIDevice.Appearance) {
        open(2, in: appearance)
        appears(text("Weekdays at 10:00"), "its row")
        keep("set 1 its row")
        text("Weekdays at 10:00").tap()
        appears(button("Stop: Post the stand-up notes"), "Stop")
        keep("set 2 opened")
        press("Change: Post the stand-up notes")
        appears(app.buttons["At 09:00"], "a quick change")
        appears(text("What should change in “Post the stand-up notes”?"), "the field names it")
        keep("set 3 changing it")
        text("Weekdays at 10:00").tap()
        vanishes(app.buttons["At 09:00"], "the change, left from its row")
        appears(field, "the field at rest")
    }

    private func isChanged(in appearance: XCUIDevice.Appearance) {
        open(4, in: appearance)
        appears(text("Weekdays at 09:00"), "its new time")
        appears(button("Undo: Post the stand-up notes"), "Undo")
        keep("changed 1 with Undo")
        press("Undo: Post the stand-up notes")
        poll("his Undo sent") { self.taps().map { $0["answer"] as? String } == ["undo"] }
    }

    private func areListed(in appearance: XCUIDevice.Appearance) {
        open(3, in: appearance)
        appears(text("Every month on the 5th"), "the last row")
        keep("list 1 all")
        text("Weekdays at 10:00").tap()
        appears(button("Stop: Post the stand-up notes"), "Stop")
        keep("list 2 one opened")
        press("Stop: Post the stand-up notes")
        appears(button("Undo: Post the stand-up notes"), "Undo")
        keep("list 3 stopped")
        XCTAssertEqual(taps().map { $0["answer"] as? String }, ["stop"])
    }

    private func button(_ label: String) -> XCUIElement { app.buttons[label].firstMatch }
    private func press(_ label: String) {
        appears(button(label), label)
        button(label).tap()
    }
    private func taps() -> [[String: Any]] { calls().compactMap { $0["reminder"] as? [String: Any] } }

    private func keep(_ name: String) {
        Thread.sleep(forTimeInterval: 0.6)
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    deinit { _ = () }
}
