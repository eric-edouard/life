import XCTest

/// A2: a one-fact answer opens with its fact as a headline; its web source opens in the browser.
@MainActor final class A2AnswerHeadlineTests: FlowTest {
    func testTheFactLeadsAndItsWebSourceOpens() {
        launch("A2")
        askLife("What time is checkout?")
        appears(text("12:00"), "the fact, first")
        let link = app.links["Hotel policy"]
        appears(link, "the web source")
        link.tap()
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        XCTAssertTrue(safari.wait(for: .runningForeground, timeout: 15), "the web source opens in the browser")
    }
}

/// PL1: a place offers each maps app the phone has (the simulator: Apple Maps alone), and opens in it.
@MainActor final class PL1PlaceOpensInMapsTests: FlowTest {
    func testAPlaceOpensInTheMapsAppThePhoneHas() {
        launch("PL1")
        askLife("Where is the café?")
        let apple = app.buttons["Apple Maps"]
        appears(apple, "the place's Apple Maps chip")
        XCTAssertFalse(app.buttons["Google Maps"].exists, "no Google Maps on this phone")
        apple.tap()
        let maps = XCUIApplication(bundleIdentifier: "com.apple.Maps")
        XCTAssertTrue(maps.wait(for: .runningForeground, timeout: 15), "the place opens in Apple Maps")
    }
}

/// P1: a person's link opens their page, the ask about them live above Life's reading of them; a matter's link opens its
/// page, its ask's draft above Life's reading of it. One read each, no model.
@MainActor final class P1PersonAndMatterPagesTests: FlowTest {
    func testPersonAndMatterPages() {
        launch("P1")
        askLife()
        let ana = app.links["Test Ana"]
        appears(ana, "the link to her")
        ana.tap()
        appears(text("you have known her since 2019"), "Life's reading of her")
        appears(element(AID.askRow("at:person:test-bakery~person:test-ana~babe3050")), "the ask about her")
        goBack("her page")
        // The answer naming the matter is the turn before: pulled down into view.
        app.swipeDown()
        let watch = app.links["the watch"]
        appears(watch, "the link to the matter")
        watch.tap()
        appears(text("Mend Gran's watch"), "the matter's page")
        appears(text("Life’s draft · not sent"), "its ask's draft")
        let tools = calls().compactMap { $0["tool"] as? String }
        XCTAssertEqual(tools.filter { $0 == "read_matter" }.count, 1)
        XCTAssertEqual(tools.filter { $0 == "ask_life" }.count, 1)
    }
}

/// U1: work handed on shows what is being done, never his words again; a row whose work is on a matter opens its page,
/// one with none stays a plain line.
@MainActor final class U1UnderWayRowOpensItsMatterTests: FlowTest {
    func testUndoStopsOnlyTheChosenWorkWithoutOpeningItsMatter() {
        launch("U1")
        let undo = app.buttons.matching(NSPredicate(format: "label == %@", "Undo"))
        appears(undo.firstMatch, "the running work has its own action")
        XCTAssertEqual(undo.count, 2)
        XCTAssertLessThan(undo.firstMatch.frame.width, app.frame.width / 3, "Undo hugs its label")
        tapAtRest(undo.element(boundBy: 0))
        appears(text("Stopped"), "the stop receipt replaces the action")
        XCTAssertEqual(undo.count, 1)
        let stops = calls().compactMap { $0["handed"] as? [String: Any] }
        XCTAssertEqual(stops.count, 1)
        XCTAssertEqual(stops.first?["entry"] as? Int, 103)
        XCTAssertEqual(stops.first?["kind"] as? String, "other")
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "read_matter" })

        tapAtRest(undo.firstMatch)
        vanishes(undo.firstMatch, "work without a matter can also be stopped")
        let last = calls().compactMap { $0["handed"] as? [String: Any] }.last
        XCTAssertEqual(last?["kind"] as? String, "lookup")
    }

    func testUnderWayRowOpensItsMatter() {
        launch("U1")
        appears(text("Looking it up"), "the plain row, titled by its kind")
        XCTAssertFalse(app.buttons["Looking it up"].exists, "a row with no matter is not a button")
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Calling the repair shop")).firstMatch
        appears(row, "the row, titled by its agent's quiet line")
        row.tap()
        appears(text("Mend Gran's watch"), "its matter's page")
        XCTAssertEqual(calls().compactMap { $0["tool"] as? String }.filter { $0 == "read_matter" }.count, 1)
    }
}

/// U2: a draft's file opens full page from its chip, read once by its card and place; Back returns to the card.
@MainActor final class U2DraftFileOpensFullPageTests: FlowTest {
    func testDraftFileOpensFullPage() {
        launch("U2")
        appears(field, "the thread")
        step(1)
        openCard()
        let chip = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "made-up-quote.pdf")).firstMatch
        appears(chip, "the draft's file")
        chip.tap()
        poll("the file, read by its card and place", within: 20) {
            self.calls().contains { $0["file"] as? String == "/files/\(Self.ask)/0" }
        }
        vanishes(element(AID.askAnswer(Self.ask, "send")), "the card, under the file's page")
        let share = app.navigationBars.buttons["Share"].firstMatch
        poll("the original file is ready to share", within: 20) {
            share.exists && share.isEnabled && share.isHittable
        }
        back.tap()
        appears(element(AID.askAnswer(Self.ask, "send")), "the card again")
    }
}

/// M2c live replacement retry over the Pendant sheet.
@MainActor final class H1PhraseFillsItsTurnTests: FlowTest {
    /// M2c live replacement retry: Replace this pendant -> confirm -> Found -> Not paired -> Try again retains the same
    /// device (without rescanning) and reaches Paired cleanly (never spinning indefinitely).
    func testReplacementRetryRetainsDeviceAndRecovers() {
        launch("H1", extraArguments: ["-fakePendant", "replacementDidNotPairThenRecovers"])
        let pendant = app.buttons["Pendant, not recording"]
        appears(pendant, "the Pendant top control")
        pendant.tap()
        appears(element("pendant.sheet"), "the Pendant sheet")
        tapPendantRow("pendant.change")
        tap("pendant.replace")
        appears(app.staticTexts["Replace"], "the Replace confirmation sheet")
        let replaceNow = app.buttons["Replace now"]
        appears(replaceNow, "Replace now confirmation button")
        replaceNow.tap()
        appears(element("pendant.pairSheet"), "the Replace pairing sheet")
        // First replacement connect stalls at iOS Bluetooth pairing -> bounded 60 s give-up shows Not paired + Try again.
        appears(app.staticTexts["Not paired"], "Not paired after replacement pairing timeout", within: 75)
        let tryAgain = app.buttons.matching(
            NSPredicate(format: "identifier == %@ AND label == %@", "pendant.pair.act", "Try again")
        ).firstMatch
        appears(tryAgain, "Try again inside PairPendantSheet", within: 5)
        tryAgain.tap()
        // Retry retains the same device (never drops back to Looking nearby on any poll tick) until Paired + Done.
        let done = element("pendant.pair.done")
        poll("Done after replacement retry recovers without rescanning", within: 15) {
            XCTAssertFalse(
                self.app.staticTexts["Looking nearby"].exists,
                "Try again must retry the same device without rescanning")
            return done.exists
        }
        done.tap()
    }
}

/// L6: Life out of reach is one toast for the whole app, outside the thread's scroll, on both tabs; back in reach it
/// says "Back online" and goes (owner, 16 Dec 2026).
@MainActor final class L6OutOfReachIsOneToastTests: FlowTest {
    func testOutOfReachIsOneToast() {
        launch("O3")
        openTheAsk()
        let send = element(AID.askAnswer(Self.ask, "send"))
        appears(send, "Send")
        let sendY = send.frame.midY
        step(1)
        // Over a pushed page too: the toast is the app's, not the thread's.
        appears(element(AID.noticeOutOfReach), "Your computer isn't answering, over the ask's page")
        XCTAssertEqual(send.frame.midY, sendY, accuracy: 1, "the toast floats without moving the page")
        tap(AID.askAnswer(Self.ask, "send"))
        goBack("the ask's page")
        appears(element(AID.noticeOutOfReach), "the toast over the thread")
        XCTAssertFalse(inThread(AID.noticeOutOfReach).exists, "never a turn in the thread")
        XCTAssertFalse(app.buttons["Life is out of reach"].exists, "no '!' in the top bar")
        // Its second line follows the tab he is on.
        let toast = element(AID.noticeOutOfReach)
        tap(AID.messagingTab)
        poll("Messaging's line") { (toast.value as? String)?.hasPrefix("Chat changes") == true }
        tap(AID.lifeTab)
        poll("the Life tab's line") { (toast.value as? String)?.hasPrefix("Chat changes") == false }
        // Opened, then back in reach: the second line goes, so the news still goes by itself.
        toast.tap()
        step(2)
        appears(element(AID.noticeBack), "Back online")
        vanishes(element(AID.noticeBack), "the toast gone once settled")
    }

    /// Put away, the outage stays quiet; being back is still said.
    func testPutAwayUntilBack() {
        launch("O3")
        step(1)
        let toast = element(AID.noticeOutOfReach)
        appears(toast, "Your computer isn't answering")
        // Pulled down it springs back; a swipe up takes it off.
        toast.swipeDown()
        XCTAssertTrue(toast.exists, "still there after a pull down")
        let grip = toast.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        grip.press(forDuration: 0.05, thenDragTo: grip.withOffset(CGVector(dx: 0, dy: -100)))
        vanishes(toast, "the toast, put away")
        tap(AID.messagingTab)
        tap(AID.lifeTab)
        XCTAssertFalse(toast.exists, "quiet while the same outage lasts")
        step(2)
        appears(element(AID.noticeBack), "Back online")
    }

    /// "Back online" takes the outage's place, waits while a finger rests on it, and goes once let go.
    func testBackWaitsWhileHeld() {
        launch("O3")
        step(1)
        appears(element(AID.noticeOutOfReach), "Your computer isn't answering")
        step(2)
        let back = element(AID.noticeBack)
        appears(back, "Back online")
        back.press(forDuration: 6)
        XCTAssertTrue(back.exists, "still there after a hold longer than its time")
        vanishes(back, "the toast, let go", within: 10)
    }

    private func inThread(_ id: String) -> XCUIElement {
        app.scrollViews.descendants(matching: .any).matching(identifier: id).firstMatch
    }
}

@MainActor final class ComponentGalleryTests: FlowTest {
    /// The gallery opens from Settings → Computer → Connection and setup → Developer, never from the thread's top bar.
    func testOpenAndCloseFromDeveloper() {
        // Developer has no link of its own: one of its settings opens it.
        launch("P1", open: "life://open?screen=settings/phone.composerScreenCapture")
        app.buttons["Component gallery"].tap()
        appears(app.navigationBars["Component gallery"], "the component gallery")
        app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", "AskList")).firstMatch.tap()
        appears(app.buttons["Next"], "a component page")
        app.buttons["Next"].tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()
        appears(app.navigationBars["Component gallery"], "back on the list")
        app.buttons["Close"].firstMatch.tap()
        appears(app.buttons["Component gallery"], "Developer again")
    }
}

/// The composer rides the software keyboard while the same scroll view keeps its reading position.
@MainActor final class KeyboardTests: FlowTest {
    func testKeyboardAndLongAnswer() {
        launch("Keyboard")
        appears(field, "the composer")
        appears(text("An answer."), "the short answer")
        field.tap()
        let keyboard = app.keyboards.firstMatch
        keyboardComesUp("the software keyboard")
        comesToRest(field)
        let oneLineHeight = field.frame.height
        // Send is there once he has words (acceptance #10); the microphone always is, on the same row.
        // In the field, his words take their own row above the keys, all above the keyboard.
        XCTAssertLessThan(field.frame.midY, dictate.frame.minY)
        XCTAssertLessThanOrEqual(dictate.frame.maxY, keyboard.frame.minY)
        field.typeText(
            "Could you plan a weekend trip with a few options for each day and some time to explore the town?")
        let send = app.buttons["Send"]
        poll("Send") { send.isHittable }
        comesToRest(field)
        XCTAssertGreaterThan(field.frame.height, oneLineHeight)
        XCTAssertLessThan(field.frame.midY, send.frame.minY)
        XCTAssertLessThanOrEqual(send.frame.maxY, keyboard.frame.minY)
        send.tap()
        vanishes(keyboard, "keyboard dismissed")
        appears(text("Weekend plans"), "the long answer")
        poll("the beginning of the long answer is visible") { text("Weekend plans").isHittable }
        // Out of the field, the words and the keys share one row again.
        let isOneRow = {
            abs(self.field.frame.height - oneLineHeight) <= 1
                && abs(self.field.frame.midY - self.dictate.frame.midY) <= 1
        }
        poll("the composer, one row again", isOneRow)
        app.scrollViews.firstMatch.swipeDown()
        field.tap()
        keyboardComesUp("keyboard while reading earlier")
        comesToRest(dictate)
        XCTAssertLessThanOrEqual(dictate.frame.maxY, keyboard.frame.minY)
        dragTheKeyboardAway()
        vanishes(keyboard, "interactive keyboard dismissal")
        poll("the composer, one row after the drag", isOneRow)
    }

    /// Regression case `compact-tabs-hide-on-focus`: the compact tabs leave as the keyboard lifts the field and come
    /// back as it lowers it; in no frame sampled across either does the field stand over them, and it only ever moves up
    /// on the way in.
    func testTheTabsNeverCoverTheField() {
        launch("Keyboard")
        appears(field, "the composer")
        let tabs = element(AID.messagingTab)
        appears(tabs, "the compact tabs")
        XCTAssertLessThanOrEqual(field.frame.maxY, tabs.frame.minY, "the field above the tabs")
        let keyboard = app.keyboards.firstMatch
        var lowest = field.frame.minY
        field.tap()
        poll("the keyboard up and the tabs gone") {
            if let shown = fieldAndTabs() {
                XCTAssertLessThanOrEqual(shown.field.minY, lowest + 1, "the field only moves up")
                lowest = min(lowest, shown.field.minY)
            }
            return keyboard.exists && !tabs.exists
        }
        keyboardComesUp("the software keyboard")
        dragTheKeyboardAway()
        poll("the keyboard down and the tabs back under the field") {
            _ = fieldAndTabs()
            return !keyboard.exists && tabs.exists
        }
    }

    /// Both frames from one look at the screen, the tabs' nil once gone: asked one by one, each is of another moment.
    private func fieldAndTabs() -> (field: CGRect, tabs: CGRect?)? {
        func find(_ node: any XCUIElementSnapshot, _ isIt: (any XCUIElementSnapshot) -> Bool) -> CGRect? {
            if isIt(node) { return node.frame }
            for child in node.children { if let found = find(child, isIt) { return found } }
            return nil
        }
        do {
            let screen = try app.snapshot()
            guard let field = find(screen, { $0.label == "Ask Life or hold to talk" }) else { return nil }
            let tabs = find(screen) { $0.identifier == AID.messagingTab }
            if let tabs { XCTAssertFalse(field.intersects(tabs), "the field over the tabs") }
            return (field, tabs)
        } catch {
            XCTFail("the screen couldn't be read: \(error)")
            return nil
        }
    }
}

/// V1: voices open straight into the deck (no list hop); an answer advances at once, one Life refused says why and
/// stays on stage, and skipping through the rest lands on "All voices named".
@MainActor final class V1NamingAVoiceTests: FlowTest {
    func testNamingAVoice() {
        launch("V1")
        appears(field, "the thread")
        openLink("life://open?screen=voices")
        // Opens straight on the first voice: transcript shows before Play and nothing auto-plays on appear.
        appears(element(AID.voicesAnswer("is-them")), "Yes")
        appears(app.staticTexts["Is this Clara Hart?"], "who Yes names")
        appears(
            app.staticTexts["I can send you the photos tonight if you want them for the letter."],
            "transcript shows before Play")
        appears(app.buttons["Play"], "Play control on the voice screen")
        XCTAssertFalse(app.buttons["Pause"].exists, "nothing auto-plays when a voice opens")
        tap(AID.voicesAnswer("media"))
        // The next voice has no guess: no Yes, Name someone is right beside likely chips, and immediate tap works.
        appears(element(AID.voicesAnswer("not-anyone-i-know")), "the next voice")
        appears(app.staticTexts["Who is this?"], "the question without a guess")
        XCTAssertFalse(element(AID.voicesAnswer("is-them")).exists, "a Yes with nobody guessed")
        XCTAssertTrue(app.buttons["Me, It’s me"].exists, "him first when nobody is guessed")
        appears(element(AID.voicesNameSomeone), "Name someone chip on unguessed voice")
        tap(AID.voicesAnswer("not-relevant"))
        appears(element(AID.askFailure("dec_000000000042")), "the reason it did not go")
        // Skip the rest: the deck ends on the settled "All voices named" screen.
        let skip = element(AID.voicesAnswer("life.skip"))
        let mira = app.staticTexts["Is this Mira Moreau?"]
        let done = app.staticTexts["All voices named"]
        poll("the voice after the refused one") {
            if element(AID.askFailure("dec_000000000042")).exists { skip.tap() }
            return !element(AID.askFailure("dec_000000000042")).exists
        }
        poll("the last voice") {
            if !mira.exists { skip.tap() }
            return mira.exists
        }
        poll("the settled empty state") {
            if !done.exists, skip.exists { skip.tap() }
            return done.exists
        }
    }
}

/// M1: a Messaging filter pill, half off the row's edge, still takes a press by its label: it is a real button, and
/// it scrolls whole into view (the gallery's sample).
@MainActor final class M1FilterPillByLabelTests: FlowTest {
    func testAFilterPillPressedByItsLabel() {
        app.launchArguments = ["-catalog", "messaging"]
        app.launch()
        let telegram = app.buttons.matching(NSPredicate(format: "label == %@", "Telegram")).firstMatch
        for _ in 0..<10 where !telegram.exists { app.swipeUp() }
        appears(telegram, "the Telegram pill")
        XCTAssertEqual(telegram.value as? String, "12 unread")
        XCTAssertFalse(telegram.isSelected)
        telegram.tap()
        poll("Telegram picked") { telegram.isSelected }
        poll("the picked pill whole on screen") { app.frame.contains(telegram.frame) }
    }
}

/// M2: a chat page's bar opens the chat in its network's own app; on a phone without it (the gallery counts every app as
/// installed, the simulator has none), a toast names the app.
@MainActor final class M2ChatPageHeadLinkTests: FlowTest {
    func testTheHeadsOpenLinkTakesATap() {
        app.launchArguments = ["-catalog", "messaging"]
        app.launch()
        let link = app.descendants(matching: .any).matching(identifier: "Open in Telegram").firstMatch
        for _ in 0..<10 where !link.exists { app.swipeUp() }
        appears(link, "the chat page bar's app button")
        link.tap()
        let missing = NSPredicate(format: "label CONTAINS %@", "Telegram isn’t on this phone")
        appears(app.descendants(matching: .any).matching(missing).firstMatch, "the toast naming the app")
    }
}
