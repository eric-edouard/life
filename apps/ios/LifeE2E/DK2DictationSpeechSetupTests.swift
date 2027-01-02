import XCTest

/// DK2: a dictation his computer has no speech service for leads to the real step and back to the same recording.
@MainActor final class DK2DictationSpeechSetupTests: FlowTest {
    deinit { /* FlowTest tears down the app. */  }

    private static let words = "Tell Ana the cake is ready"
    private var stop: XCUIElement { app.buttons["Stop dictating"].firstMatch }
    private var setUp: XCUIElement { app.buttons["Set up"].firstMatch }
    private var tryAgain: XCUIElement { app.buttons["Try again"].firstMatch }

    internal func testSetUpThenTheSameRecordingGoesAgain() {
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = Self.words
        app.launchEnvironment["E2E_COMPOSER_HOST_OFF"] = "2"
        launch("DK2")
        appears(field, "composer")
        tapAtRest(dictate)
        appears(stop, "stop key")
        tapAtRest(stop)
        appears(text("Speech isn’t set up"), "why no words came")

        // Cancelled: the recording waits, and nothing opens or records by itself.
        tapAtRest(setUp)
        let question = text("Turn speech into text here?")
        appears(question, "the step Settings has")
        tapAtRest(app.buttons["Not now"].firstMatch)
        vanishes(question, "the step")
        appears(setUp, "the recording still waits")
        XCTAssertFalse(stop.exists || tryAgain.exists, "nothing started by itself")

        // Set up while he was away: Try again is his, still blocked once, then the same words land.
        step(1)
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10), "in the background")
        app.activate()
        appears(tryAgain, "nothing is left to set up")
        XCTAssertFalse(stop.exists || setUp.exists, "nothing started by itself")
        tapAtRest(tryAgain)
        appears(text("Not written yet"), "still blocked")
        tapAtRest(tryAgain)
        poll("the recording's own words land") { self.field.value as? String == Self.words }
    }
}
