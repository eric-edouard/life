import XCTest

@MainActor final class ComposerMotionTests: FlowTest {
    deinit { /* FlowTest tears down the app. */  }

    private var message: XCUIElement {
        app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == %@ AND label == 'Message'", AID.chatComposer)
        ).firstMatch
    }

    private func chatKey(_ label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier == %@ AND label == %@", AID.chatComposer, label))
            .firstMatch
    }

    private func focusChat() {
        launch("MSFocus", extraArguments: ["-e2eKeepAnimations", "YES"])
        tap(AID.messagingTab)
        tap(AID.chatRow)
        tapAtRest(message)
        keyboardComesUp("the chat keyboard")
    }

    /// The field text starts on the same baseline even when the folded Duo puts tabs on a rail.
    /// Chat has an extra sparkle key, so its editable text alone can be narrower.
    func testRestingComposersLineUp() {
        launch("MSFocus")
        appears(field, "Life composer")
        comesToRest(field)
        let life = field.frame
        tap(AID.messagingTab)
        tap(AID.chatRow)
        appears(message, "chat composer")
        comesToRest(message)
        XCTAssertEqual(message.frame.minX, life.minX, accuracy: 2)
        XCTAssertEqual(message.frame.midY, life.midY, accuracy: 2)
        XCTAssertEqual(message.frame.height, life.height, accuracy: 2)
    }

    func testMessagingDictationKeepsUnseenWordsForReview() {
        let final = "Meet me there"
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = final
        focusChat()
        tapAtRest(chatKey("Dictate"))
        appears(chatKey("Stop dictating"), "stop key")
        Thread.sleep(forTimeInterval: 0.6)  // Same minimum recording as the unsure-words case.
        tapAtRest(chatKey("Send"))
        poll("the transcript stays visible for review") { self.message.value as? String == final }
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "submit_request_for_owner" })
        XCTAssertTrue(app.keyboards.firstMatch.exists)
    }

    func testMessagingKeepsKeyboardForNextMessage() {
        focusChat()
        app.typeText("First")
        tapAtRest(chatKey("Send"))
        poll("the typed message was submitted") {
            self.calls().contains { $0["tool"] as? String == "submit_request_for_owner" }
        }
        comesToRest(message)
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        app.typeText("Next")
        poll("the next message starts in an empty field") { self.message.value as? String == "Next" }
        dragTheKeyboardAway()
        vanishes(app.keyboards.firstMatch, "dismissed with words still in the field")
        comesToRest(message)
        XCTAssertEqual(message.value as? String, "Next")
        XCTAssertLessThan(message.frame.midY, chatKey("Dictate").frame.minY)
    }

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

    /// Acceptance #22: the empty waveform folds to one row over the keyboard, then words get their own row.
    internal func testDictationStartedInTheFieldKeepsFocusAndFoldsUntilWordsLand() {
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
        XCTAssertEqual(field.frame.midY, stop.frame.midY, accuracy: 2)
        XCTAssertFalse(app.staticTexts["Listening…"].exists)
        Thread.sleep(forTimeInterval: 0.6)  // Under half a second holds no word.
        stop.tap()
        poll("final text lands in draft") { self.field.value as? String == final }
        poll("the words have their own row") { self.field.frame.midY < self.dictate.frame.minY }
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

    /// Dragging up on the microphone or dragging away from Send never sends; explicit Send still sends once.
    func testDraggingMicOrSendNeverSends() {
        let final = "Dragged words"
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = final
        launch("Steer", extraArguments: ["-e2eKeepAnimations", "YES"])
        appears(dictate, "dictate key")
        comesToRest(dictate)
        let restingMicY = dictate.frame.midY

        let micStart = dictate.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let micUp = dictate.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: -2.0))
        // Hold through the mic-to-meter transition. Replacing the gesture's view
        // cancels the recording before the finger lifts.
        micStart.press(forDuration: 0.6, thenDragTo: micUp)
        poll("dragged hold lands words without sending") { self.field.value as? String == final }
        comesToRest(dictate)
        XCTAssertEqual(dictate.frame.midY, restingMicY, accuracy: 2)
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "ask_life" })

        let send = app.buttons["Send"]
        poll("send key appears for landed words") { send.isHittable }
        let sendStart = send.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let sendUp = send.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: -2.0))
        sendStart.press(forDuration: 0.2, thenDragTo: sendUp)
        XCTAssertEqual(field.value as? String, final)
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "ask_life" })

        send.tap()
        poll("explicit send tap submits once") {
            self.calls().filter { $0["tool"] as? String == "ask_life" }.count == 1
        }
    }
}
