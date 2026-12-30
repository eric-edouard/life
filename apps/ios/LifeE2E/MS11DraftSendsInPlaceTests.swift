import XCTest

/// MS11, regression case `draft-send-in-place`: a three-bubble draft sent from Ben's chat page stays where it is. Life's
/// reads replay the real sequence (the server tests' `read_messaging_chat_page_draft_*`): the page's next read drops the
/// answered draft before anything landed, then each part lands naming its card as it is confirmed. Through it all the
/// draft keeps its place, each bubble going pending then sent in place and leaving as its own message lands above, and
/// no bubble's words are ever on screen twice, nor missing. Nothing moves while it lands, and the set says it went
/// once, under its last (the owner, 29 Dec 2026).
@MainActor internal final class MS11DraftSendsInPlaceTests: FlowTest {
    internal static let bubbles = ["Perfect, see you there", "I'll bring the wine", "Table is at 8"]

    /// How many times `words` show on the chat page: as his message or the open draft's words, or as a sending or sent
    /// bubble, one element whose words the test runner still lists under it.
    private func copies(of words: String) -> Int {
        let inPlace: XCUIElementQuery = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label IN %@", ["Sending: \(words)", "Sent: \(words)"]))
        let alone: NSPredicate = .init(format: "label == %@", words)
        let inBubbles: Int = inPlace.allElementsBoundByIndex.reduce(0) { $0 + $1.staticTexts.matching(alone).count }
        // A draft's bubble is a button while a tap on it edits, its words listed under it too.
        let buttons: XCUIElementQuery = app.buttons.matching(alone)
        let inButtons: Int = buttons.allElementsBoundByIndex.reduce(0) { $0 + $1.staticTexts.matching(alone).count }
        return app.staticTexts.matching(alone).count + buttons.count - inButtons + inPlace.count - inBubbles
    }

    /// Every bubble's words on screen exactly once.
    private func eachOnce(_ when: String) {
        for words in Self.bubbles {
            XCTAssertEqual(copies(of: words), 1, "\(words), \(when)")
        }
    }

    private func sent(_ words: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Sent: \(words)")).firstMatch
    }

    /// Where the message above the set and its last bubble stand. A landed bubble is not measured: its text's
    /// accessibility frame is not where it is drawn.
    private func tops() -> [CGFloat] {
        ["Dinner at 8 tonight?", Self.bubbles[2]].map { words in
            // A button while a tap edits it, "Sending: …" once it goes: the bubble either way.
            app.descendants(matching: .any).matching(NSPredicate(format: "label ENDSWITH %@", words)).firstMatch.frame
                .minY
        }
    }

    /// `captions` "Sent" on the page, and nothing moved from `before` (nil: the last landed, its "Sent" takes room under
    /// it); a picture of the step is kept.
    private func stands(_ before: [CGFloat]?, captions: Int, _ when: String) {
        for (old, new) in zip(before ?? [], tops()) { XCTAssertEqual(old, new, accuracy: 1, "moved, \(when)") }
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == %@", "Sent")).count, captions, when)
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (when, .keepAlways)
        add(shot)
    }

    internal func testADraftSendsInPlace() {
        // The day the fixtures' messages went: any other draws a date line between a message and the bubble under it.
        launch("MS11", clock: "2026-12-09T12:00:00Z")
        tap(AID.messagingTab)
        appears(element(AID.chatRow), "the chat list")
        app.descendants(matching: .any).matching(identifier: AID.chatRow).firstMatch.tap()
        appears(element(AID.chatPage), "the chat page")
        // The draft's own Send, in the row under it: the chat says who it goes to.
        let send: XCUIElement = element(AID.askAnswer("dec_000000000001", "send"))
        appears(send, "the draft's Send")
        XCTAssertEqual(send.label, "Send", "one word: the chat is right there")
        XCTAssertFalse(text("Goes to").exists, "no line about where it goes")
        eachOnce("drafted")
        let drawn = tops()
        send.tap()
        // His tap is answered; Life's next read no longer has the draft, and nothing landed yet.
        step(1)
        eachOnce("the draft gone from Life's read")
        appears(sent(Self.bubbles[0]), "its first bubble sent, in place")
        eachOnce("its first part confirmed")
        stands(drawn, captions: 0, "0 landed")
        // Its first part lands: that bubble leaves the foot for its message.
        step(2)
        poll("the first part's message stands for it") { !self.sent(Self.bubbles[0]).exists }
        eachOnce("its first part landed")
        stands(drawn, captions: 0, "1 landed")
        appears(sent(Self.bubbles[1]), "its second bubble sent, in place")
        step(3)
        poll("the second part's message stands for it") { !self.sent(Self.bubbles[1]).exists }
        eachOnce("its second part landed")
        stands(drawn, captions: 0, "2 landed")
        appears(sent(Self.bubbles[2]), "its last bubble sent")
        step(4)
        poll("the last part's message stands for it") { !self.sent(Self.bubbles[2]).exists }
        eachOnce("every part landed")
        appears(app.staticTexts["Sent"].firstMatch, "one status, under the last")
        stands(nil, captions: 1, "all landed")
        XCTAssertEqual(sends().count, 1, "one answer, sent once")
    }

    deinit { _ = () }
}
