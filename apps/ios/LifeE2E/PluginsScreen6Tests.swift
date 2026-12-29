import XCTest

/// Screen 6 visual + interactive verification on iPhone Simulator against E2ELife.
@MainActor internal final class PluginsScreen6Tests: FlowTest {
    private static let outDir = URL(filePath: "/tmp/pr9-ios-shots")

    private func snap(_ name: String) {
        try? FileManager.default.createDirectory(at: Self.outDir, withIntermediateDirectories: true)
        Thread.sleep(forTimeInterval: 0.6)
        let data = XCUIScreen.main.screenshot().pngRepresentation
        try? data.write(to: Self.outDir.appending(path: "\(name).png"))
    }

    internal func testDarkAllStatesAndToggleRefusal() {
        // 1. Security page showing Plugins next to Connected apps (Dark)
        launch("PL1", open: "life://open?screen=settings/security")
        appears(text("Connected apps"), "Connected apps row")
        appears(text("Plugins"), "Plugins row")
        snap("ios-security-dark")

        // 2. Open Plugins list (all 5 states)
        tap(text("Plugins"))
        appears(text("GitHub"), "GitHub new plugin")
        appears(text("Weather"), "Weather on plugin")
        appears(text("Flights"), "Flights off plugin")
        appears(text("Strava"), "Strava waiting plugin")
        appears(text("Notes export"), "Notes export broken plugin")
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

        // 5. Open Review (GitHub), Details (Weather), Can't run (Notes export)
        app.terminate()
        launch("PL1", open: "life://open?screen=settings/plugins/github")
        appears(text("Turn on GitHub?"), "Review title")
        snap("ios-plugin-review-dark")

        app.terminate()
        launch("PL1", open: "life://open?screen=settings/plugins/weather")
        appears(text("Weather"), "Weather details title")
        appears(text("Chats it sees"), "Chats it sees row")
        snap("ios-plugin-details-dark")

        app.terminate()
        launch("PL1", open: "life://open?screen=settings/plugins/notes-export")
        appears(text("Notes export can’t run"), "Broken plugin title")
        appears(text("Its plugin.json file is missing."), "Broken plugin error")
        snap("ios-plugin-broken-dark")

        // 6. Empty page (Dark)
        app.terminate()
        launch("PL2", open: "life://open?screen=settings/plugins")
        appears(
            text("No plugins yet. Ask one of your agents to make one, or put one in Life’s plugins folder."),
            "Empty copy")
        snap("ios-plugins-empty-dark")
    }

    internal func testLightSecurityAndList() {
        launch("PL1", open: "life://open?screen=settings/security")
        appears(text("Connected apps"), "Connected apps row")
        appears(text("Plugins"), "Plugins row")
        snap("ios-security-light")

        tap(text("Plugins"))
        appears(text("GitHub"), "GitHub row")
        appears(text("Weather"), "Weather row")
        snap("ios-plugins-list-light")
    }
}
