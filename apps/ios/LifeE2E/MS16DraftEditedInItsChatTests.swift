import XCTest

/// MS16: his own words in a three-message draft, in its chat. The pencil or a tap on a message puts that message alone in
/// the composer; the draft stays in the chat and follows his typing; Done saves it to the same card and sends nothing. The
/// sparkle then asks Life for a change, what he wrote saved first. Made-up people and chats only; every read is the
/// server's (`read_messaging_chat_page_draft_quick_edits`, `_edited`: his words end the last message).
@MainActor internal final class MS16DraftEditedInItsChatTests: FlowTest {
    private static let card = "dec_000000000001"
    /// The open edit; its words are in the chat's one field.
    private var edit: XCUIElement { element(AID.askHandEdit(Self.card)) }
    private var chatField: XCUIElement { app.textFields.matching(identifier: AID.chatComposer).firstMatch }

    private var sent: [[String: Any]] { sends().filter { ($0["options"] as? [String]) == ["send"] } }

    private func openTheChat() {
        launch("MS16")
        tap(AID.messagingTab)
        appears(element(AID.chatRow), "the chat list")
        app.descendants(matching: .any).matching(identifier: AID.chatRow).firstMatch.tap()
        appears(element(AID.draftEdit(Self.card)), "the pencil, under the draft")
    }

    /// The pencil takes the first message, a tap another; the first is as he left it.
    private func writeInTwoMessages() {
        tap(AID.draftEdit(Self.card))
        appears(text("Editing message 1 of 3"), "which message he writes in")
        poll("the first message in the field") { self.chatField.value as? String == "Perfect, see you there" }
        XCTAssertFalse(element(AID.askAnswer(Self.card, "send")).isEnabled, "the draft's Send waits for Done")
        appears(saying("Table is at 8"), "the draft's last message")
        saying("Table is at 8").tap()
        appears(text("Editing message 3 of 3"), "the message he tapped")
        app.typeText(" Thanks!")
        appears(saying("Table is at 8 Thanks!"), "the message in the chat follows his typing")
        XCTAssertTrue(saying("I'll bring the wine").exists, "the others never leave the chat")
    }

    private func savesHisWords() {
        poll("his words, one answer on the draft's card") {
            self.answers().filter { ($0["options"] as? [String])?.isEmpty == true && $0["revise"] as? String == "" }
                .count == 1
        }
        XCTAssertTrue(sent.isEmpty, "saving sends nothing")
    }

    internal func testDoneSavesAndOnlySendSends() {
        openTheChat()
        writeInTwoMessages()
        app.buttons["Done"].tap()
        savesHisWords()
        vanishes(edit, "the edit, closed")
        let send: XCUIElement = element(AID.askAnswer(Self.card, "send"))
        poll("the draft's Send, back") { send.isEnabled }
        send.tap()
        poll("sent once") { self.sent.count == 1 }
    }

    internal func testTheSparkleSavesHisWordsThenAsksLife() {
        openTheChat()
        writeInTwoMessages()
        tap(AID.draftChange(Self.card))
        let ask: XCUIElement = element(AID.askChange(Self.card))
        appears(ask, "the field, asking what Life should change")
        savesHisWords()
        XCTAssertTrue(saying("Table is at 8 Thanks!").exists, "his words stay in the draft")
        app.typeText("Mention Friday")
        app.buttons["Ask Life"].tap()
        poll("one revise, on the version his words made") {
            self.answers().contains {
                $0["revise"] as? String == "Mention Friday" && $0["cardVersion"] as? String == "396470560f13902d"
            }
        }
        XCTAssertTrue(sent.isEmpty)
    }

    deinit { _ = () }
}
