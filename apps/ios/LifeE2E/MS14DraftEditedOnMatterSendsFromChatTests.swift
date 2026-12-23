import XCTest

/// MS14: one draft everywhere (plan 2026-12-18-unified-draft). His hand edit of a draft on its matter page keeps the same
/// card (`kind: "edited"`, the same ref, a new `cardVersion`); its chat page then shows that card, and its Send there
/// sends it once. Edited, the matter page's draft says "Your own words" once; the chat's shows the words alone. Made-up
/// people and chats only. Step 1's chat page is the server's edited page (`read_messaging_chat_page_draft_edited.json`):
/// his words end its last bubble.
@MainActor internal final class MS14DraftEditedOnMatterSendsFromChatTests: FlowTest {
    private static let card = "dec_000000000001"

    internal func testADraftEditedOnItsMatterSendsFromItsChat() {
        launch("MS14")
        // The matter, opened from Life's answer.
        askLife("How is the quote going?")
        let opens: XCUIElement = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Quote sent")).firstMatch
        appears(opens, "the row that opens its matter")
        opens.tap()
        appears(text("Life’s draft · not sent"), "the matter's draft, its minimal header")
        // His hand edit, from the matter: the one field takes the message he taps.
        tap(AID.draftEdit(Self.card))
        let rows: XCUIElement = element(AID.askHandEdit(Self.card))
        appears(rows, "the draft's words in the field")
        app.staticTexts["Table is at 8"].firstMatch.tap()
        poll("the message he tapped, in the field") { rows.value as? String == "Table is at 8" }
        app.typeText(" Thanks!")
        let done: XCUIElement = app.buttons["Done"]
        appears(done, "the field's Done, never a Send")
        done.tap()
        poll("his edit, one answer on the same card") {
            self.answers().contains {
                $0["ref"] as? String == Self.card && ($0["options"] as? [String])?.isEmpty == true
            }
        }
        // Life's next read has the edited card; its chat page shows it, with the same Send.
        step(1)
        goBack("the matter's page")
        tap(AID.messagingTab)
        appears(element(AID.chatRow), "the chat list")
        app.descendants(matching: .any).matching(identifier: AID.chatRow).firstMatch.tap()
        appears(element(AID.chatPage), "the chat page")
        appears(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Table is at 8 Thanks!")).firstMatch,
            "his edited words, on its chat"
        )
        XCTAssertFalse(app.staticTexts["Your own words"].exists, "the bubble alone, no header over it")
        shot("chat page")
        let draftSend: XCUIElement = element(AID.askAnswer(Self.card, "send"))
        appears(draftSend, "its Send on the chat page")
        draftSend.tap()
        poll("sent once, from the chat page") {
            self.sends().filter { ($0["options"] as? [String]) == ["send"] }.count == 1
        }
        // Its matter, read again: his own words, once, and "not sent" while Life's read says it waits.
        app.buttons["BackButton"].firstMatch.tap()
        tap(AID.lifeTab)
        opens.tap()
        appears(text("Your own words · not sent"), "the matter's edited draft, its one header")
        XCTAssertFalse(text("Life’s draft").exists, "one provenance on the matter page")
        shot("matter page")
    }

    /// The screen as it is now, kept with the run.
    private func shot(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    deinit { _ = () }
}
