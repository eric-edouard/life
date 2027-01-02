import XCTest

@MainActor
final class SettingsNavigationTests: FlowTest {
    func testOpeningSettingsAndReturningFromSecurity() {
        launch("VB1SettingsPages", extraArguments: ["-e2eKeepAnimations", "YES"])
        let open = element("thread.settings")
        appears(open, "Settings")
        XCTContext.runActivity(named: "Open Settings") { _ in
            open.tap()
            appears(element(AID.settingsArea("interruptions")), "Settings home")
        }
        let security = element(AID.settingsArea("security"))
        for _ in 0..<4 where !security.isHittable { app.swipeUp() }
        appears(security, "Security")
        for _ in 0..<3 {
            XCTContext.runActivity(named: "Open Security") { _ in
                security.tap()
                appears(element(AID.vault), "Vault row")
            }
            XCTContext.runActivity(named: "Return to Settings") { _ in
                app.navigationBars.buttons.firstMatch.tap()
                appears(security, "Settings home")
            }
        }
    }
}
