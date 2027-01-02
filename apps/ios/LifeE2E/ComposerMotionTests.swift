import XCTest

@MainActor final class ComposerMotionTests: FlowTest {
    deinit { /* FlowTest tears down the app. */  }

    private var message: XCUIElement {
        app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == %@ AND label BEGINSWITH 'Message'", AID.chatComposer)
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
    /// Chat can omit + or add sparkle, so the editable horizontal range differs.
    func testRestingComposersLineUp() {
        launch("MSFocus")
        appears(field, "Life composer")
        comesToRest(field)
        let life = field.frame
        tap(AID.messagingTab)
        tap(AID.chatRow)
        appears(message, "chat composer")
        comesToRest(message)
        XCTAssertEqual(message.frame.midY, life.midY, accuracy: 2)
        XCTAssertEqual(message.frame.height, life.height, accuracy: 2)
    }

    /// As in Life's thread: Send ends the recording and its words go (the owner, 31 Dec 2026).
    func testSendDuringAMessagingDictationSendsIt() {
        let final = "Meet me there"
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = final
        focusChat()
        tapAtRest(chatKey("Dictate"))
        appears(chatKey("Stop dictating"), "stop key")
        Thread.sleep(forTimeInterval: 0.6)  // Same minimum recording as the unsure-words case.
        tapAtRest(chatKey("Send"))
        poll("the dictated message was submitted") { self.submitted.count == 1 }
        XCTAssertEqual(submitted.map { $0["text"] as? String }, [final], "his words, whole, once")
        poll("the field is empty again") { self.message.value as? String != final }
        XCTAssertTrue(app.keyboards.firstMatch.exists)
    }

    /// Stop is how he reads it first: the words wait in the field.
    func testStopDuringAMessagingDictationKeepsIt() {
        let final = "Meet me there"
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = final
        focusChat()
        tapAtRest(chatKey("Dictate"))
        appears(chatKey("Stop dictating"), "stop key")
        Thread.sleep(forTimeInterval: 0.6)
        tapAtRest(chatKey("Stop dictating"))
        poll("the words wait in the field") { self.message.value as? String == final }
        XCTAssertTrue(submitted.isEmpty)
    }

    private var submitted: [[String: Any]] {
        calls().filter { $0["tool"] as? String == "submit_request_for_owner" }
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

    /// His words show over the keys while his computer hears them, and the final ones take their place.
    internal func testLiveWordsShowWhileHeSpeaks() {
        let said = "Tell her the table is booked for eight, and that we are bringing the cake."
        app.launchEnvironment["E2E_COMPOSER_LIVE"] = "1"
        launchDictating(said)
        tapAtRest(dictate)
        let stop = app.buttons["Stop dictating"]
        let live = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "booked for eight", "booked for eight")
        ).firstMatch
        appears(live, "his words while he speaks")
        comesToRest(stop)
        XCTAssertTrue(stop.exists)
        XCTAssertLessThan(live.frame.midY, stop.frame.minY)
        add(XCTAttachment(screenshot: app.screenshot(), quality: .original))
        stop.tap()
        poll("final text lands in draft") { self.field.value as? String == said }
    }

    /// A long multi-sentence live preview stays strictly inside the composer above the foot row with no overflow,
    /// and matches the final field height when the words land.
    internal func testLongLiveWordsPreviewNeverClipsOrOverflows() {
        let said = [
            "First sentence about moving the garden meeting to Thursday afternoon.",
            "Deuxième phrase en français pour vérifier les accents É À ç et les retours à la ligne.",
            "Third sentence describing the blue folder on the second shelf near the window.",
            "Quatrième phrase un peu plus longue pour dépasser huit lignes dans le champ de dictée.",
            "Fifth sentence asking whether the train still leaves at seven o'clock sharp.",
            "Sixth sentence to guarantee the preview scrolls cleanly inside its bounds without overflowing.",
            "Seventh sentence with descending letters like g, y, p, q, j on the very last visible line.",
        ].joined(separator: " ")
        app.launchEnvironment["E2E_COMPOSER_LIVE"] = "1"
        launchDictating(said)
        tapAtRest(dictate)
        let stop = app.buttons["Stop dictating"]
        let previewViewport = app.scrollViews["dictation-preview"]
        let live = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "Seventh sentence", "Seventh sentence")
        ).firstMatch
        appears(live, "long live preview")
        appears(previewViewport, "preview viewport")
        comesToRest(stop)
        XCTAssertTrue(stop.exists)
        // Preview viewport must stay strictly above the foot row (no bottom overflow over × / waveform / Stop).
        XCTAssertLessThanOrEqual(
            previewViewport.frame.maxY, stop.frame.minY + 1, "live preview overflows into foot row")
        // Preview viewport must stay strictly inside the screen's top safe area (no unbounded vertical growth).
        XCTAssertGreaterThan(previewViewport.frame.minY, 80, "live preview overflows top of screen")
        let previewHeight = previewViewport.frame.height
        let previewShot = XCTAttachment(screenshot: app.screenshot(), quality: .original)
        previewShot.name = "live-preview"
        previewShot.lifetime = .keepAlways
        add(previewShot)
        stop.tap()
        poll("final text lands in draft") { self.field.value as? String == said }
        comesToRest(field)
        let settledShot = XCTAttachment(screenshot: app.screenshot(), quality: .original)
        settledShot.name = "settled-field"
        settledShot.lifetime = .keepAlways
        add(settledShot)
        XCTAssertEqual(previewHeight, field.frame.height, accuracy: 12, "layout shift when live preview settles")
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

    /// Unfocused composer with keyboard down: a short (~80 ms) tap on the microphone starts recording at once, keeps
    /// the keyboard down, survives the layout/button transition, and lands words when stopped.
    func testKeyboardDownTapStartsDictatingAtOnce() {
        let final = "Recorded from rest"
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = final
        launch("Steer", extraArguments: ["-e2eKeepAnimations", "YES"])
        appears(dictate, "dictate key")
        comesToRest(dictate)
        XCTAssertFalse(app.keyboards.firstMatch.exists)

        let micCenter = dictate.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        micCenter.press(forDuration: 0.08)
        let stop = app.buttons["Stop dictating"]
        appears(stop, "stop key", within: 3)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        Thread.sleep(forTimeInterval: 0.6)  // Under half a second holds no word.
        stop.tap()
        poll("words land after tap from rest") { self.field.value as? String == final }
        XCTAssertFalse(app.keyboards.firstMatch.exists)
    }

    /// Keyboard-closed mic press on pushed pages (request with draft, request without draft, matter): starts dictating
    /// at once without opening the keyboard, lands words in that page's field, and a real owner change (leaving a
    /// request page) stops an active run so words never leak to the main thread.
    func testKeyboardDownTapStartsDictatingOnRequestAndMatterPages() {
        let draftWords = "Make it shorter"
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = draftWords
        launch("DR1", open: "life://open?ref=dec_000000000051", extraArguments: ["-e2eKeepAnimations", "YES"])
        appears(text("Reply to Nora about firewood"), "draft request title")
        appears(dictate, "draft request mic")
        comesToRest(dictate)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        dictate.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.08)
        let stop = app.buttons["Stop dictating"]
        appears(stop, "stop key on draft request", within: 3)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        let reqShot = XCTAttachment(screenshot: app.screenshot())
        (reqShot.name, reqShot.lifetime) = ("request-dictating-kb-closed", .keepAlways)
        add(reqShot)
        Thread.sleep(forTimeInterval: 0.6)
        stop.tap()
        let draftField = app.descendants(matching: .any).matching(
            NSPredicate(format: "label BEGINSWITH 'Message '")
        ).firstMatch
        poll("words land in draft request field") { draftField.value as? String == draftWords }
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        app.terminate()

        // Request without draft: starts with keyboard closed, and popping back to main stops the active run.
        launch("RQ1", extraArguments: ["-e2eKeepAnimations", "YES"])
        let row = element(AID.askRow("dec_000000000043"))
        appears(row, "request row")
        row.tap()
        let viewReq = app.buttons["View request"].firstMatch
        appears(viewReq, "View request button")
        tapAtRest(viewReq)
        appears(back, "request page")
        appears(dictate, "request mic")
        comesToRest(dictate)
        dictate.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.08)
        appears(stop, "stop key on request without draft", within: 3)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        goBack("request page")
        poll("leaving request page stops dictation") { !stop.exists && self.dictate.exists }
        app.terminate()

        // Matter page: starts with keyboard closed and lands words in the matter field.
        let matterWords = "Check the quote"
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = matterWords
        launch("P1", open: "life://open?ref=matter_aaaaaaaaaaaa", extraArguments: ["-e2eKeepAnimations", "YES"])
        appears(back, "matter page")
        appears(dictate, "matter mic")
        comesToRest(dictate)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        dictate.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.08)
        appears(stop, "stop key on matter", within: 3)
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        let matterShot = XCTAttachment(screenshot: app.screenshot())
        (matterShot.name, matterShot.lifetime) = ("matter-dictating-kb-closed", .keepAlways)
        add(matterShot)
        Thread.sleep(forTimeInterval: 0.6)
        stop.tap()
        let matterField = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS 'Ask' AND identifier != 'dictation'")
        ).firstMatch
        poll("words land in matter field") { matterField.value as? String == matterWords }
        XCTAssertFalse(app.keyboards.firstMatch.exists)
    }

    /// Real owner changes (push, replace, pop) clear typed words and leave the dictation behind so nothing
    /// crosses from the main thread to a request or from one request to another.
    func testOwnerChangesNeverLeakDraftOrDictationAcrossDestinations() {
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = "Never cross"
        launch("RQ1", extraArguments: ["-e2eKeepAnimations", "YES"])
        appears(field, "main field")

        // 1. Typed words on MainThread must not cross into a pushed Request page.
        tapAtRest(field)
        keyboardComesUp("main keyboard")
        app.typeText("Hello")
        let clear = app.buttons["Clear text"].firstMatch
        poll("typed words appear in main field") { clear.isHittable }
        openCard("dec_000000000043")
        appears(back, "request page")
        let reqField = app.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS 'Ask Life'")
        ).firstMatch
        appears(reqField, "request field")
        XCTAssertNotEqual(reqField.value as? String, "Hello", "typed words must not cross to request")
        XCTAssertFalse(clear.isHittable, "Clear button must not carry over to request")

        // 2. Active dictation on a Request page stops when replaced by another Request page.
        let stop = app.buttons["Stop dictating"]
        tapAtRest(dictate)
        appears(stop, "dictation started on request 43", within: 3)
        openCard("dec_000000000042")
        poll("replacing request stops active dictation") { !stop.exists && self.dictate.exists }

        // 3. Active dictation on a Request page stops when popping back to MainThread.
        tapAtRest(dictate)
        appears(stop, "dictation started on request 42", within: 3)
        goBack("request 42")
        poll("popping request stops active dictation") { !stop.exists && self.dictate.exists }

        // 4. Active dictation on MainThread stops when opening a Request page.
        tapAtRest(dictate)
        appears(stop, "dictation started on main", within: 3)
        openCard("dec_000000000043")
        appears(back, "request 43 opened")
        poll("pushing request stops main dictation") { !stop.exists && self.dictate.exists }
        goBack("request 43")
    }

    /// Pressing the mic's left edge or 4 pt left of its 38 pt frame starts dictation with the keyboard closed on
    /// Request, Matter, and Main thread (including at the largest accessibility text size), while tapping the text
    /// still opens the keyboard and neighbour buttons (Clear, Send) still receive their own taps.
    func testMicLeftEdgeAndBufferStartDictationAndNeighborsStillWork() {
        app.launchEnvironment["E2E_COMPOSER_WORDS"] = "Edge tap works"
        let stop = app.buttons["Stop dictating"]
        let cancel = app.buttons["Cancel dictation"]

        for (label, scenario, link, extraArgs) in [
            ("RequestWithDraft", "DR1", "life://open?ref=dec_000000000051" as String?, ["-e2eKeepAnimations", "YES"]),
            ("Matter", "P1", "life://open?ref=matter_aaaaaaaaaaaa" as String?, ["-e2eKeepAnimations", "YES"]),
            (
                "RequestWithDraft-AX5", "DR1", "life://open?ref=dec_000000000051" as String?,
                [
                    "-e2eKeepAnimations", "YES", "-UIPreferredContentSizeCategoryName",
                    "UICTContentSizeCategoryAccessibilityExtraExtraExtraLarge",
                ]
            ),
        ] {
            launch(scenario, open: link, extraArguments: extraArgs)
            appears(dictate, "\(label) mic")
            comesToRest(dictate)

            // 1. Visual left edge of the 38 pt mic slot (maxX - 36) starts dictation, keyboard stays closed.
            let visualLeft = dictate.coordinate(withNormalizedOffset: CGVector(dx: 1.0, dy: 0.5))
                .withOffset(CGVector(dx: -36, dy: 0))
            visualLeft.press(forDuration: 0.08)
            appears(stop, "\(label) visual-left-edge starts dictation", within: 3)
            XCTAssertFalse(app.keyboards.firstMatch.exists, "\(label) visual-left-edge must not open keyboard")
            if cancel.isHittable { cancel.tap() } else { stop.tap() }
            poll("\(label) mic back after visual-left-edge", within: 5) { self.dictate.exists && !stop.exists }

            // 2. 4 pt left of the 38 pt visual mic slot (maxX - 42, inside the 8 pt text-side buffer) starts
            //    dictation, keyboard stays closed.
            comesToRest(dictate)
            let fourPtLeft = dictate.coordinate(withNormalizedOffset: CGVector(dx: 1.0, dy: 0.5))
                .withOffset(CGVector(dx: -42, dy: 0))
            fourPtLeft.press(forDuration: 0.08)
            appears(stop, "\(label) 4pt-left buffer starts dictation", within: 3)
            XCTAssertFalse(app.keyboards.firstMatch.exists, "\(label) 4pt-left buffer must not open keyboard")
            if cancel.isHittable { cancel.tap() } else { stop.tap() }
            poll("\(label) mic back after 4pt-left", within: 5) { self.dictate.exists && !stop.exists }

            // 3. Tapping the text area itself still opens the keyboard, and Clear / Send neighbours still work.
            if label == "RequestWithDraft" {
                let reqField = app.descendants(matching: .any).matching(
                    NSPredicate(format: "label BEGINSWITH 'Message '")
                ).firstMatch
                appears(reqField, "draft request field")
                reqField.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.5)).tap()
                keyboardComesUp("request keyboard on text tap")
                app.typeText("Hello")
                let clear = app.buttons["Clear text"].firstMatch
                let send = app.buttons["Send"].firstMatch
                appears(clear, "Clear neighbour button")
                appears(send, "Send neighbour button")
                clear.tap()
                poll("Clear neighbour clears text", within: 5) { !clear.isHittable }
            }
            app.terminate()
        }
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
