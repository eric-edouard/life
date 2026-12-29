import XCTest

/// Regression case `unsent-ask-let-go`: words written with Life out of reach wait under "Waiting for a connection", and
/// "Don’t send" lets them go: gone from the thread, and never asked once Life is back.
@MainActor internal final class WT1UnsentAskTests: FlowTest {
    private static let words = "Remind me to take the car to the pool"

    internal func testDontSend() {
        writeWithLifeOutOfReach(appearance: "Light")
        app.buttons["Don’t send"].tap()
        vanishes(text(Self.words), "the words he let go")
        step(2)
        vanishes(element(AID.noticeOutOfReach), "the notice, once Life is back")
        // Life was read again since: a waiting ask goes before that read.
        poll("Life read again") { calls().last { $0["tool"] != nil }?["tool"] as? String == "read_life_conversation" }
        XCTAssertFalse(calls().contains { $0["tool"] as? String == "ask_life" })
    }

    internal func testWaitingInTheDark() { writeWithLifeOutOfReach(appearance: "Dark") }

    private func writeWithLifeOutOfReach(appearance: String) {
        launch("O3", extraArguments: ["-appearance", appearance])
        appears(field, "the thread")
        step(1)
        appears(element(AID.noticeOutOfReach), "Your computer isn't answering")
        askLife(Self.words)
        appears(text("Waiting for a connection"), "his words wait")
        appears(app.buttons["Don’t send"], "Don’t send")
        poll("his words over it") { text(Self.words).isHittable && app.buttons["Don’t send"].isHittable }
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "waiting-row-\(appearance.lowercased())"
        shot.lifetime = .keepAlways
        add(shot)
    }

    deinit { _ = () }
}
