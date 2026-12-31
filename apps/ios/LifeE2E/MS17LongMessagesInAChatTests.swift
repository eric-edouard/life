import XCTest

/// MS17: long messages reach a chat, and it stands at its newest one, never on an empty screen (the thread's own fault:
/// `long-entry-after-a-cold-start`, `C24LongAnswerAfterRelaunchTests`). Made-up people only. Each read of the chat takes
/// three seconds, so what is held is drawn before what is new lands in it.
@MainActor internal final class MS17LongMessagesInAChatTests: FlowTest {
    /// The words of its field (its identifier is on each part of it).
    private var composer: XCUIElement { app.textFields.matching(identifier: AID.chatComposer).firstMatch }
    /// The newest message before the long ones, and the newest after them.
    private var kept: XCUIElement { app.staticTexts["The thermos is packed"].firstMatch }
    private var newest: XCUIElement { app.staticTexts["The keys are under the blue pot"].firstMatch }

    override internal func setUp() async throws {
        try await super.setUp()
        executionTimeAllowance = 180
    }

    internal func testLongUnreadMessagesAfterAColdStart() {
        launch("MS17")
        openTheChat()
        standsAtItsNewest(kept)
        app.terminate()
        step(1)
        launch("MS17", reset: false)
        openTheChat()
        standsAtItsNewest(newest)
    }

    internal func testLongMessagesThatCameWhileTheChatWasClosed() {
        launch("MS17")
        openTheChat()
        standsAtItsNewest(kept)
        app.buttons["Back"].firstMatch.tap()
        appears(element(AID.chatRow), "the chat list again")
        step(1)
        app.descendants(matching: .any).matching(identifier: AID.chatRow).firstMatch.tap()
        standsAtItsNewest(newest)
    }

    internal func testLongMessagesThatComeWhileHeIsAtTheNewest() {
        launch("MS17")
        openTheChat()
        standsAtItsNewest(kept)
        step(1)
        standsAtItsNewest(newest)
    }

    /// He reads further up when they come: he is not moved, and the pill takes him down to the newest.
    internal func testThePillReachesTheNewestFromFurtherUp() {
        launch("MS17")
        openTheChat()
        standsAtItsNewest(kept)
        app.swipeDown(velocity: .fast)
        poll("the newest, scrolled away") { !self.isInView(self.kept) }
        step(1)
        let pill: XCUIElement = app.buttons["4 new messages"].firstMatch
        appears(pill, "4 new", within: 40)
        XCTAssertFalse(isInView(newest), "he stays where he reads")
        pill.tap()
        standsAtItsNewest(newest)
    }

    /// A tap on who he is talking to opens their page, and the chat's own settings are its last row.
    internal func testTheHeadOpensTheirPage() {
        launch("MS17")
        openTheChat()
        standsAtItsNewest(kept)
        let head: XCUIElement = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Ben, ")).firstMatch
        appears(head, "the chat's head")
        head.tap()
        let settings: XCUIElement =
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Chat settings")).firstMatch
        appears(settings, "their page, with the chat's settings")
        // By its place: asked whether it can be tapped, a row below the screen can fail the flow.
        for _ in 0..<4 where settings.frame.maxY > app.frame.height * 0.8 { app.swipeUp() }
        // A tap on a page still gliding only stops it.
        comesToRest(settings)
        settings.tap()
        appears(text("Show hidden messages"), "the chat's info")
    }

    /// The way his chats open: the newest messages were read ahead, then the page's own read lands over them, with
    /// messages in another language among them, one his computer gave no translation for (his phone makes it, or can't).
    /// Nothing on screen may move, on any frame.
    internal func testNothingMovesWhenTheWholePageLandsOverTheReadAhead() throws {
        launch("MS17Foreign", extraArguments: ["-e2eKeepAnimations", "YES"])
        tap(AID.messagingTab)
        appears(element(AID.chatRow), "the chat list")
        poll("read ahead", within: 40) { self.pageReads == 1 }
        Thread.sleep(forTimeInterval: 5)
        // The page's own read takes 4 s more.
        let newest = "bubble: On arrive vers midi, le temps de charger la voiture et de passer prendre le pain."
        try nothingMoves(during: 11, once: newest) { tap(AID.chatRow) }
        XCTAssertGreaterThan(pageReads, 1, "the whole page was read while it was watched")
        XCTAssertTrue(isInView(newestTranslation), "over the composer, not behind it")
        appears(text("Download translation"), "no translation of this one: its words' room stays")
    }

    private var pageReads: Int { calls().count { $0["tool"] as? String == "read_messaging_chat_page" } }

    /// Animated, so a film shows how a message and a reaction land.
    internal func testAMessageAndAReactionLandUnderHisEyes() {
        launch("MS17Live", extraArguments: ["-e2eKeepAnimations", "YES"])
        openTheChat()
        standsAtItsNewest(kept)
        step(1)
        standsAtItsNewest(app.staticTexts["Just parked, the blue door"].firstMatch)
        XCTAssertFalse(app.staticTexts["New messages"].exists, "no line over a message he watched land")
        appears(app.buttons["❤️, Ben"].firstMatch, "the reaction on his message")
        app.swipeDown(velocity: .fast)
        app.swipeDown(velocity: .fast)
        appears(app.buttons["Scroll to bottom"].firstMatch, "the way down, more than a screen up")
        step(2)
        let pill: XCUIElement = app.buttons["1 new message"].firstMatch
        appears(pill, "1 new message", within: 40)
        pill.tap()
        standsAtItsNewest(app.staticTexts["Bring the big umbrella"].firstMatch)
    }

    /// The newest message's, found again at each look: older messages coming in above it change its number.
    private var newestTranslation: XCUIElement {
        let all = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "In English: "))
        return all.element(boundBy: max(0, all.count - 1))
    }

    private func openTheChat() {
        tap(AID.messagingTab)
        tap(AID.chatRow)
    }

    /// Untouched, and still so later: the thread's empty screen lasted as long as nobody scrolled.
    private func standsAtItsNewest(_ message: XCUIElement) {
        poll("the newest message above the composer", within: 40) { self.isInView(message) }
        Thread.sleep(forTimeInterval: 4)
        let shot: XCTAttachment = .init(screenshot: app.screenshot())
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertTrue(isInView(message), "still there")
        let room: CGFloat = composer.frame.minY - message.frame.maxY
        XCTAssertTrue((0..<130).contains(room), "right above the composer, not \(room) pt over it")
    }

    private func isInView(_ row: XCUIElement) -> Bool {
        // The chat's row in the list says its newest message too: only over the composer is it the chat's own.
        composer.exists && row.exists && row.frame.height > 0 && row.frame.maxY > 0
            && row.frame.minY < composer.frame.minY
    }

    deinit { _ = () }
}
