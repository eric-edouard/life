import XCTest

@MainActor final class LD1LandedDictationTests: FlowTest {
    deinit { /* FlowTest tears down the app. */  }

    /// A long dictation, then another after it, on a film to look at: each ends on its last words, and the first stays put
    /// while the second comes in.
    internal func testLongDictationsEndOnTheirLastWords() {
        film((1...30).map { "Sentence \($0) goes on a little." }.joined(separator: " "), rounds: 2)
    }

    /// Short ones, one after another: the words already there stay as they are.
    internal func testShortDictationsLeaveTheWordsBeforeThem() {
        film("Tell her the table is booked for eight, and that we are bringing the cake.", rounds: 3)
    }

    private func film(_ final: String, rounds: Int) {
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = final
        launch("Steer", extraArguments: ["-e2eKeepAnimations", "YES"])
        appears(field, "composer")
        for round in 1...rounds {
            tapAtRest(dictate)
            let stop = app.buttons["Stop dictating"]
            appears(stop, "stop key")
            Thread.sleep(forTimeInterval: 0.6)
            tapAtRest(stop)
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
