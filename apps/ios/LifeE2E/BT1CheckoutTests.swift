import XCTest

/// BT1: a checkout handed over on its card fills the screen: the page stands between two bars that never move, his card
/// goes over the encrypted link or nowhere, the keyboard, the page's list, its dialog and its own window each come and go, and only his
/// "I paid" ends it. Close is no answer.
@MainActor internal final class BT1CheckoutTests: FlowTest {
    private static let ref = "dec_00000000c0ec"
    /// The bars. "I paid" fades while the site's own window is open, where it stands.
    private static let answer = "browserTurn.answer"

    private func openCheckout(in look: String = "Dark") {
        launch("BT1", extraArguments: ["-e2eFaceID", "YES", "-appearance", look])
        appears(field, "the thread")
        step(1)
        openCard(Self.ref)
        let open = element(AID.browserTurnOpen(Self.ref))
        appears(open, "Open checkout")
        XCTAssertTrue(element(AID.askAnswer(Self.ref, "paid")).exists, "his answers stay on the card")
        keep("1 the card")
        open.tap()
        poll("the page") { element(AID.browserTurnSite).label == "shop.example" }
        comesToRest(element(AID.browserTurnFillCard))
    }

    private func did() -> [String] { calls().compactMap { $0["checkout"] as? String } }

    internal func testACheckoutIsHisFromTheCardToHisAnswer() throws {
        executionTimeAllowance = 180
        openCheckout()
        keep("2 the page")
        let page = element(AID.browserTurnSurface)
        XCTAssertLessThanOrEqual(page.frame.maxY, element(AID.browserTurnFillCard).frame.minY, "never under the bar")

        // No card kept yet: he adds one right there.
        tap(AID.browserTurnFillCard)
        type("4242424242424242", into: "Card number")
        type("0829", into: "Expires MM/YY")
        tap("vault.card.save")
        vanishes(element("vault.card.save"), "the card, kept")
        tap(AID.browserTurnFillCard)
        // The fake Life is on no encrypted link, so his card goes nowhere, and the page itself says why.
        appears(element(AID.browserTurnFailure), "why his card was not filled")
        XCTAssertTrue(element(AID.browserTurnFailure).label.hasPrefix("Your computer fills your card only from"))
        keep("3 not filled")
        vanishes(element(AID.browserTurnFailure), "those words, gone by themselves")

        // The keyboard comes for the field he pressed, and nothing but the page itself moves.
        try nothingMoves(during: 3, mayGo: ["browserTurn.fill", Self.answer]) {
            page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)).tap()
        }
        keyboardComesUp("the number pad")
        keep("4 typing")
        app.buttons["Next"].tap()
        appears(element(AID.browserTurnList), "the page's list")
        keep("5 a list")
        app.buttons["Italy"].tap()
        vanishes(element(AID.browserTurnList), "one tap chooses and shuts it")

        page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)).tap()
        keyboardComesUp("the number pad again")
        app.keys["4"].tap()
        // His bank opens its own window.
        appears(element(AID.browserTurnCloseWindow), "Close window")
        XCTAssertEqual(element(AID.browserTurnSite).label, "secure.bank.example, new window")
        keep("6 the bank's window")
        tap(AID.browserTurnCloseWindow)
        appears(element(AID.browserTurnBack), "the site's Back")
        poll("the shop again") { element(AID.browserTurnSite).label == "shop.example" }
        tap(AID.browserTurnBack)
        appears(element(AID.browserTurnDialog), "the page's question")
        keep("7 a dialog")
        app.buttons["OK"].tap()
        vanishes(element(AID.browserTurnDialog), "the question, answered")

        // Refused once: why, in Life's words, and his button again.
        tap(AID.browserTurnAnswer)
        appears(element(AID.browserTurnFailure), "why")
        keep("8 refused")
        tap(AID.browserTurnAnswer)
        appears(text("Marked as paid"), "what he said, never that he paid")
        keep("9 marked")
        vanishes(element(AID.browserTurnSite), "the page, gone by itself")
        XCTAssertEqual(did(), ["press", "key", "select", "press", "text", "closeTab", "back", "dialog"])
    }

    internal func testClosingIsNoAnswerAndAClosedBrowserSaysWhatLifeKnows() {
        executionTimeAllowance = 120
        openCheckout(in: "Light")
        keep("2 the page, light")
        tap(AID.browserTurnClose)
        appears(element(AID.browserTurnOpen(Self.ref)), "the card, still asking")
        XCTAssertTrue(answers().isEmpty, "Close answers nothing")
        tap(AID.browserTurnOpen(Self.ref))
        poll("the same page") { element(AID.browserTurnSite).label == "shop.example" }
        // Away in another app and back: the browser stays his.
        XCUIDevice.shared.press(.home)
        app.activate()
        appears(element(AID.browserTurnFillCard), "the page, as he left it")

        let page = element(AID.browserTurnSurface)
        comesToRest(page)
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5)).press(
            forDuration: 0.1, thenDragTo: page.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        appears(text("Checkout timed out"), "how it ended")
        keep("10 timed out")
        tap(AID.browserTurnBackToCard)
        appears(element(AID.browserTurnOpen(Self.ref)), "the card")
        XCTAssertTrue(answers().isEmpty)
    }

    private func type(_ words: String, into prompt: String) {
        let typed = app.textFields[prompt]
        appears(typed, prompt)
        tapAtRest(typed)
        typed.typeText(words)
    }

    private func keep(_ name: String) {
        Thread.sleep(forTimeInterval: 0.6)  // what fades in, whole
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }
}
