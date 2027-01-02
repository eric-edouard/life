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

    /// Backup's "Show backup key" row stays below the heading, above changing computer status, and still across reach
    /// drops, returns, and backup status updates (never revealing or logging any key value).
    func testSavedKeyRowStaysStillWhenReachAndStatusChange() {
        launch("RK1BackupStillness", extraArguments: ["-e2eMacLink", "YES"])
        poll("the key said to be kept, by its id") {
            self.calls().contains {
                $0["backup"] as? String == "key_saved" && $0["keyId"] as? String == "fbec8cba55c17f87"
            }
        }
        appears(field, "the thread")
        tap("thread.settings")
        tap(AID.settingsArea("computer"))
        let backupRow = element(AID.settingsRow("backup"))
        appears(backupRow, "Backup row")
        dragIntoView(backupRow)
        backupRow.tap()

        let heading = app.staticTexts["Backup"].firstMatch
        let keyRows = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Show backup key"))
        let keyRow = keyRows.firstMatch
        let fixBackup = element(AID.macStep("backup"))
        let lastKnown = text("Last known, from before the connection was lost.")

        appears(heading, "Backup heading")
        appears(keyRow, "Show backup key row")
        appears(fixBackup, "Fix backup button")
        comesToRest(keyRow)
        let initialTop = keyRow.frame.minY
        let initialHeight = keyRow.frame.height
        XCTAssertEqual(keyRows.count, 1, "one saved backup key row")
        XCTAssertGreaterThanOrEqual(keyRow.frame.minY, heading.frame.maxY - 1, "below the Backup heading")
        XCTAssertLessThanOrEqual(keyRow.frame.maxY, fixBackup.frame.minY + 1, "above changing computer status")

        step(1)
        appears(lastKnown, "Last known line after reach drops")
        comesToRest(keyRow)
        XCTAssertEqual(keyRows.count, 1, "one saved backup key row while out of reach")
        XCTAssertEqual(keyRow.frame.minY, initialTop, accuracy: 1, "saved key row did not move when reach dropped")
        XCTAssertEqual(keyRow.frame.height, initialHeight, accuracy: 1, "saved key row kept its height")
        XCTAssertLessThanOrEqual(keyRow.frame.maxY, lastKnown.frame.minY + 1, "above the out-of-reach line")

        step(2)
        vanishes(lastKnown, "Last known line gone once reach returns")
        vanishes(fixBackup, "Fix backup gone once backup status updates")
        appears(text("Life can’t tell whether copies are being made."), "updated backup status")
        comesToRest(keyRow)
        XCTAssertEqual(keyRows.count, 1, "one saved backup key row after reach returns")
        XCTAssertEqual(
            keyRow.frame.minY, initialTop, accuracy: 1,
            "saved key row did not move when reach returned and status updated")
        XCTAssertEqual(keyRow.frame.height, initialHeight, accuracy: 1, "saved key row kept its height")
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
