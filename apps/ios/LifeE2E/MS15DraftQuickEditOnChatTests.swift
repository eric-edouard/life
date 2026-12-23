import XCTest

/// MS15: Life changes a draft from its chat page through the sparkle in the draft's row: the field asks what to change,
/// with Shorter and Warmer, and each answers the draft's own card with `revise`, its words and the `cardVersion` he saw
/// (`answer_request_for_owner`), never Ask Life. A change after a Send that didn't go is a new answer: the draft stands
/// under Stop while it is redone, never sending. The draft stays in view while he says what to change. Made-up people
/// and chats only; every read is the server's (`read_messaging_chat_page_draft_quick_edits`, `_revising`, `_revised`).
@MainActor internal final class MS15DraftQuickEditOnChatTests: FlowTest {
    private static let card = "dec_000000000001"
    private static let revised = "dec_000000000002"

    private func revise(of ref: String, _ words: String) -> [String: Any]? {
        answers().first { $0["ref"] as? String == ref && $0["revise"] as? String == words }
    }

    internal func testAQuickEditOnTheChatPageRevisesTheDraftsCard() {
        launch("MS15")
        tap(AID.messagingTab)
        appears(element(AID.chatRow), "the chat list")
        app.descendants(matching: .any).matching(identifier: AID.chatRow).firstMatch.tap()
        appears(element(AID.chatPage), "the chat page")
        let sparkle: XCUIElement = element(AID.draftChange(Self.card))
        appears(sparkle, "the sparkle, with a draft open")
        let pencil: XCUIElement = element(AID.draftEdit(Self.card))
        appears(pencil, "the pencil, under the draft")
        // A chat shorter than its screen: the draft and its keys stand clear of the composer, untouched.
        let composer: XCUIElement = app.textFields.matching(identifier: AID.chatComposer).firstMatch
        poll("the draft's keys, over the composer") { pencil.frame.maxY <= composer.frame.minY }
        Thread.sleep(forTimeInterval: 3)
        XCTAssertLessThanOrEqual(pencil.frame.maxY, composer.frame.minY, "still there once the page has settled")
        XCTAssertFalse(app.buttons["Shorter"].exists, "the quick edits wait behind the sparkle")
        shot("chat page with a draft")
        // His Send doesn't go: the draft stays, open, with why.
        tap(AID.askAnswer(Self.card, "send"))
        poll("his Send, answered not sent") {
            self.answers().contains { $0["ref"] as? String == Self.card && $0["outcome"] as? String == "not_sent" }
        }
        appears(app.buttons["Try again"], "Try again, in Send's place")
        sparkle.tap()
        let shorter: XCUIElement = app.buttons["Shorter"]
        appears(shorter, "the draft's quick edit, in the field")
        appears(app.buttons["Warmer"], "its other quick edit")
        shorter.tap()
        poll("one revise answer on the draft's own card, on the version he saw") {
            self.revise(of: Self.card, "Shorter").map {
                ($0["options"] as? [String])?.isEmpty == true && $0["outcome"] as? String == "answered"
                    && $0["cardVersion"] as? String == "06903de92fbba834"
            } == true
        }
        XCTAssertTrue(
            calls().allSatisfy { $0["tool"] as? String != "ask_life" }, "a quick edit on the chat page never asks Life")
        // Life's next read: the card is being redone; his earlier Send no longer says where it stands.
        let stop: XCUIElement = element(AID.askAnswer(Self.card, "stop"))
        appears(stop, "Stop, alone under the draft being redone")
        XCTAssertFalse(app.buttons["Try again"].exists, "no send of the old words meanwhile")
        XCTAssertFalse(text("Sending").exists, "a change is never shown as a send")
        // The card that revised it takes its place.
        step(2)
        appears(app.staticTexts["See you at 8!"], "the revised draft, on its chat page")
        appears(element(AID.askAnswer(Self.revised, "send")), "the revised draft's Send")
        XCTAssertFalse(stop.exists, "no longer redoing")
        shot("chat page after the revise")
        // In his own words: the composer asks what to change, and the draft stays in view meanwhile.
        tap(AID.draftChange(Self.revised))
        appears(text("Life changes the draft"), "the composer, saying what to change")
        XCTAssertTrue(app.staticTexts["See you at 8!"].exists, "the draft stays in view while he says what to change")
        // The composer's send is the one primary meanwhile: the draft's own Send is dimmed or out of view.
        let draftSend: XCUIElement = element(AID.askAnswer(Self.revised, "send"))
        XCTAssertFalse(draftSend.exists && draftSend.isEnabled, "one primary while he changes it")
        app.typeText("Mention Friday")
        let ask: XCUIElement = app.buttons["Ask Life"]
        appears(ask, "the sparkle that hands it to Life, never a Send")
        ask.tap()
        poll("his change, a revise on the revised card, on the version he saw") {
            self.revise(of: Self.revised, "Mention Friday").map {
                $0["outcome"] as? String == "answered" && $0["cardVersion"] as? String == "7c783bfa4ff43606"
            } == true
        }
        XCTAssertTrue(calls().allSatisfy { $0["tool"] as? String != "ask_life" }, "never Ask Life")
    }

    /// The screen as it is now, kept with the run.
    private func shot(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    deinit { _ = () }
}
