import XCTest

/// SD1: Settings’ Sounds page says what each notification plays, and one tap gives a person another sound.
@MainActor internal final class SD1SoundsTests: FlowTest {
    internal func testAnotherSoundForOnePerson() {
        launch("SD1", open: "life://open?screen=settings/interruptions/sounds")
        let nora = row("Nora Lindqvist")
        appears(nora, "who has their own sound")
        XCTAssertTrue(nora.label.contains("Knock"), "what Nora's messages play: \(nora.label)")
        shot("sounds-top")
        for _ in 0..<4 where !nora.isHittable { app.swipeUp() }
        shot("sounds-end")
        nora.tap()

        let marimba = row("Marimba")
        appears(marimba, "a sound to pick")
        // What Life holds once it took his pick.
        step(1)
        marimba.tap()
        poll("his pick, asked of Life") { self.kept() == ["snd_67bbed2a00490aa9"] }
        poll("the pick, ticked") { marimba.isSelected }
        shot("sound-picked")
        app.buttons["BackButton"].firstMatch.tap()
        poll("the page says it") { nora.exists && nora.label.contains("Marimba") }
    }

    private func row(_ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    }

    /// The screen in light and dark, kept with the run.
    private func shot(_ name: String) {
        for (mode, look) in [("light", XCUIDevice.Appearance.light), ("dark", .dark)] {
            XCUIDevice.shared.appearance = look
            Thread.sleep(forTimeInterval: 1)
            let shot = XCTAttachment(screenshot: app.screenshot())
            (shot.name, shot.lifetime) = ("\(name)-\(mode)", .keepAlways)
            add(shot)
        }
    }

    /// The sounds Life kept.
    private func kept() -> [String] {
        calls().filter { $0["tool"] as? String == "change_local_chat_state" && $0["outcome"] as? String == "kept" }
            .compactMap { $0["sound"] as? String }
    }

    deinit { _ = () }
}
