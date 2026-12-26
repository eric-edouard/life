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
}
