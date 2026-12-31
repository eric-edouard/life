import XCTest

/// Golden flow `safety-privacy`: opening Settings → Privacy renders local-memory storage and data-source hiding
/// confirmation before any source is hidden from memory.
@MainActor internal final class PrivacySettingsTests: FlowTest {
    internal func testPrivacyControlsRenderHideSourceGuard() {
        launch("PR1", open: "life://open?screen=settings/privacy")
        appears(text("Memory stored here"), "Privacy data sharing map")
        tap(AID.settingsSection("privacy.sources"))
        let whatsapp: XCUIElement = element("data.source.whatsapp")
        appears(whatsapp, "WhatsApp data source tile")
        whatsapp.tap()
        let hideChoice: XCUIElement = app.buttons["Hidden from memory"]
        appears(hideChoice, "Hidden from memory choice")
        hideChoice.tap()
        appears(text("Hide WhatsApp from memory?"), "hide confirmation dialog")
    }

    /// Every Google account on one page: one is removed after its warning, and one more is asked for by its address.
    internal func testGoogleAccountsAddAndRemove() {
        launch("PR1", open: "life://open?screen=settings/privacy/google-accounts")
        let home: XCUIElement = element("google.account.nora@home.example")
        appears(home, "the working account")
        appears(text("Signed out. Life can’t read it."), "the signed-out account")
        keepScreen("google-accounts")
        home.tap()
        tap("google.remove")
        appears(text("Remove nora@home.example?"), "the warning")
        keepScreen("google-remove")
        let isAnswer = NSPredicate(format: "label == 'Remove' AND identifier != 'google.remove'")
        app.buttons.matching(isAnswer).firstMatch.tap()
        appears(text("nora@home.example is removed"), "the removal said")
        keepScreen("google-removed")
        back.tap()
        tap("google.add")
        appears(text("Which Google address?"), "the address question")
        appears(app.textFields.firstMatch, "the address field")
        keepScreen("google-add")
        // A link over what is open lands on its page, not on Settings' first screen.
        openLink("life://open?screen=settings/privacy/google-accounts")
        vanishes(text("Which Google address?"), "the address question")
        appears(home, "the linked page")
    }

    private func keepScreen(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }
}
