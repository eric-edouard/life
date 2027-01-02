import XCTest

@MainActor
final class SettingsNavigationTests: FlowTest {
    func testOpeningSettingsAndReturningFromSecurity() {
        launch("VB1SettingsPages", extraArguments: ["-e2eKeepAnimations", "YES"])
        let open = element("thread.settings")
        appears(open, "Settings")
        open.tap()
        appears(element(AID.settingsArea("interruptions")), "Settings home")
        let security = element(AID.settingsArea("security"))
        for _ in 0..<4 where !security.isHittable { app.swipeUp() }
        appears(security, "Security")
        for _ in 0..<3 {
            security.tap()
            appears(element(AID.vault), "Vault row")
            app.buttons["Back"].firstMatch.tap()
            appears(security, "Settings home")
        }
    }
}
