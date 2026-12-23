import XCTest

@MainActor final class ComposerMotionTests: FlowTest {
    deinit { /* FlowTest tears down the app. */  }

    internal func testDictationKeepsOneRowWhenEmptyAndAnExistingDraft() {
        let final = "Apple on-device final text."
        launchDictating(final)
        appears(dictate, "dictate key")
        // Rest is one row. The thread stands on the composer, so its last answer tells the composer's height even
        // while the empty field is hidden.
        XCTAssertEqual(field.frame.midY, dictate.frame.midY, accuracy: 2)
        let answer = app.buttons["Copy the answer"].firstMatch
        appears(answer, "the last answer")
        comesToRest(answer)
        let oneRow = dictate.frame.midY - answer.frame.maxY
        // Dictation started outside the field stays folded: no words, only the sound meter.
        tapAtRest(dictate)
        let stop = app.buttons["Stop dictating"]
        appears(stop, "stop key")
        comesToRest(stop)
        poll("empty dictation stays on one row") {
            abs(stop.frame.midY - answer.frame.maxY - oneRow) <= 2
                && (!self.field.exists || abs(self.field.frame.midY - stop.frame.midY) <= 2)
        }
        XCTAssertFalse(app.staticTexts["Listening…"].exists)
        stop.tap()
        poll("final text lands in draft") { self.field.value as? String == final }
        poll("landed draft stacks to two rows") { self.field.frame.midY < self.dictate.frame.minY }
        // With an existing draft, dictating keeps the draft visible above the foot row.
        tapAtRest(dictate)
        appears(stop, "second stop key")
        XCTAssertTrue(field.exists)
        XCTAssertEqual(field.value as? String, final)
        XCTAssertLessThan(field.frame.midY, stop.frame.minY)
        XCTAssertFalse(app.staticTexts["Listening…"].exists)
        app.buttons["Cancel dictation"].tap()
        poll("cancel preserves draft") { self.field.value as? String == final }
    }

    /// Dictation started in the field keeps the keyboard and the words' own row.
    internal func testDictationStartedInTheFieldKeepsFocusAndTwoRows() {
        let final = "Apple on-device final text."
        launchDictating(final)
        field.tap()
        keyboardComesUp("the software keyboard")
        tapAtRest(dictate)
        let stop = app.buttons["Stop dictating"]
        appears(stop, "stop key")
        comesToRest(stop)
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        XCTAssertLessThanOrEqual(stop.frame.maxY, app.keyboards.firstMatch.frame.minY)
        XCTAssertLessThan(field.frame.midY, stop.frame.minY)
        XCTAssertFalse(app.staticTexts["Listening…"].exists)
        stop.tap()
        poll("final text lands in draft") { self.field.value as? String == final }
        XCTAssertTrue(app.keyboards.firstMatch.exists)
    }

    /// Words another language's sound-alikes may have written fill the field under a line that says so, never send
    /// themselves, and lose the line once he changes them.
    func testUnsureWordsWaitForHisLook() {
        app.launchEnvironment["E2E_COMPOSER_UNSURE"] = "1"
        launchDictating("Sound alike")
        tapAtRest(dictate)
        appears(app.buttons["Stop dictating"], "stop key")
        Thread.sleep(forTimeInterval: 0.6)  // under half a second holds no word
        app.buttons["Send"].tap()
        poll("the words land in the draft") { self.field.value as? String == "Sound alike" }
        let line = app.staticTexts["Some words may be wrong."]
        appears(line, "the unsure line")
        for appearance in [XCUIDevice.Appearance.light, .dark] {
            XCUIDevice.shared.appearance = appearance
            Thread.sleep(forTimeInterval: 1.5)  // the words' sweep, then the appearance's fade
            let shown = XCTAttachment(screenshot: app.screenshot())
            shown.lifetime = .keepAlways
            add(shown)
        }
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "ask_life" })
        tapAtRest(field)
        keyboardComesUp("the software keyboard")
        field.typeText("!")
        poll("the line goes once he changes them") { !line.exists }
    }

    private func launchDictating(_ final: String) {
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = final
        launch("Steer")
        appears(field, "composer")
    }

    /// Acceptance #10: when Send is hidden, Mic sits in the bottom-right slot; typing slides Send in from the right
    /// and pushes Mic left; clearing reverses it cleanly.
    func testSendSlidesInFromRightAndPushesMicLeft() {
        launch("Steer")
        appears(field, "composer")
        appears(dictate, "dictate key")
        comesToRest(dictate)
        let restingMicX = dictate.frame.midX
        // XCTest lists what VoiceOver skips too, so it is what a finger finds that tells.
        let send = app.buttons["Send"]
        XCTAssertFalse(send.isHittable)

        field.tap()
        field.typeText("Hello")
        poll("send key") { send.isHittable }
        comesToRest(send)
        comesToRest(dictate)
        // Send occupies the trailing slot and pushes Mic left on the same row.
        XCTAssertGreaterThan(send.frame.minX, dictate.frame.maxX - 1)
        XCTAssertLessThan(dictate.frame.midX, restingMicX - 10)
        XCTAssertEqual(send.frame.midY, dictate.frame.midY, accuracy: 2)

        // Clearing text hides Send and slides Mic back to the trailing slot.
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5))
        poll("send disappears when cleared") { !send.isHittable }
        comesToRest(dictate)
        XCTAssertEqual(dictate.frame.midX, restingMicX, accuracy: 2)
    }
}
