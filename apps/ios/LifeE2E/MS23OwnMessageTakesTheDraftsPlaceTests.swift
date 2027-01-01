import XCTest

/// MS23, regression case `own-message-over-draft`: a draft for Ben waits, Life is slow, and he sends his own message.
/// The draft used to stand under his message until Life had answered, whole again for a moment, and its card kept the old
/// words. Now it leaves at his tap; his message stands where it was on its card, and Life's thread says he answered.
/// When his message does not go, the draft is back with its Send. Made-up people only.
@MainActor internal final class MS23OwnMessageTakesTheDraftsPlaceTests: FlowTest {
    private static let card = "dec_000000000001"
    private static let draft = "Perfect, see you there"
    private static let own = "Running ten minutes late"

    private var composer: XCUIElement { app.textFields.matching(identifier: AID.chatComposer).firstMatch }
    private var draftSend: XCUIElement { element(AID.askAnswer(Self.card, "send")) }
    private var faded: XCUIElement { element(AID.draftFaded(Self.card)) }
    private var row: XCUIElement { element(AID.askRow(Self.card)) }

    private func sendsHisOwn(_ scenario: String) {
        launch(scenario)
        tap(AID.messagingTab)
        tap(AID.chatRow)
        poll("the draft, with its Send") { self.draftSend.exists && self.draftSend.isHittable }
        composer.tap()
        app.typeText(Self.own)
        appears(faded, "the draft's row says his own removes it")
        shot("1 writing his own")
        holdSlowAnswers()
        app.buttons.matching(NSPredicate(format: "label == 'Send' AND NOT identifier BEGINSWITH 'ask.answer.'"))
            .firstMatch.tap()
        isGoingWithNoDraft("2 sending")
    }

    /// Life has not answered: his message goes, and the draft is nowhere.
    private func isGoingWithNoDraft(_ name: String) {
        appears(app.staticTexts["Sending…"].firstMatch, "his message, going", within: 3)
        vanishes(saying(Self.draft), "the draft, out at his tap", within: 2)
        XCTAssertFalse(faded.exists || draftSend.exists, "nothing of the draft's row")
        let end = Date.now.addingTimeInterval(2)
        repeat {
            XCTAssertFalse(saying(Self.draft).exists, "it never comes back while his message goes")
        } while Date.now < end
        shot(name)
    }

    /// Sent: from here its card and Life's thread say so too.
    private func isSentEverywhere() {
        letSlowAnswersLand()
        appears(app.staticTexts["Sent"].firstMatch, "his message, sent")
        XCTAssertFalse(saying(Self.draft).exists)
        shot("3 sent")
        goBack("the chat")
        tap(AID.lifeTab)
        poll("Life's thread says he answered") { self.row.exists && self.row.label.contains("You answered Ben") }
        shot("4 Life's thread")
        row.tap()
        appears(text("You answered Ben · "), "the card says he answered, and when")
        appears(text(Self.own), "his message, where the draft was")
        XCTAssertFalse(saying(Self.draft).exists || draftSend.exists, "no old draft, no Send")
        XCTAssertFalse(text("Your message takes its place").exists, "settled, it is on its way no more")
        Thread.sleep(forTimeInterval: 1)
        shot("5 its card")
    }

    internal func testTheDraftLeavesAtHisTap() {
        sendsHisOwn("MS23Slow")
        isSentEverywhere()
    }

    internal func testTheDraftIsBackWhenHisMessageDidNotGo() {
        sendsHisOwn("MS23NotSent")
        letSlowAnswersLand()
        let again = app.buttons["Try again"].firstMatch
        appears(again, "his message, not sent")
        appears(saying(Self.draft), "the draft is back")
        poll("with its Send") { self.draftSend.exists && self.draftSend.isHittable }
        Thread.sleep(forTimeInterval: 1)
        shot("3 not sent")
        holdSlowAnswers()
        again.tap()
        isGoingWithNoDraft("4 trying again")
        isSentEverywhere()
    }

    /// The draft's card opened while his message goes: his takes its place there too, with no second Send.
    internal func testItsCardWhileHisMessageGoes() {
        sendsHisOwn("MS23Slow")
        goBack("the chat")
        poll("the chat's row has no draft") {
            let chat = self.element(AID.chatRow)
            return chat.exists && !chat.label.contains("Draft")
        }
        shot("3 Messaging, sending")
        tap(AID.lifeTab)
        appears(faded, "its row in the thread")
        XCTAssertEqual(faded.label, "Your message takes its place")
        shot("3 Life's thread, sending")
        row.tap()
        appears(text("Your message takes its place"), "the card's row says so")
        XCTAssertFalse(draftSend.exists || text("Draft").exists, "no Send of the draft, and it is called one no more")
        shot("4 its card, sending")
        letSlowAnswersLand()
        appears(text("You answered Ben"), "the same row says he answered")
        appears(text(Self.own), "his message, where the draft was")
        XCTAssertFalse(saying(Self.draft).exists, "the draft, gone for VoiceOver too")
        Thread.sleep(forTimeInterval: 1)
        shot("5 its card, sent")
    }

    private static let draftWords = ["bubble: Perfect", "bubble: I'll bring", "bubble: Table is at"]

    /// "No layout shifts" (the owner, 1 Jan 2027): in a chat longer than the screen, from his tap to his message sent.
    internal func testNothingMovesInALongChat() throws {
        launch("MS26", clock: "2026-12-09T12:00:00Z")
        tap(AID.messagingTab)
        tap(AID.chatRow)
        poll("the draft, with its Send") { self.draftSend.exists && self.draftSend.isHittable }
        composer.tap()
        app.typeText(Self.own)
        appears(faded, "the draft's row says his own removes it")
        Thread.sleep(forTimeInterval: 1.5)
        try nothingMoves(during: 7, mayGo: Self.draftWords + ["answer: "]) {
            app.buttons.matching(NSPredicate(format: "label == 'Send' AND NOT identifier BEGINSWITH 'ask.answer.'"))
                .firstMatch.tap()
        }
        XCTAssertTrue(app.staticTexts["Sent"].firstMatch.exists, "his message, sent")
        shot("sent")
    }

    /// The same while he looks at Life's thread, then at the card, as his message goes and the card settles.
    internal func testNothingMovesInLifesThread() throws {
        sendsHisOwn("MS23Slow")
        goBack("the chat")
        tap(AID.lifeTab)
        appears(faded, "its row in the thread")
        Thread.sleep(forTimeInterval: 1.5)
        shot("sending")
        try nothingMoves(during: 6) { letSlowAnswersLand() }
        appears(text("You answered Ben"), "it says he answered")
        shot("settled")
        // Out of sight it takes its settled form.
        tap(AID.messagingTab)
        Thread.sleep(forTimeInterval: 1)
        tap(AID.lifeTab)
        poll("its settled row") { self.row.exists && self.row.label.contains("You answered Ben") }
        shot("back in the thread")
    }

    internal func testNothingMovesOnItsCard() throws {
        sendsHisOwn("MS23Slow")
        goBack("the chat")
        tap(AID.lifeTab)
        appears(faded, "its row in the thread")
        row.tap()
        appears(text("Your message takes its place"), "the card's row says so")
        Thread.sleep(forTimeInterval: 1.5)
        shot("sending")
        try nothingMoves(during: 6, mayGo: Self.draftWords) { letSlowAnswersLand() }
        appears(text("You answered Ben"), "it says he answered")
        shot("settled")
    }

    /// The screen as it is now, kept with the run.
    private func shot(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    deinit { _ = () }
}
