import XCTest

@MainActor final class ComposerMotionTests: FlowTest {
    deinit { /* FlowTest tears down the app. */  }

    func testPreviewsStayPutThroughWrappingAndCorrection() {
        let short = "Please bring"
        let wrapped = "Please bring the blue notebook from the kitchen and leave it on my desk"
        let corrected = "Please bring the green notebook"
        let final = corrected + "."
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = [short, wrapped, corrected, final].joined(separator: "\n")
        launch("Steer")
        appears(field, "composer")
        tapAtRest(app.buttons["Dictate"])
        let stop = app.buttons["Stop dictating"]
        appears(stop, "stop key")
        comesToRest(stop)
        let key = stop.frame
        var first: CGRect?
        for (index, words) in [short, wrapped].enumerated() {
            step(index)
            let preview = app.staticTexts[words].firstMatch
            appears(preview, "preview: \(words)")
            let frame = preview.frame
            print("Preview \(words) \(frame) Stop \(stop.frame)")
            if let first {
                XCTAssertEqual(frame.minX, first.minX, accuracy: 1)
                XCTAssertEqual(frame.minY, first.minY, accuracy: 1)
            } else {
                first = frame
            }
            XCTAssertLessThanOrEqual(frame.maxY, key.minY)
            XCTAssertEqual(stop.frame.midY, key.midY, accuracy: 1)
        }
        // A retracting correction never jumps or shortens already-committed preview text; Stop still lands the final.
        step(2)
        Thread.sleep(forTimeInterval: 0.6)
        let kept = app.staticTexts[wrapped].firstMatch
        XCTAssertTrue(kept.exists, "committed preview stays put through correction")
        XCTAssertEqual(kept.frame.minY, first!.minY, accuracy: 1)
        stop.tap()
        step(0)
        poll("completed draft") { field.value as? String == final }
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "ask_life" })
        tapAtRest(app.buttons["Dictate"])
        appears(app.staticTexts[final + "\n" + short].firstMatch, "second run includes the existing draft")
        app.buttons["Cancel dictation"].tap()
        poll("cancel preserves the draft") { field.value as? String == final }
    }

    internal func testLongPreviewGrowsAboveTheControlsAndFollowsTheLastLine() {
        let repetitions: Int = 5
        let start: String = "We can meet on Friday"
        let tail: String = "and walk to the station before the last train leaves. Bring the two red bags."
        let extended: String = start + ", " + tail
        let long: String = Array(repeating: extended, count: repetitions).joined(separator: " ")
        // Live preview is append-only and strips tail pause punctuation; Stop still lands the exact final transcript.
        let expectedExtended: String = start + " " + String(tail.dropLast())
        let expectedLong: String =
            expectedExtended + " "
            + String(Array(repeating: extended, count: repetitions - 1).joined(separator: " ").dropLast())
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = [start, extended, long, long].joined(separator: "\n")
        launch("Steer")
        appears(field, "composer")
        tapAtRest(app.buttons["Dictate"])
        let stop: XCUIElement = app.buttons["Stop dictating"]
        appears(stop, "stop key")
        comesToRest(stop)
        let key: CGRect = stop.frame
        let first: XCUIElement = app.staticTexts[start].firstMatch
        appears(first, "first words")
        let firstFrame: CGRect = first.frame
        step(1)
        let wrapped: XCUIElement = app.staticTexts[expectedExtended].firstMatch
        appears(wrapped, "complete phrase")
        poll("room for a third line") { wrapped.frame.minY < firstFrame.minY - firstFrame.height / 2 }
        step(2)
        let full: XCUIElement = app.staticTexts.matching(NSPredicate(format: "label == %@", expectedLong)).firstMatch
        appears(full, "full transcript")
        poll("last line above controls") {
            let gap: CGFloat = key.minY - full.frame.maxY
            return gap >= 0 && gap < firstFrame.height
        }
        XCTAssertEqual(stop.frame.midY, key.midY, accuracy: 1)
        stop.tap()
        poll("complete draft") { field.value as? String == long }
    }

    internal func testNoPreviewModeFoldsToOneRowWhenEmptyAndKeepsExistingDraft() {
        let final = "Apple on-device final text."
        app.launchEnvironment["E2E_COMPOSER_MODE"] = "apple"
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = ["ignored preview", final].joined(separator: "\n")
        launch("Steer")
        appears(field, "composer")
        let dictate = app.buttons["Dictate"]
        appears(dictate, "dictate key")
        // Rest is one row; focusing expands to two rows (words above the keys).
        XCTAssertEqual(field.frame.midY, dictate.frame.midY, accuracy: 2)
        field.tap()
        poll("focused stacks to two rows") { self.field.frame.midY < dictate.frame.minY }
        // Starting dictation in Apple mode drops focus and folds back to one row (no preview, field non-interactive).
        tapAtRest(dictate)
        let stop = app.buttons["Stop dictating"]
        appears(stop, "stop key")
        comesToRest(stop)
        poll("empty no-preview dictation folds to one row") {
            !self.field.exists || abs(self.field.frame.midY - stop.frame.midY) <= 2
        }
        XCTAssertFalse(app.staticTexts["Listening…"].exists)
        XCTAssertFalse(app.staticTexts["ignored preview"].exists)
        stop.tap()
        poll("final text lands in draft") { self.field.value as? String == final }
        poll("landed draft stacks to two rows") { self.field.frame.midY < self.app.buttons["Dictate"].frame.minY }
        // With an existing draft, dictating without preview keeps the draft visible above the foot row.
        tapAtRest(app.buttons["Dictate"])
        appears(stop, "second stop key")
        XCTAssertTrue(field.exists)
        XCTAssertEqual(field.value as? String, final)
        XCTAssertLessThan(field.frame.midY, stop.frame.minY)
        XCTAssertFalse(app.staticTexts["Listening…"].exists)
        app.buttons["Cancel dictation"].tap()
        poll("cancel preserves draft") { self.field.value as? String == final }
    }

    /// Acceptance #10: when Send is hidden, Mic sits in the bottom-right slot; typing slides Send in from the right
    /// and pushes Mic left; clearing reverses it cleanly.
    func testSendSlidesInFromRightAndPushesMicLeft() {
        launch("Steer")
        appears(field, "composer")
        let dictate = app.buttons["Dictate"]
        appears(dictate, "dictate key")
        comesToRest(dictate)
        let restingMicX = dictate.frame.midX
        XCTAssertFalse(app.buttons["Send"].exists)

        field.tap()
        field.typeText("Hello")
        let send = app.buttons["Send"]
        appears(send, "send key")
        comesToRest(send)
        comesToRest(dictate)
        // Send occupies the trailing slot and pushes Mic left on the same row.
        XCTAssertGreaterThan(send.frame.minX, dictate.frame.maxX - 1)
        XCTAssertLessThan(dictate.frame.midX, restingMicX - 10)
        XCTAssertEqual(send.frame.midY, dictate.frame.midY, accuracy: 2)

        // Clearing text hides Send and slides Mic back to the trailing slot.
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5))
        poll("send disappears when cleared") { !send.exists }
        comesToRest(dictate)
        XCTAssertEqual(dictate.frame.midX, restingMicX, accuracy: 2)
    }
}
