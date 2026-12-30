import XCTest

/// MS22, regression case `draft-edit-never-sent`: a draft for Ben waits, in his chat and on its own page. The composer
/// says "Message Ben" and sends his own message: the draft fades meanwhile, its Send gone. The pencil and the sparkle turn
/// it into the draft's editor, whose words go to the draft's card alone, also when the draft is replaced under them.
/// Made-up people only.
@MainActor internal final class MS22OwnMessageWithADraftTests: FlowTest {
    private static let card = "dec_000000000001"
    private static let own = "Running ten minutes late"

    private var composer: XCUIElement { app.textFields.matching(identifier: AID.chatComposer).firstMatch }
    private var draftSend: XCUIElement { element(AID.askAnswer(Self.card, "send")) }
    private var faded: XCUIElement { element(AID.draftFaded(Self.card)) }
    /// His own messages, as Life was asked to send them.
    private var messages: Int { calls().filter { $0["tool"] as? String == "submit_request_for_owner" }.count }
    /// What the draft's card was told.
    private var draftAnswers: [[String: Any]] { answers().filter { $0["ref"] as? String == Self.card } }

    private func openTheChat() {
        launch("MS22")
        tap(AID.messagingTab)
        appears(element(AID.chatRow), "the chat list")
        app.descendants(matching: .any).matching(identifier: AID.chatRow).firstMatch.tap()
        appears(draftSend, "the draft, with its Send")
    }

    /// Straight to the draft: his chats were never opened.
    private func openTheDraftsPage() {
        launch("MS22", open: "life://open?ref=\(Self.card)")
        appears(draftSend, "the draft's page, with its Send")
    }

    private func key(_ label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@ AND NOT identifier BEGINSWITH 'ask.answer.'", label))
            .firstMatch
    }

    private func sendsHisOwn(on page: String) {
        poll("the composer says whom he writes to") { self.composer.label == "Message Ben" }
        shot("\(page), at rest")
        composer.tap()
        app.typeText(Self.own)
        appears(faded, "the draft's row says his own removes it")
        XCTAssertFalse(draftSend.exists, "one Send at a time")
        poll("the row stands clear of the composer") {
            self.faded.isHittable && self.faded.frame.maxY < self.composer.frame.minY - 12
        }
        shot("\(page), writing his own")
        key("Send").tap()
        poll("his message, asked once") { self.messages == 1 }
        XCTAssertTrue(draftAnswers.isEmpty, "never an edit, a change or a Send of the draft")
    }

    private func writesInTheDraft(on page: String) {
        composer.tap()
        app.typeText(Self.own)
        appears(faded, "the draft, aside under his own words")
        saying("Perfect, see you there").tap()
        poll("the draft's first message in the field") {
            self.composer.value as? String == "Perfect, see you there"
        }
        XCTAssertFalse(key("Send").exists, "a tick, never a Send")
        app.typeText("!")
        shot("\(page), the pencil")
        key("Done").tap()
        poll("his words, on the draft's card") {
            self.draftAnswers.contains {
                ($0["options"] as? [String])?.isEmpty == true && $0["revise"] as? String == ""
            }
        }
        poll("his own words are back") { self.composer.value as? String == Self.own }
        XCTAssertEqual(messages, 0, "nothing goes to Ben")
    }

    private func tellsLife(on page: String) {
        tap(AID.draftChange(Self.card))
        appears(text("Life changes the draft"), "the field, asking what to change")
        XCTAssertFalse(key("Send").exists, "a sparkle, never a Send")
        app.typeText("Mention Friday")
        shot("\(page), the sparkle")
        app.buttons["Ask Life"].tap()
        poll("his change, on the draft's card") {
            self.draftAnswers.contains { $0["revise"] as? String == "Mention Friday" }
        }
        XCTAssertEqual(messages, 0, "nothing goes to Ben")
    }

    internal func testHisOwnMessageFromTheChat() {
        openTheChat()
        sendsHisOwn(on: "chat")
    }

    internal func testHisOwnMessageFromTheDraftsPage() {
        openTheDraftsPage()
        sendsHisOwn(on: "draft page")
        appears(element(AID.chatPage), "the chat, where his message shows")
    }

    internal func testThePencilFromTheChat() {
        openTheChat()
        writesInTheDraft(on: "chat")
    }

    internal func testThePencilFromTheDraftsPage() {
        openTheDraftsPage()
        writesInTheDraft(on: "draft page")
    }

    internal func testTheSparkleFromTheChat() {
        openTheChat()
        tellsLife(on: "chat")
    }

    internal func testTheSparkleFromTheDraftsPage() {
        openTheDraftsPage()
        tellsLife(on: "draft page")
    }

    /// Another draft takes its place while he says what to change: his words can be copied, and are nowhere he can send.
    internal func testADraftReplacedWhileHeChangesIt() {
        openTheChat()
        tap(AID.draftChange(Self.card))
        appears(text("Life changes the draft"), "the field, asking what to change")
        app.typeText("Make it shorter")
        step(1)
        appears(text("This draft changed"), "what became of it")
        appears(app.buttons["Copy"], "his words, to copy")
        poll("nothing of it in his own message") { self.composer.label == "Message Ben" }
        XCTAssertNotEqual(composer.value as? String, "Make it shorter")
        Thread.sleep(forTimeInterval: 1.5)
        shot("chat, the draft changed")
        XCTAssertEqual(messages, 0)
        XCTAssertTrue(answers().isEmpty, "and nothing asked")
    }

    /// The screen as it is now, kept with the run.
    private func shot(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    deinit { _ = () }
}
