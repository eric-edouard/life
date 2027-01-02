import XCTest

/// LI1: Settings asks where his passwords are before it asks for any file; each app has its own guide, and a file, with
/// how to get one, is the last resort.
@MainActor final class LI1LoginImportTests: FlowTest {
    func testEveryAppHasItsGuideAndAFileComesLast() {
        launch("PR1", open: "life://open?screen=settings/privacy/saved-logins")
        let loginsRow = element(AID.vaultPart("logins"))
        appears(loginsRow, "Logins")
        keep("vault-overview")
        loginsRow.tap()
        let start = element("vault.bringLogins")
        appears(start, "Bring logins")
        start.tap()
        for source in ["apple", "onePassword", "chrome", "other"] {
            appears(element("logins.source.\(source)"), source)
        }
        XCTAssertFalse(app.buttons["Choose file"].exists)
        keep("sources")
        element("logins.source.apple").tap()
        appears(app.buttons["Open Passwords"], "the button that opens Passwords")
        keep("guide")
        app.buttons["Use a file instead"].tap()
        appears(app.buttons["Choose file"], "the last resort")
        keep("file")
    }

    func testACardTypedOnceShowsItsLastDigitsAlone() {
        launch(
            "PR1", open: "life://open?screen=settings/privacy/saved-logins", extraArguments: ["-e2eFaceID", "YES"])
        let cardsRow = element(AID.vaultPart("cards"))
        appears(cardsRow, "Payment cards")
        cardsRow.tap()
        appears(element("vault.addCard"), "Add a card")
        keep("vault-empty")
        element("vault.addCard").tap()
        type("4242424242424243", in: app.textFields["Card number"])
        type("Sam Made-Up", in: app.textFields["Name on the card"])
        type("0829", in: app.textFields["Expires MM/YY"])
        type("123", in: app.secureTextFields["Security code"])
        element("vault.card.save").tap()
        appears(element("vault.card.problem"), "a mistyped number is refused")
        keep("card-problem")
        app.textFields["Card number"].tap()
        app.textFields["Card number"].typeText(XCUIKeyboardKey.delete.rawValue + "2")
        element("vault.card.save").tap()
        appears(app.staticTexts["Visa ending 4242"], "the card in the Vault")
        XCTAssertTrue(app.staticTexts["Expires 08/29"].exists)
        // The row has faded in.
        _ = app.staticTexts["never"].waitForExistence(timeout: 1)
        keep("vault-card")
        app.buttons["Delete Visa ending 4242"].tap()
        app.buttons["Delete"].firstMatch.tap()
        appears(app.staticTexts["Deleted"], "the deleted card holds its room")
    }

    func testGoingToThePasswordAppLeavesNoTypedCard() {
        launch("PR1", open: "life://open?screen=settings/privacy/saved-logins")
        let cardsRow = element(AID.vaultPart("cards"))
        appears(cardsRow, "Payment cards")
        cardsRow.tap()
        appears(element("vault.addCard"), "Add a card")
        element("vault.addCard").tap()
        type("4242424242424242", in: app.textFields["Card number"])
        app.buttons["Bring it from your password app"].tap()
        appears(element("logins.source.apple"), "the password apps")
        XCTAssertTrue(app.textFields["Card number"].waitForNonExistence(timeout: 10), "the typed card is gone")
    }

    private func type(_ words: String, in field: XCUIElement) {
        appears(field, "a field of the card")
        field.tap()
        field.typeText(words)
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }
}
