import XCTest

/// Drives a fixed interaction script on the generated heavy chat (300 cards, 200 turns, visuals, open drafts)
/// so `scripts/release/phone-speed-check.ts` can profile main-thread CPU cost over the exact interaction window:
/// slow scroll, fast flicks, keyboard open/close, and a paced streamed answer.
@MainActor
final class ChatSpeedTests: FlowTest {
    private func markerDir() -> URL? {
        ProcessInfo.processInfo.environment["LIFE_SPEED_DIR"].map { URL(filePath: $0) }
    }

    func testHeavyChatScrollKeyboardAndStream() {
        let env = ProcessInfo.processInfo.environment
        guard let scenarioPath = env["LIFE_SPEED_SCENARIO"],
            let fixturesPath = env["LIFE_SPEED_FIXTURES"],
            let e2eDirPath = env["LIFE_SPEED_DIR"]
        else {
            XCTFail("ChatSpeedTests requires LIFE_SPEED_SCENARIO, LIFE_SPEED_FIXTURES, and LIFE_SPEED_DIR")
            return
        }

        executionTimeAllowance = 180
        app.launchArguments = [
            "-e2eScenario", scenarioPath,
            "-e2eFixtures", fixturesPath,
            "-e2eDir", e2eDirPath,
            "-e2eClock", "2026-11-18T10:00:00Z",
            "-e2ePaired", "a",
            "-e2eReset", "YES",
            "-e2eKeepAnimations", "YES",
        ]
        app.launchEnvironment["TZ"] = "UTC"
        app.launch()

        appears(field, "the heavy thread", within: 30)
        comesToRest(field)

        // Handshake with the outer profiler: signal ready, wait for profiler attach (`speed-go`).
        if let dir = markerDir() {
            try? Data("ready\n".utf8).write(to: dir.appending(path: "speed-ready"))
            let goFile = dir.appending(path: "speed-go")
            let deadline = Date.now.addingTimeInterval(30)
            while !FileManager.default.fileExists(atPath: goFile.path), Date.now < deadline {
                Thread.sleep(forTimeInterval: 0.05)
            }
        }

        let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.22))
        let mid = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.52))
        let bot = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.74))

        // 1. Slow scroll up (toward earlier history), then slow scroll down.
        for _ in 0..<2 {
            top.press(forDuration: 0.05, thenDragTo: bot, withVelocity: .slow, thenHoldForDuration: 0.05)
        }
        bot.press(forDuration: 0.05, thenDragTo: top, withVelocity: .slow, thenHoldForDuration: 0.05)

        // 2. Fast flicks up and back down.
        for _ in 0..<2 {
            top.press(forDuration: 0.02, thenDragTo: bot, withVelocity: .fast, thenHoldForDuration: 0)
            Thread.sleep(forTimeInterval: 0.25)
        }
        for _ in 0..<2 {
            bot.press(forDuration: 0.02, thenDragTo: top, withVelocity: .fast, thenHoldForDuration: 0)
            Thread.sleep(forTimeInterval: 0.25)
        }

        // 3. Open and close the keyboard.
        field.tap()
        if !app.keyboards.firstMatch.waitForExistence(timeout: 5) { field.tap() }
        Thread.sleep(forTimeInterval: 0.3)
        for _ in 0..<3 where app.keyboards.firstMatch.exists {
            dragTheKeyboardAway()
            Thread.sleep(forTimeInterval: 0.4)
        }

        // 4. Send a prompt and let the paced streamed answer land.
        field.tap()
        if !app.keyboards.firstMatch.waitForExistence(timeout: 5) { field.tap() }
        field.typeText("Weekly summary")
        let send = app.buttons["Send"]
        appears(send, "Send", within: 10)
        send.tap()
        appears(text("Weekly summary complete."), "streamed answer finished", within: 30)
        // One gentle drag after streaming settles.
        mid.press(forDuration: 0.05, thenDragTo: bot, withVelocity: .slow, thenHoldForDuration: 0.05)

        if let dir = markerDir() {
            try? Data("done\n".utf8).write(to: dir.appending(path: "speed-done"))
            Thread.sleep(forTimeInterval: 1.0)
        }
    }
}
