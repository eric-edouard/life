import XCTest

/// MS11, regression case `draft-send-in-place`: a three-bubble draft sent from Ben's chat page stays where it is. Life's
/// reads replay the real sequence (the server tests' `read_messaging_chat_page_draft_*`): the page's next read drops the
/// answered draft before anything landed, then each part lands naming its card as it is confirmed. Through it all the
/// draft keeps its place, each bubble going pending then sent in place and leaving as its own message lands above, and
/// no bubble's words are ever on screen twice, nor missing.
@MainActor internal final class MS11DraftSendsInPlaceTests: FlowTest {
    internal static let bubbles = ["Perfect, see you there", "I'll bring the wine", "Table is at 8"]

    /// How many times `words` show on the chat page: as his message or the open draft's words, or as a sending or sent
    /// bubble, one element whose words the test runner still lists under it.
    private func copies(of words: String) -> Int {
        let inPlace: XCUIElementQuery = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label IN %@", ["Sending: \(words)", "Sent: \(words)"]))
        let alone: NSPredicate = .init(format: "label == %@", words)
        let inBubbles: Int = inPlace.allElementsBoundByIndex.reduce(0) { $0 + $1.staticTexts.matching(alone).count }
        return app.staticTexts.matching(alone).count + inPlace.count - inBubbles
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

    internal func testADraftSendsInPlace() {
        launch("MS11")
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
        send.tap()
        // His tap is answered; Life's next read no longer has the draft, and nothing landed yet.
        step(1)
        vanishes(send, "the row under it, once it goes")
        eachOnce("the draft gone from Life's read")
        appears(sent(Self.bubbles[0]), "its first bubble sent, in place")
        eachOnce("its first part confirmed")
        // Its first part lands: that bubble leaves the foot for its message.
        step(2)
        poll("the first part's message stands for it") { !self.sent(Self.bubbles[0]).exists }
        eachOnce("its first part landed")
        appears(sent(Self.bubbles[1]), "its second bubble sent, in place")
        step(3)
        poll("the second part's message stands for it") { !self.sent(Self.bubbles[1]).exists }
        eachOnce("its second part landed")
        appears(sent(Self.bubbles[2]), "its last bubble sent")
        step(4)
        poll("the last part's message stands for it") { !self.sent(Self.bubbles[2]).exists }
        eachOnce("every part landed")
        XCTAssertEqual(sends().count, 1, "one answer, sent once")
    }

    deinit { _ = () }
}
