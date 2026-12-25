import XCTest

/// VR1: a recording an answer cites plays where its link unfolds, from the paired voice server (the fake one, answering
/// with the server's wire fixtures): a turn as a read-along whose speed he picks, then a conversation whole at normal speed
/// (an answer's prose unfolds one link at a time, so the conversation takes the turn's place).
@MainActor internal final class VR1CitedRecordingPlaysTests: FlowTest {
    internal func testACitedTurnAndConversationPlay() {
        launch("VR1")
        askLife()
        let turn: XCUIElement = app.links["this morning"]
        appears(turn, "the cited turn's link")
        tapMiddle(of: turn)
        poll("the turn's clip asked of the voice server") {
            self.calls().contains { $0["voice"] as? String == "/turns/clip" }
        }
        let speed = app.buttons["Speed 1 times"]
        appears(speed, "the clip's speed")
        tapAtRest(speed)
        appears(app.buttons["Speed 1.5 times"], "the faster speed, picked")
        tapAtRest(app.buttons["Play"].firstMatch)
        appears(app.buttons["Pause"].firstMatch, "the clip playing")

        let conversation = app.links["the plumber talk"]
        appears(conversation, "the cited conversation's link")
        tapMiddle(of: conversation)
        appears(app.staticTexts["The recording"], "the conversation's player")
        appears(app.buttons["Speed 1 times"], "a different recording starts at normal speed")
        tapAtRest(app.buttons["Play"].firstMatch)
        appears(app.buttons["Pause"].firstMatch, "the conversation playing")
        XCTAssertTrue(calls().contains { ($0["voice"] as? String)?.hasPrefix("/conversations/") == true })
        XCTAssertTrue(answers().isEmpty)
    }

    deinit {}
}
