import XCTest

@MainActor
final class ChatSpeedTests: FlowTest {
    func testHeavyChat() throws {
        guard let path = ProcessInfo.processInfo.environment["LIFE_SPEED_DIR"] else {
            throw XCTSkip("Driven by the phone build's instruction counter")
        }
        let dir = URL(filePath: path)
        executionTimeAllowance = 180
        app.launchArguments = [
            "-e2eScenario", dir.appending(path: "scenario.json").path,
            "-e2eFixtures", path, "-e2eDir", path,
            "-e2eClock", "2026-11-18T10:00:00Z", "-e2ePaired", "a",
            "-e2eReset", "YES", "-e2eKeepAnimations", "YES",
        ]
        app.launchEnvironment["TZ"] = "UTC"
        app.launch()
        appears(field, "the heavy thread", within: 30)
        comesToRest(field)

        // Exclude launch and wait for the host to take the starting count.
        try Data().write(to: dir.appending(path: "ready"))
        let go = dir.appending(path: "go")
        let deadline = Date.now.addingTimeInterval(30)
        while !FileManager.default.fileExists(atPath: go.path) {
            guard Date.now < deadline else {
                XCTFail("No starting count")
                return
            }
            Thread.sleep(forTimeInterval: 0.05)
        }

        let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.22))
        let bottom = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.74))
        for _ in 0..<2 {
            top.press(forDuration: 0.05, thenDragTo: bottom, withVelocity: .slow, thenHoldForDuration: 0.05)
            top.press(forDuration: 0.02, thenDragTo: bottom, withVelocity: .fast, thenHoldForDuration: 0)
        }
        appears(text("Earlier history milestone"), "older turns", within: 8)
        for _ in 0..<2 {
            bottom.press(forDuration: 0.02, thenDragTo: top, withVelocity: .fast, thenHoldForDuration: 0)
        }

        field.tap()
        if !app.keyboards.firstMatch.waitForExistence(timeout: 5) { field.tap() }
        appears(app.keyboards.firstMatch, "keyboard")
        field.typeText("Quarterly summary")
        let send = app.buttons["Send"]
        appears(send, "Send")
        send.tap()
        appears(text("Quarterly summary complete."), "streamed answer", within: 35)
        try Data().write(to: dir.appending(path: "done"))
        Thread.sleep(forTimeInterval: 1)  // Keep the process alive for the final count.
    }
}
