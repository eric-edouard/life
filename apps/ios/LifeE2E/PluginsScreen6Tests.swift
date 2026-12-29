import XCTest

/// Screen 6 visual + interactive verification on iPhone Simulator against E2ELife.
@MainActor internal final class PluginsScreen6Tests: FlowTest {
    private static let outDir = URL(filePath: "/tmp/pr9-ios-shots")

    private func snap(_ name: String) {
        try? FileManager.default.createDirectory(at: Self.outDir, withIntermediateDirectories: true)
        Thread.sleep(forTimeInterval: 0.8)
        let data = XCUIScreen.main.screenshot().pngRepresentation
        try? data.write(to: Self.outDir.appending(path: "\(name).png"))
    }

    internal func testDarkAllStatesAndToggleRefusal() {
        // 1. Security page showing Plugins next to Connected apps (Dark)
        launch("PLUG1", open: "life://open?screen=settings/security")
        let connectedApps = element(AID.settingsSection("privacy.connectedApps"))
        let pluginsRow = element(AID.settingsSection("plugins"))
        if !connectedApps.waitForExistence(timeout: 15) {
            snap("debug-security-timeout")
            XCTFail("Connected apps row did not appear. Hierarchy:\n\(app.debugDescription)")
            return
        }
        appears(pluginsRow, "Plugins row")
        snap("ios-security-dark")

        // 2. Open Plugins list (all 5 states)
        pluginsRow.tap()
        appears(element(AID.settingsPlugin("github")), "GitHub Review button")
        appears(element(AID.settingsPlugin("weather")), "Weather row")
        appears(element(AID.settingsPlugin("flights")), "Flights row")
        appears(element(AID.settingsPlugin("strava")), "Strava row")
        appears(element(AID.settingsPlugin("notes-export")), "Notes export row")
        snap("ios-plugins-list-dark")

        // 3. Toggle Weather OFF -> follows server -> ON -> follows server
        let weatherSwitch = app.switches["Weather"]
        appears(weatherSwitch, "Weather switch")
        XCTAssertEqual(weatherSwitch.value as? String, "1")
        weatherSwitch.tap()
        poll("Weather turned off") { (weatherSwitch.value as? String) == "0" }
        XCTAssertFalse(text("Adds the forecast to your days.").exists)

        weatherSwitch.tap()
        poll("Weather turned back on") { (weatherSwitch.value as? String) == "1" }
        appears(text("Adds the forecast to your days."), "Weather description back after turning on")

        // 4. Server refusal when turning Flights ON -> shows refusal & stays off
        step(1)
        let flightsSwitch = app.switches["Flights"]
        appears(flightsSwitch, "Flights switch")
        XCTAssertEqual(flightsSwitch.value as? String, "0")
        flightsSwitch.tap()
        appears(text("Flights can’t be turned on while offline."), "Server refusal shown")
        XCTAssertEqual(flightsSwitch.value as? String, "0")
        snap("ios-plugins-refusal-dark")

        // 5. Open Review (GitHub) -> tap Not now
        element(AID.settingsPlugin("github")).tap()
        appears(text("Turn on GitHub?"), "Review title")
        snap("ios-plugin-review-dark")
        app.buttons["Not now"].tap()
        appears(element(AID.settingsPlugin("weather")), "Back on Plugins list after Not now")

        // 6. Open Details (Weather) -> navigate back
        element(AID.settingsPlugin("weather")).tap()
        appears(text("Chats it sees"), "Chats it sees row")
        snap("ios-plugin-details-dark")
        app.navigationBars.buttons.firstMatch.tap()
        appears(element(AID.settingsPlugin("notes-export")), "Back on Plugins list after Weather")

        // 7. Open Can't run (Notes export) -> tap Close
        element(AID.settingsPlugin("notes-export")).tap()
        appears(text("Notes export can’t run"), "Broken plugin title")
        appears(text("Its plugin.json file is missing."), "Broken plugin error")
        snap("ios-plugin-broken-dark")
        app.buttons["Close"].firstMatch.tap()

        // 8. Empty page (Dark)
        app.terminate()
        launch("PLUG2", open: "life://open?screen=settings/security")
        let emptyPluginsRow = element(AID.settingsSection("plugins"))
        appears(emptyPluginsRow, "Plugins row on empty scenario")
        emptyPluginsRow.tap()
        appears(text("No plugins yet."), "Empty copy")
        snap("ios-plugins-empty-dark")
    }

    internal func testLightSecurityAndList() {
        launch("PLUG1", open: "life://open?screen=settings/security")
        let pluginsRow = element(AID.settingsSection("plugins"))
        appears(element(AID.settingsSection("privacy.connectedApps")), "Connected apps row")
        appears(pluginsRow, "Plugins row")
        snap("ios-security-light")

        pluginsRow.tap()
        appears(element(AID.settingsPlugin("github")), "GitHub row")
        appears(element(AID.settingsPlugin("weather")), "Weather row")
        snap("ios-plugins-list-light")
    }
}
