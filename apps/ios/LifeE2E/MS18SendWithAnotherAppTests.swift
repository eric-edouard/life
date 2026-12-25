import XCTest

/// MS18: someone he talks to on two apps. Send wears the app it goes through; a long press on it opens the choice, picked
/// with a tap or by gliding to it, and never sends; the next press does, through it. Made-up people only
/// (`read_messaging_chat_page_person`).
@MainActor internal final class MS18SendWithAnotherAppTests: FlowTest {
    private func send(with app: String) -> XCUIElement {
        self.app.buttons.matching(NSPredicate(format: "value == %@", "With \(app)")).firstMatch
    }

    /// The app each message was asked through.
    private func asked() -> [String] {
        calls().filter { $0["tool"] as? String == "submit_request_for_owner" }
            .map { $0["channel"] as? String ?? "" }
    }

    internal func testALongPressOnSendPicksTheAppAndSendsNothing() {
        launch("MS18")
        tap(AID.messagingTab)
        appears(element(AID.chatRow), "the chat list")
        app.descendants(matching: .any).matching(identifier: AID.chatRow).firstMatch.tap()
        app.textFields.matching(identifier: AID.chatComposer).firstMatch.tap()
        app.typeText("See you at eight")
        appears(send(with: "Telegram"), "Send, through the app of their newest message")

        send(with: "Telegram").press(forDuration: 1)
        let whatsApp: XCUIElement = app.buttons["WhatsApp"].firstMatch
        appears(whatsApp, "the other app, in the menu")
        whatsApp.tap()
        appears(send(with: "WhatsApp"), "Send, through the app he tapped")

        // Held once more, his finger glides to the first app without leaving the glass.
        let key: XCUIElement = send(with: "WhatsApp")
        let start: XCUICoordinate = key.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.5))
        key.press(forDuration: 1)
        let telegram: XCUIElement = app.buttons["Telegram"].firstMatch
        appears(telegram, "the menu again")
        let place: CGRect = telegram.frame
        // Where the row stands on screen, not from Send: the keyboard's suggestions leave as the menu opens, and Send moves.
        let end: XCUICoordinate = app.coordinate(withNormalizedOffset: .zero)
            .withOffset(.init(dx: place.midX, dy: place.midY))
        // Beside the messages: the tap that closes the menu also reaches a link under it.
        app.coordinate(withNormalizedOffset: .init(dx: 0.96, dy: 0.2)).tap()
        vanishes(telegram, "the menu, closed")
        start.press(forDuration: 1, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.3)
        appears(send(with: "Telegram"), "Send, through the app he glided to")
        XCTAssertTrue(asked().isEmpty, "choosing sends nothing")

        // The second press sends, once, through the app he picked and not the chat's own.
        send(with: "Telegram").press(forDuration: 1)
        appears(whatsApp, "the menu once more")
        whatsApp.tap()
        appears(send(with: "WhatsApp"), "Send, through the app he picked")
        send(with: "WhatsApp").tap()
        poll("one message asked, through WhatsApp") { asked() == ["whatsapp"] }
    }
}
