import XCTest

// The P0 flows of `docs/research/2026-11-26-ios-e2e/test-map.md` that run on every push. Each asserts what the person
// sees and what Life was asked (one send per ask, one key per tap), never pixels.

/// S1: a pairing link, confirmed, signs in and opens the thread.
@MainActor final class S1PairByLinkTests: FlowTest {
    func testPairByLink() {
        launch("S1", paired: nil, open: Self.link("a", code: "ABC234"))
        appears(element(AID.pairConfirm), "the pairing turn")
        tap(AID.pairConfirm)
        // Paired moves on by itself.
        appears(field, "the thread")
        let steps = calls().compactMap { ($0["authorize"] ?? $0["token"] ?? $0["tool"]) as? String }
        // Signed in, the thread is the first read (the catalog's and integrations' follow it).
        XCTAssertEqual(Array(steps.prefix(3)), ["approved", "issued", "read_life_conversation"])
    }
}

/// S2: a wrong code pairs nothing, and the Life paired before still answers.
@MainActor final class S2BadPairingKeepsTheOldTests: FlowTest {
    func testBadPairingKeepsTheOld() {
        launch("S2", open: Self.link("b", code: "WRONG1"))
        tap(AID.pairConfirm)
        appears(element(AID.pairRetry), "Not paired")
        tap(AID.pairCancel)
        // The link opened Pair inside Settings: back, then Close, to the thread.
        app.navigationBars.buttons["Settings"].tap()
        app.buttons["Close"].firstMatch.tap()
        vanishes(app.navigationBars.firstMatch, "Settings, closed")
        openTheAsk()
        XCTAssertTrue(
            calls().contains { $0["origin"] as? String == "a" && $0["tool"] as? String == "ask_life" })
        XCTAssertFalse(calls().contains { $0["origin"] as? String == "b" && $0["tool"] != nil })
    }
}

/// MS1: the two tabs (spec §10.1, risk R5): no tab bar in onboarding; once paired, Life's thread first, Messaging a tap away.
@MainActor final class MS1TabsOncePairedTests: FlowTest {
    func testNoTabBarUntilPaired() {
        launch("S1", paired: nil, open: Self.link("a", code: "ABC234"))
        appears(element(AID.pairConfirm), "the pairing turn")
        XCTAssertFalse(app.tabBars.firstMatch.exists, "no tab bar in onboarding")
        tap(AID.pairConfirm)
        tap(AID.pairDone)
        appears(field, "the thread, on Life")
        tap(AID.messagingTab)
        appears(element(AID.messagingList), "the chat list")
    }

    func testColdLaunchLandsOnLife() {
        launch("OP1")
        appears(field, "the thread, on Life")
        XCTAssertFalse(element(AID.messagingList).exists, "Messaging, not shown")
        tap(AID.messagingTab)
        appears(element(AID.messagingList), "the chat list, a tap away")
    }
}

/// MS2: a `msg:` link in an answer still opens the message as evidence (one `fetch`), on Life: never Messaging's chat page
/// (spec §9.1).
@MainActor final class MS2MessageLinkKeepsEvidenceTests: FlowTest {
    func testAMessageLinkOpensEvidence() {
        launch("MS2")
        askLife()
        let link = app.links["in her message"]
        appears(link, "the message's link")
        link.tap()
        poll("the message read") { self.calls().contains { $0["tool"] as? String == "fetch" } }
        XCTAssertFalse(element(AID.messagingList).exists, "Messaging, not shown")
        XCTAssertTrue(answers().isEmpty)
    }
}

/// MS3: Messaging over the chat wire, from the server tests' reads (`read_chat_list_merged`, `read_messaging_chat_page`): the list's
/// rows and the tab's badge; a `chat:` link in an answer, in a card's quote (its `kind` a conversation) and in a deep link
/// each land on the chat page in Messaging (spec §9.1, case `chat-ref-in-answer-opens-page`'s flows).
@MainActor final class MS3ChatWireTests: FlowTest {
    static let ben = "chat:whatsapp|33600000001@s.whatsapp.net"

    /// The chat page is up in Messaging, read once, its photo asked of `/chat-files/`; the held poll runs quiet.
    private func landsOnTheChatPage() {
        appears(element(AID.chatPage), "the chat page")
        poll("the chat read") { self.calls().contains { $0["tool"] as? String == "read_messaging_chat_page" } }
        poll("its photo asked") { self.calls().contains { $0["chatFile"] != nil } }
        poll("the held poll") { self.calls().contains { $0["poll"] != nil } }
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "fetch" }, "never read as evidence")
        // The page hides the tab bar; Back shows it was Messaging's.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        appears(element(AID.messagingList), "the chat list, under the chat page")
    }

    func testTheListShowsItsRowsAndTheBadge() {
        launch("MS3")
        appears(field, "the thread, on Life")
        poll("the badge counts the unread chat") {
            let tab = self.element(AID.messagingTab)
            return tab.exists && (tab.value as? String)?.contains("1") == true
        }
        tap(AID.messagingTab)
        appears(element(AID.messagingList), "the chat list")
        appears(app.staticTexts["Dinner club"], "the group's row")
        let rows = app.descendants(matching: .any).matching(identifier: AID.chatRow)
        XCTAssertEqual(rows.count, 2, "Ben, his chats merged, and the group")
        rows.firstMatch.tap()
        landsOnTheChatPage()
    }

    func testAChatLinkInAnAnswerOpensTheChat() {
        launch("MS3")
        askLife()
        let link = app.links["in your chat"]
        appears(link, "the chat's link")
        link.tap()
        landsOnTheChatPage()
    }

    func testAChatLinkInACardOpensTheChat() {
        launch("MS3")
        let more = app.buttons["Show 2 more"]
        appears(more, "the opening list's more")
        more.tap()
        tap(AID.askRow("dec_000000000019"))
        let source = app.buttons["Ben, WhatsApp, 9 Dec"]
        appears(source, "the quote's source, a button that opens the chat")
        source.tap()
        landsOnTheChatPage()
    }

    func testAChatDeepLinkOpensTheChat() {
        let ref = Self.ben.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        launch("MS3", open: "life://open?ref=\(ref)")
        landsOnTheChatPage()
    }

    /// Regression case `swipe-to-reply-never-taps`: a swipe right on a photo replies to it, and never also opens the
    /// photo (the tap under the swipe is cancelled once the swipe starts); a quote's jump is guarded the same way.
    func testASwipeOnAPhotoRepliesAndNeverOpensIt() {
        let ref = Self.ben.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        launch("MS3", open: "life://open?ref=\(ref)")
        appears(element(AID.chatPage), "the chat page")
        let photo = app.buttons["Photo"].firstMatch
        appears(photo, "Ben's photo")
        photo.swipeRight()
        appears(app.staticTexts["Replying to Ben"], "the field replying to the photo")
        XCTAssertTrue(element(AID.chatComposer).exists, "still on the chat page: the photo did not open")
    }
}

/// Case `composer-words-per-owner` (the app half): Life's field and a chat page's field each keep their own words across
/// a tab switch, and neither sends anything to the other's owner.
@MainActor final class ComposerWordsPerOwnerTests: FlowTest {
    func testEachFieldKeepsItsWords() {
        launch("MS3")
        appears(field, "the thread, on Life")
        field.tap()
        field.typeText("What about dinner")
        tap(AID.messagingTab)
        appears(element(AID.chatRow), "the chat list")
        app.descendants(matching: .any).matching(identifier: AID.chatRow).firstMatch.tap()
        let chatField = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "Message "))
            .firstMatch
        appears(chatField, "the chat page's field")
        chatField.tap()
        chatField.typeText("See you at 8")
        tap(AID.lifeTab)
        poll("Life's words kept") { (self.field.value as? String) == "What about dinner" }
        tap(AID.messagingTab)
        poll("the chat's words kept") { (chatField.value as? String) == "See you at 8" }
        XCTAssertFalse(
            calls().contains { call in
                ["ask_life", "save_owner_words_to_memory", "submit_request_for_owner"].contains(call["tool"] as? String)
            },
            "nothing sent")
    }
}

/// SE1: Settings opens a section from Life's read, and a switch's flip is one `change_setting`; General's defaults
/// write his instruction.
@MainActor final class SE1SettingsChangeOneSettingTests: FlowTest {
    func testSettingsChangeOneSetting() {
        launch("SE1", open: "life://open?screen=settings")
        tap(AID.settingsSection("todosAndCalendar"))
        let autoAdd = element(AID.settingsRow("autoAdd")).switches.firstMatch
        appears(autoAdd, "Auto-add's switch")
        autoAdd.tap()
        poll("one change_setting") { self.calls().filter { $0["tool"] as? String == "change_setting" }.count == 1 }
        // General leads with his defaults on Everything: a pick is one apply_owner_instruction.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        tap(AID.settingsSection("general"))
        let alerts = element(AID.settingsRow("instruction.loudness")).buttons["Interrupt me"]
        appears(alerts, "Card alerts' Interrupt me")
        alerts.tap()
        poll("one apply_owner_instruction") {
            self.calls().filter { $0["tool"] as? String == "apply_owner_instruction" }.count == 1
        }
    }
}

/// SE2: a link to a setting opens its section on a cold cache once the first read lands (#2827); its Mac step's "On
/// your Mac" is one `open_mac_setup_step`; a paired app's Revoke, after "Are you sure?", is one `revoke_paired_app`.
@MainActor final class SE2SettingsMacStepAndPairedAppTests: FlowTest {
    func testSettingsMacStepAndPairedApp() {
        launch("SE2", open: "life://open?screen=settings/connector.origin")
        tap(AID.macStep("reach"))
        poll("one open_mac_setup_step") {
            self.calls().filter { $0["tool"] as? String == "open_mac_setup_step" }.count == 1
        }
        tap(AID.pairedAppRevoke("client-desk"))
        tap("confirm.act")
        poll("one revoke_paired_app") {
            self.calls().filter { $0["tool"] as? String == "revoke_paired_app" }.count == 1
        }
    }
}

/// C1: Send on a draft: one call, one key, then the row is Settled.
@MainActor final class C1SendADraftTests: FlowTest {
    func testSendADraft() {
        launch("C1")
        sendTheBroughtDraft()
        XCTAssertEqual(answers().count, 1)
        XCTAssertFalse((answers()[0]["key"] as? String ?? "").isEmpty)
    }
}

/// C1b: a draft card keeps one rhythm: its chips in one run under the draft, the answers 24 pt under them.
@MainActor final class C1DraftRhythmTests: FlowTest {
    func testTheDraftCardsRhythm() {
        launch("C1")
        appears(field, "the thread")
        step(1)
        tap(AID.askRow(Self.ask))
        let send = element(AID.askAnswer(Self.ask, "send"))
        appears(send, "Send")
        // A chip's frame is its 44 pt tap area around its 32 pt capsule.
        let edit = app.buttons["Edit"]
        XCTAssertEqual(send.frame.minY - (edit.frame.maxY - 6), 24, accuracy: 1)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.lifetime = .keepAlways
        add(shot)
    }
}

/// C3: not sent says why and allows a retry, which is a new tap with a new key.
@MainActor final class C3NotSentTests: FlowTest {
    func testNotSent() {
        launch("C3")
        openTheAsk()
        tap(AID.askAnswer(Self.ask, "send"))
        appears(element(AID.askFailure(Self.ask)), "the reason it was not sent")
        tap(AID.askAnswer(Self.ask, "send"))
        rowSays(Self.settled)
        let keys = answers().compactMap { $0["key"] as? String }
        XCTAssertEqual(keys.count, 2)
        XCTAssertNotEqual(keys[0], keys[1])
        XCTAssertEqual(sends().count, 1)
    }
}

/// C5: the connection drops before the result: the retry repeats the same key and Life sends once.
@MainActor final class C5DroppedMidSendTests: FlowTest {
    func testDroppedMidSend() {
        launch("C5")
        openTheAsk()
        tap(AID.askAnswer(Self.ask, "send"))
        rowSays(Self.settled, within: 30)
        let keys = Set(answers().compactMap { $0["key"] as? String })
        XCTAssertEqual(answers().count, 2)
        XCTAssertEqual(keys.count, 1)
        XCTAssertEqual(sends().count, 1)
    }
}

/// C10: a settled iMessage send keeps its card's shape (its draft, Sent ticked) and has no Undo.
@MainActor final class C10NoUndoOnAnIMessageTests: FlowTest {
    func testNoUndoOnAnIMessage() {
        launch("C10")
        sendTheBroughtDraft()
        // Back on its page once settled: it says it was sent, with no Undo.
        tap(AID.askRow(Self.ask))
        appears(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Sent")).firstMatch, "Sent")
        // Read fresh, it is still the card he was asked: its draft, its picked answer ticked.
        appears(app.staticTexts["Yes, back by 7:30."], "the draft he sent")
        XCTAssertTrue(element(AID.askAnswer(Self.ask, "send")).exists)
        XCTAssertFalse(element(AID.askUndo(Self.ask)).exists)
        XCTAssertEqual(answers().count, 1)
    }
}

/// C11: Undo asks what the other side will see, then Delete asks Life once to delete it.
@MainActor final class C11UndoThenDeleteTests: FlowTest {
    func testUndoThenDelete() {
        launch("C11")
        sendTheBroughtDraft()
        // Undo is on the settled ask's page, then Unsend for everyone.
        tap(AID.askRow(Self.ask))
        tap(AID.askUndo(Self.ask))
        let confirm = app.buttons["Unsend for everyone"]
        appears(confirm, "Unsend for everyone")
        confirm.tap()
        poll("the undo reached Life") { !undos().isEmpty }
        XCTAssertEqual(undos().count, 1)
    }
}

/// C20: "How am I doing?" sits under the settled ask, on its page; his mark is one answer, and the row stays, saying
/// "Thanks".
@MainActor final class C20RateTheAnswerTests: FlowTest {
    func testRateTheAnswer() {
        launch("C20")
        askLife()
        appears(element(AID.askRow(Self.ask)), "the settled ask in the thread")
        // The thread fills the screen under the buttons: a thread squeezed to the bottom hid every earlier row.
        XCTAssertLessThan(app.scrollViews.firstMatch.frame.minY, app.frame.height / 4)
        tap(AID.askRow(Self.ask))
        tap(AID.askRate(Self.ask, "good"))
        poll("the mark reached Life") { !answers().isEmpty }
        XCTAssertEqual(answers().count, 1)
        XCTAssertEqual(answers()[0]["rate"] as? String, "good")
        appears(app.staticTexts["Thanks"], "Thanks")
    }
}

/// Regression case `steer-while-answering` (#2321): while Life still answers, the field stays open. Empty, its keys
/// are one Stop; his words turn it back to Send, which sends them at once to steer the answer under way.
@MainActor final class C21SteerWhileAnsweringTests: FlowTest {
    func testSteerWhileAnswering() {
        launch("Steer")
        appears(field, "the thread")
        field.tap()
        // Keys typed before the keyboard is up are lost.
        appears(app.keyboards.firstMatch, "the keyboard")
        field.typeText("Plan my week")
        app.buttons["Send"].tap()
        let stop = app.buttons["Stop"]
        appears(stop, "Stop, while Life answers")
        field.tap()
        if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { field.tap() }
        field.typeText("Skip Friday")
        vanishes(stop, "Stop, once he wrote")
        app.buttons["Send"].tap()
        poll("his words reached Life while it answered") { asks().count == 2 }
        XCTAssertEqual(asks(), ["Plan my week", "Skip Friday"])
        // His second words reached Life before its first answer ended (about 18 s at `pace: 1`).
        let order = calls().compactMap { call -> String? in
            call["note"] as? String == "paced answer ended" ? "ended" : call["words"] as? String
        }
        XCTAssertEqual(Array(order.prefix(2)), ["Plan my week", "Skip Friday"])
    }

    private func asks() -> [String] {
        calls().filter { $0["tool"] as? String == "ask_life" }.compactMap { $0["words"] as? String }
    }
}

/// C12: an answer that takes a person sends the person he picked.
@MainActor final class C12PersonAsTheAnswerTests: FlowTest {
    func testPersonAsTheAnswer() {
        launch("C12")
        askLife("Text Ben that I’m running late")
        tap(AID.askRow(Self.ask))
        // The two Bens are cards on the ask's page: one tap answers.
        let ben = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Ben Martin")).firstMatch
        appears(ben, "the people")
        if !ben.isHittable { app.swipeUp() }
        ben.tap()
        poll("the answer reached Life") { !answers().isEmpty }
        XCTAssertEqual(answers().count, 1)
        XCTAssertEqual(answers()[0]["person"] as? String, "person:ben-martin")
        XCTAssertEqual(answers()[0]["options"] as? [String], ["who"])
    }
}

/// C22: a multi-select card: he ticks options (the recommended one comes ticked), Done sends them all in one answer.
@MainActor final class C22SeveralPicksTests: FlowTest {
    func testSeveralPicksInOneAnswer() {
        launch("C22")
        askLife("Plan the party")
        tap(AID.askRow(Self.ask))
        let done = element(AID.askAnswer(Self.ask, "life.done-picks"))
        appears(done, "Done")
        XCTAssertTrue(element(AID.askAnswer(Self.ask, "park")).isSelected, "the recommended one, ticked")
        tap(AID.askAnswer(Self.ask, "beach"))
        XCTAssertTrue(element(AID.askAnswer(Self.ask, "beach")).isSelected)
        XCTAssertTrue(answers().isEmpty, "a tick answers nothing")
        tap(AID.askAnswer(Self.ask, "life.done-picks"))
        poll("the answer reached Life") { !answers().isEmpty }
        XCTAssertEqual(answers().count, 1)
        XCTAssertEqual(answers()[0]["options"] as? [String], ["park", "beach"])
    }
}

/// W2: a card about who someone is offers Skip, not Later; Skip leaves it open and answers nothing.
@MainActor final class W2SkipAWhoCardTests: FlowTest {
    func testSkipAWhoCard() {
        launch("W2")
        askLife("Who is this?")
        tap(AID.askRow(Self.ask))
        let skip = app.buttons["Skip"]
        appears(skip, "Skip")
        XCTAssertFalse(app.buttons["Later"].exists)
        skip.tap()
        vanishes(back, "the ask's page, left by Skip")
        XCTAssertTrue(answers().isEmpty)
    }
}

/// Q1: a quote on a card says where it came from ("Relay Co, Mail, 7 Dec") under its bar, and opens the message.
@MainActor final class Q1QuoteSourceTests: FlowTest {
    func testAQuoteSaysWhereItCameFrom() {
        launch("Q1")
        // The card is the opening list's last: past its "Show 2 more".
        let more = app.buttons["Show 2 more"]
        appears(more, "the opening list's more")
        more.tap()
        let row = element(AID.askRow("dec_000000000019"))
        appears(row, "the card in the opening list")
        row.tap()
        let source = app.buttons["Relay Co, Mail, 7 Dec"]
        appears(source, "the quote's source, a button that opens the message")
        let fetches = { self.calls().filter { $0["tool"] as? String == "fetch" }.count }
        let before = fetches()
        source.tap()
        poll("the message read") { fetches() > before }
        XCTAssertTrue(answers().isEmpty)
    }
}

/// C16: an ask that goes outdated while open loses its answers: nothing can be sent.
@MainActor final class C16OutdatedWhileOpenTests: FlowTest {
    func testOutdatedWhileOpen() {
        launch("C16")
        // The ask is a row of the opening list: he opens it there, with no question of his own in the thread.
        let row = element(AID.askRow(Self.ask))
        appears(row, "the ask in the opening list")
        row.tap()
        appears(element(AID.askAnswer(Self.ask, "send")), "Send")
        step(1)
        vanishes(element(AID.askAnswer(Self.ask, "send")), "Send gone once the ask is outdated")
        // Life's read now holds the card that replaces it (Jade's new line, a new reply).
        XCTAssertTrue(answers().isEmpty)
    }
}

/// O2: an answer with Life out of reach waits, sends nothing, and survives the app being closed.
@MainActor final class O2AnswerOfflineTests: FlowTest {
    func testAnswerOffline() {
        launch("O2")
        openTheAsk()
        appears(element(AID.askAnswer(Self.ask, "send")), "Send")
        step(1)
        appears(element(AID.noticeOutOfReach), "You're offline")
        tap(AID.askAnswer(Self.ask, "send"))
        rowSays(Self.queued)
        app.terminate()
        launch("O2", paired: nil, reset: false)
        rowSays(Self.queued)
        appears(element(AID.noticeOutOfReach), "the notice again after a relaunch with Life out of reach")
        XCTAssertTrue(answers().isEmpty)
    }
}

/// O3: back in reach, the waiting answer goes once with its own saved key.
@MainActor final class O3FlushOnceTests: FlowTest {
    func testFlushOnce() {
        launch("O3")
        openTheAsk()
        appears(element(AID.askAnswer(Self.ask, "send")), "Send")
        step(1)
        appears(element(AID.noticeOutOfReach), "Your computer isn't answering")
        tap(AID.askAnswer(Self.ask, "send"))
        rowSays(Self.queued)
        step(2)
        appears(element(AID.noticeBack), "Back")
        XCTAssertEqual(element(AID.noticeBack).label, "Back online · 1 sent")
        XCTAssertEqual(answers().count, 1)
        XCTAssertFalse((answers()[0]["key"] as? String ?? "").isEmpty)
    }
}

/// O4: a waiting answer whose ask went out of date is dropped by Life, said as "Back" with nothing sent.
@MainActor final class O4FlushAfterOutdatedTests: FlowTest {
    func testFlushAfterOutdated() {
        launch("O4")
        openTheAsk()
        appears(element(AID.askAnswer(Self.ask, "send")), "Send")
        step(1)
        appears(element(AID.noticeOutOfReach), "Your computer isn't answering")
        tap(AID.askAnswer(Self.ask, "send"))
        rowSays(Self.queued)
        step(2)
        appears(element(AID.noticeBack), "Back")
        XCTAssertEqual(element(AID.noticeBack).label, "Back · caught up")
        XCTAssertEqual(answers().count, 1)
        XCTAssertTrue(sends().isEmpty)
        poll("the dropped answer gone") { element(AID.askRow(Self.ask)).value as? String != Self.queued }
    }
}

/// O7: an answer waiting for one Life is never sent to the Life paired next.
@MainActor final class O7QueueTiedToItsLifeTests: FlowTest {
    func testQueueTiedToItsLife() {
        launch("O7")
        openTheAsk()
        appears(element(AID.askAnswer(Self.ask, "send")), "Send")
        step(1)
        appears(element(AID.noticeOutOfReach), "Your computer isn't answering")
        tap(AID.askAnswer(Self.ask, "send"))
        rowSays(Self.queued)
        app.terminate()
        step(2)
        launch("O7", paired: nil, reset: false, open: Self.link("b", code: "XYZ789"))
        tap(AID.pairConfirm)
        tap(AID.pairDone)
        poll("Life B read") {
            calls().contains { $0["origin"] as? String == "b" && $0["tool"] as? String == "read_life_conversation" }
        }
        // Life A, back at step 2, may take its own answer on the relaunch's read; Life B never gets it.
        XCTAssertFalse(answers().contains { $0["origin"] as? String == "b" })
    }
}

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
        appears(text("Getting the watch repaired"), "Life's reading of the matter")
        appears(app.staticTexts["Current draft"], "its ask's draft")
        let tools = calls().compactMap { $0["tool"] as? String }
        XCTAssertEqual(tools.filter { $0 == "read_matter" }.count, 1)
        XCTAssertEqual(tools.filter { $0 == "ask_life" }.count, 1)
    }
}

/// U1: work handed on shows what is being done, never his words again; a row whose work is on a matter opens its page,
/// one with none stays a plain line.
@MainActor final class U1UnderWayRowOpensItsMatterTests: FlowTest {
    func testUnderWayRowOpensItsMatter() {
        launch("U1")
        app.buttons["Show earlier"].tap()
        appears(text("Looking it up"), "the plain row, titled by its kind")
        XCTAssertFalse(app.buttons["Looking it up"].exists, "a row with no matter is not a button")
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Calling the repair shop")).firstMatch
        appears(row, "the row, titled by its agent's quiet line")
        row.tap()
        appears(text("Getting the watch repaired"), "its matter's page")
        XCTAssertEqual(calls().compactMap { $0["tool"] as? String }.filter { $0 == "read_matter" }.count, 1)
    }
}

/// U2: a draft's file opens full page from its chip, read once by its card and place; Back returns to the card.
@MainActor final class U2DraftFileOpensFullPageTests: FlowTest {
    func testDraftFileOpensFullPage() {
        launch("U2")
        appears(field, "the thread")
        step(1)
        tap(AID.askRow(Self.ask))
        let chip = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "made-up-quote.pdf")).firstMatch
        appears(chip, "the draft's file")
        chip.tap()
        poll("the file, read by its card and place", within: 20) {
            self.calls().contains { $0["file"] as? String == "/files/\(Self.ask)/0" }
        }
        vanishes(element(AID.askAnswer(Self.ask, "send")), "the card, under the file's page")
        back.tap()
        appears(element(AID.askAnswer(Self.ask, "send")), "the card again")
    }
}

/// H1: a phrase to show someone fills its turn when tapped, the field faded; a tap on it brings the field back.
@MainActor final class H1PhraseFillsItsTurnTests: FlowTest {
    func testPhraseFillsItsTurn() {
        launch("H1")
        askLife()
        let phrase = app.staticTexts["Um bilhete para a cidade velha, por favor."]
        appears(phrase, "the phrase")
        phrase.tap()
        let pendant = app.buttons["Pendant, not recording"]
        vanishes(pendant, "the top controls, faded")
        app.buttons["Um bilhete para a cidade velha, por favor."].tap()
        appears(pendant, "the top controls again")
        // The Pendant opens through the door, the one sheet over the thread.
        pendant.tap()
        appears(element("pendant.sheet"), "the Pendant sheet")
        // Replace opens over the Pendant: the door's next level.
        app.buttons["Replace this pendant"].tap()
        appears(app.staticTexts["Replace"], "the Replace sheet over the Pendant")
    }
}

/// L6: Life out of reach is a turn inside the thread, scrolling with it, and so is "Back online"; the top bar has no
/// mark of its own (owner, 9 Dec 2026).
@MainActor final class L6OutOfReachIsATurnTests: FlowTest {
    func testOutOfReachIsATurn() {
        launch("O3")
        openTheAsk()
        appears(element(AID.askAnswer(Self.ask, "send")), "Send")
        step(1)
        tap(AID.askAnswer(Self.ask, "send"))
        // A pushed page hides the thread under it: the notice is read once back.
        goBack("the ask's page")
        appears(inThread(AID.noticeOutOfReach), "Your computer isn't answering, in the thread")
        XCTAssertFalse(app.buttons["Life is out of reach"].exists, "no '!' in the top bar")
        step(2)
        appears(inThread(AID.noticeBack), "Back online, in the thread")
    }

    /// Inside a scroll view: it scrolls with the thread, never pinned over it.
    private func inThread(_ id: String) -> XCUIElement {
        app.scrollViews.descendants(matching: .any).matching(identifier: id).firstMatch
    }
}

@MainActor final class ComponentGalleryTests: FlowTest {
    func testOpenAndCloseFromPaintbrush() {
        launch("P1")
        app.buttons["Component gallery"].tap()
        appears(app.navigationBars["Component gallery"], "the component gallery")
        app.buttons.containing(NSPredicate(format: "label BEGINSWITH %@", "AskList")).firstMatch.tap()
        appears(app.buttons["Next"], "a component page")
        app.buttons["Next"].tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()
        appears(app.navigationBars["Component gallery"], "back on the list")
        app.buttons["Close"].firstMatch.tap()
        appears(app.buttons["Component gallery"], "the thread again")
    }
}

/// The composer rides the software keyboard while the same scroll view keeps its reading position.
@MainActor final class KeyboardTests: FlowTest {
    func testKeyboardAndLongAnswer() {
        launch("Keyboard")
        appears(field, "the composer")
        // The answer from before the app opened waits behind Show earlier.
        app.buttons["Show earlier"].tap()
        appears(text("An answer."), "the short answer")
        field.tap()
        let keyboard = app.keyboards.firstMatch
        appears(keyboard, "the software keyboard")
        let oneLineHeight = field.frame.height
        let send = app.buttons["Send"]
        // In the field, his words take their own row above the keys, all above the keyboard.
        XCTAssertLessThan(field.frame.midY, send.frame.minY)
        XCTAssertLessThanOrEqual(send.frame.maxY, keyboard.frame.minY)
        field.typeText(
            "Could you plan a weekend trip with a few options for each day and some time to explore the town?")
        XCTAssertGreaterThan(field.frame.height, oneLineHeight)
        XCTAssertLessThan(field.frame.midY, send.frame.minY)
        XCTAssertLessThanOrEqual(send.frame.maxY, keyboard.frame.minY)
        send.tap()
        vanishes(keyboard, "keyboard dismissed")
        appears(text("Weekend plans"), "the long answer")
        poll("the beginning of the long answer is visible") { text("Weekend plans").isHittable }
        // Out of the field, the words and the keys share one row again.
        let isOneRow = {
            abs(self.field.frame.height - oneLineHeight) <= 1 && abs(self.field.frame.midY - send.frame.midY) <= 1
        }
        poll("the composer, one row again", isOneRow)
        app.scrollViews.firstMatch.swipeDown()
        field.tap()
        appears(keyboard, "keyboard while reading earlier")
        XCTAssertLessThanOrEqual(send.frame.maxY, keyboard.frame.minY)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.3)).press(
            forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.97)))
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
            let top = field.frame.minY
            XCTAssertLessThanOrEqual(top, lowest + 1, "the field only moves up")
            lowest = min(lowest, top)
            if tabs.exists { XCTAssertFalse(field.frame.intersects(tabs.frame), "the field over the tabs") }
            return keyboard.exists && !tabs.exists
        }
        app.scrollViews.firstMatch.swipeDown()
        poll("the keyboard down and the tabs back under the field") {
            if tabs.exists { XCTAssertFalse(field.frame.intersects(tabs.frame), "the field over the tabs") }
            return !keyboard.exists && tabs.exists
        }
    }
}

/// V1: an answer on the voice card leaves it for the next voice at once; one Life refused says why on the card.
@MainActor final class V1NamingAVoiceTests: FlowTest {
    func testNamingAVoice() {
        launch("V1")
        tap(AID.voicesRow)
        tap(AID.voicesAnswer("media"))
        // The next voice has no guess: its first answer is "Say who it is".
        appears(element(AID.voicesAnswer("else")), "the next voice")
        tap(AID.voicesAnswer("not-relevant"))
        appears(element(AID.askFailure("dec_000000000042")), "the reason it did not go")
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

/// M2: a chat page's open link sits under the bar, where a tap reaches it; on a phone without the app (the gallery
/// counts every app as installed, the simulator has none), the tap leaves a quiet line naming the app.
@MainActor final class M2ChatPageHeadLinkTests: FlowTest {
    func testTheHeadsOpenLinkTakesATap() {
        app.launchArguments = ["-catalog", "messaging"]
        app.launch()
        let link = app.descendants(matching: .any).matching(identifier: "Open in Telegram").firstMatch
        for _ in 0..<10 where !link.exists { app.swipeUp() }
        appears(link, "the chat page head's open link")
        link.tap()
        appears(app.staticTexts["Telegram isn't on this phone"], "the quiet line naming the app")
    }
}
