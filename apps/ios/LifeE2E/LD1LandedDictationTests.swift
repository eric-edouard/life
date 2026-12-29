import XCTest

@MainActor final class LD1LandedDictationTests: FlowTest {
    deinit { /* FlowTest tears down the app. */  }

    /// A long dictation, then another after it, on a film to look at: each ends on its last words, and the first stays put
    /// while the second comes in.
    internal func testLongDictationsEndOnTheirLastWords() {
        let final = (1...30).map { "Sentence \($0) goes on a little." }.joined(separator: " ")
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = final
        launch("Steer", extraArguments: ["-e2eKeepAnimations", "YES"])
        appears(field, "composer")
        for round in 1...2 {
            tapAtRest(dictate)
            let stop = app.buttons["Stop dictating"]
            appears(stop, "stop key")
            Thread.sleep(forTimeInterval: 0.6)
            stop.tap()
            let whole = Array(repeating: final, count: round).joined(separator: " ")
            poll("round \(round) lands") { self.field.value as? String == whole }
            for frame in 0..<6 {
                let shot = XCTAttachment(screenshot: app.screenshot())
                (shot.name, shot.lifetime) = ("landed-\(round)-\(frame)", .keepAlways)
                add(shot)
            }
        }
    }
}
