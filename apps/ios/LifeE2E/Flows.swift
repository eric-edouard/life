import XCTest

// The P0 flows of `docs/research/2026-11-26-ios-e2e/test-map.md` that run on every push. Each asserts what the person
// sees and what Life was asked (one send per ask, one key per tap), never pixels.

/// S1: a pairing link, confirmed, signs in and opens the thread.
@MainActor final class S1PairByLinkTests: FlowTest {
    func testPairByLink() {
        launch("S1", paired: nil, open: Self.link("a", code: "ABC234"))
        appears(element(AID.pairConfirm), "the pairing turn")
        tap(AID.pairConfirm)
        tap(AID.pairDone)
        appears(field, "the thread")
        let steps = calls().compactMap { ($0["authorize"] ?? $0["token"] ?? $0["tool"]) as? String }
        // Signed in, the thread is the first read (the catalog's and integrations' follow it).
        XCTAssertEqual(Array(steps.prefix(3)), ["approved", "issued", "read_life_conversation"])
    }
}

/// RK1: opened on a computer with a recovery key, the phone keeps it and says so, with nobody asked anything.
@MainActor final class RK1RecoveryKeyKeptTests: FlowTest {
    func testKeepsTheRecoveryKeyByItself() {
        launch("S2", extraArguments: ["-e2eMacLink", "YES"])
        poll("the key said to be kept, by its id") {
            self.calls().contains {
                $0["backup"] as? String == "key_saved" && $0["keyId"] as? String == "fbec8cba55c17f87"
            }
        }
        appears(field, "the thread")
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

/// MS1: the tabs (spec §10.1, risk R5): no tab bar in onboarding; once paired, Life's thread first, Messaging a tap away.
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

/// SL1: what is broken is one line at the top of the chat, also when it was known before the line was on screen (#4994).
@MainActor final class SL1BrokenSetupLineTests: FlowTest {
    func testTheLineShowsAndIsThereAtTheNextLaunch() {
        launch("OP1Broken")
        let pill = app.buttons["2 things need you"]
        appears(pill, "the line")
        XCTAssertEqual(pill.frame.midX, app.frame.midX, accuracy: 1, "Setup shares the centered toast stack")
        launch("OP1Broken", reset: false)
        appears(app.buttons["2 things need you"], "the line, from the kept read")
        tap(AID.setupLine)
        vanishes(field, "the thread, under Settings")
    }
}

/// MS2: a `msg:` link in an answer opens its chat page on the message, in Messaging (once its list is read, which names
/// the sources with chat pages); a mail's is still evidence (one `fetch`), on Life, with no chat read.
@MainActor final class MS2MessageLinkOpensItsChatTests: FlowTest {
    func testAMessageLinkOpensItsChat() {
        launch("MS2")
        poll("the list read") { self.calls().contains { $0["tool"] as? String == "read_chat_list" } }
        askLife()
        let link = app.links["in her message"]
        appears(link, "the message's link")
        link.tap()
        appears(element(AID.chatPage), "the chat page")
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "fetch" }, "never read as evidence")
    }

    func testAMailLinkOpensEvidence() {
        launch("MS2")
        poll("the list read") { self.calls().contains { $0["tool"] as? String == "read_chat_list" } }
        askLife()
        let link = app.links["by mail"]
        appears(link, "the mail's link")
        link.tap()
        poll("the message read") { self.calls().contains { $0["tool"] as? String == "fetch" } }
        XCTAssertFalse(element(AID.chatPage).exists, "no chat page")
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "read_messaging_chat_page" }, "no chat read")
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
        appears(element(AID.messagingTab), "the tabs remain available in the conversation")
        back.tap()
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
        appears(field, "the thread")
        openCard("dec_000000000019")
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

    /// Regression case `swipe-to-reply-never-taps`: a right-to-left swipe on a photo replies to it and never also opens
    /// the photo (the tap under the swipe is cancelled once the swipe starts); my own bubble replies on right-to-left
    /// too, and a quote's jump is guarded the same way.
    func testASwipeOnAPhotoRepliesAndNeverOpensIt() {
        let ref = Self.ben.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        launch("MS3Reply", open: "life://open?ref=\(ref)")
        appears(element(AID.chatPage), "the chat page")
        let photo = app.buttons["Photo"].firstMatch
        appears(photo, "Ben's photo")
        photo.swipeLeft()
        appears(app.staticTexts["Replying to Ben"], "the field replying to the photo")
        XCTAssertTrue(element(AID.chatComposer).exists, "still on the chat page: the photo did not open")
        let mine: XCUIElement = app.staticTexts["Dinner on friday?"].firstMatch
        appears(mine, "my own bubble")
        app.buttons["Cancel reply"].firstMatch.tap()
        vanishes(app.staticTexts["Replying to Ben"], "cleared first reply")
        let dragStartX: CGFloat = 0.8
        let dragEndX: CGFloat = -0.5
        let dragMidY: CGFloat = 0.5
        let dragHold: TimeInterval = 0.05
        mine.coordinate(withNormalizedOffset: CGVector(dx: dragStartX, dy: dragMidY))
            .press(
                forDuration: dragHold,
                thenDragTo: mine.coordinate(withNormalizedOffset: CGVector(dx: dragEndX, dy: dragMidY)))
        appears(app.staticTexts["Replying to You"], "the field replying to my own bubble")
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

/// SE1: Settings opens a section from Life's read, and a switch's flip is one `change_setting`.
@MainActor final class SE1SettingsChangeOneSettingTests: FlowTest {
    func testSettingsChangeOneSetting() {
        launch("SE1", open: "life://open?screen=settings")
        tap(AID.settingsArea("automation"))
        tap(AID.settingsMore("automation"))
        let autoAdd = element(AID.settingsRow("autoAdd"))
        appears(autoAdd, "Auto-add's switch")
        autoAdd.tap()
        poll("one change_setting") { self.calls().filter { $0["tool"] as? String == "change_setting" }.count == 1 }
    }
}

@MainActor final class SE3EditPreferencesTests: FlowTest {
    func testAmendParagraph() {
        launch("SE3", open: "life://open?screen=settings")
        tap(AID.settingsArea("automation"))
        tap(AID.settingsWords("ins_000000000022"))
        appears(text("You said “Only a few words”"), "the words that gave it, under it")
        let field = app.descendants(matching: .any).matching(
            NSPredicate(format: "label == %@ AND value CONTAINS %@", "Life follows this", "Keep answers brief")
        ).firstMatch
        appears(field, "the instruction as it stands, to change, never the words he said")
        field.tap()
        field.typeText(" Except for strategy.")
        tap(AID.wordsSave)
        poll("one amendment to the opened preference") {
            let writes = self.calls().filter { $0["tool"] as? String == "apply_owner_instruction" }
            return writes.count == 1 && writes[0]["replaces"] as? String == "ins_000000000022"
                && (writes[0]["text"] as? String)?.contains("strategy") == true
                && (writes[0]["text"] as? String)?.contains("Keep answers") == true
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
        tap(AID.settingsSection("privacy.connectedApps"))
        tap(AID.connectedApp("Claude Code"))
        tap(AID.pairedAppRevoke("client-agent-service"))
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

/// C1b: a draft's answers stand in one row: the trash, the pencil, the sparkle, then Send.
@MainActor final class C1DraftRhythmTests: FlowTest {
    func testTheDraftCardsRhythm() {
        launch("C1")
        appears(field, "the thread")
        step(1)
        openCard()
        let send = element(AID.askAnswer(Self.ask, "send"))
        appears(send, "Send")
        let row = [element(AID.draftEdit(Self.ask)), element(AID.draftChange(Self.ask)), send]
        XCTAssertEqual(row.map(\.frame.minX), row.map(\.frame.minX).sorted())
        for key in row { XCTAssertEqual(key.frame.midY, send.frame.midY, accuracy: 1) }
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
        // Read fresh, it is still the card he was asked: its draft, sent, nothing left to tap.
        appears(app.staticTexts["Yes, back by 7:30."], "the draft he sent")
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
        appears(field, "the thread")
        openCard("dec_000000000019")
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
        appears(field, "the thread")
        openCard()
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
        queueTheAskSend()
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
        queueTheAskSend()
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
        queueTheAskSend()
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
        queueTheAskSend()
        app.terminate()
        step(2)
        launch("O7", paired: nil, reset: false, open: Self.link("b", code: "XYZ789"))
        tap(AID.pairConfirm)
        appears(field, "the thread")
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
