import XCTest

/// MR1: what a reply saved stands above it, a row each; pressing one opens what it saved (his wish of 23 Dec 2026).
@MainActor internal final class MR1MemoryRowsTests: FlowTest {
    override internal func tearDown() async throws {
        XCUIDevice.shared.appearance = .dark
        try await super.tearDown()
    }

    internal func testEachRowOpensWhatItSavedLight() { opens(in: .light) }
    internal func testEachRowOpensWhatItSavedDark() { opens(in: .dark) }

    private func opens(in appearance: XCUIDevice.Appearance) {
        XCUIDevice.shared.appearance = appearance
        launch("MR1", extraArguments: ["-appearance", appearance == .light ? "Light" : "Dark"])
        let saved = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "I like window seats")).firstMatch
        appears(saved, "the saved words' row")
        keep("1 rows")
        saved.tap()
        Thread.sleep(forTimeInterval: 1)
        keep("2 saved words")
        app.buttons["Remove"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 1.5)
        keep("4 what goes with it")
        launch("MR1", extraArguments: ["-appearance", appearance == .light ? "Light" : "Dark"])
        let rule = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Keep quiet")).firstMatch
        appears(rule, "the instruction's row")
        rule.tap()
        appears(app.buttons["Remove"].firstMatch, "the instruction, to edit or remove")
        keep("3 instruction")
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (
            "\(name), \(XCUIDevice.shared.appearance == .light ? "light" : "dark")", .keepAlways
        )
        add(shot)
    }

    deinit { _ = () }
}
