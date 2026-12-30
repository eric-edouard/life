import XCTest

/// AW1: while his workers run, the session pill grows a second row with their count, as tall as the buttons beside it,
/// and opens into one list: Life, each turn with its step, and recently finished turns (glossary, "agent work overview").
/// Made-up work (`fixtures/e2e/agent_work.json`).
@MainActor internal final class AW1AgentWorkTests: FlowTest {
    private static let screen = "life://open?screen=agent-work"
    private var pill: XCUIElement { app.buttons[AID.sessionPill].firstMatch }
    private var step: XCUIElement { text("Comparing the last two quotes") }

    private func shot(_ name: String) {
        let picture = XCTAttachment(screenshot: app.screenshot())
        (picture.name, picture.lifetime) = (name, .keepAlways)
        add(picture)
    }

    internal func testThePillHoldsTheAgentsAndOpensTheirMatter() {
        launch("AW1")
        appears(pill, "the session pill")
        poll("the agents\u{2019} row") { self.pill.label.hasSuffix("4 agents working") }
        let gear = app.buttons["thread.settings"].firstMatch
        // On the Duo's rail the buttons stand at the side, not beside the pill.
        if abs(pill.frame.midY - gear.frame.midY) < 60 {
            XCTAssertEqual(pill.frame.midY, gear.frame.midY, accuracy: 1)
        }
        XCTAssertEqual(pill.frame.height, 44, accuracy: 1)
        shot("closed")
        pill.tap()
        appears(step, "the first turn's step")
        appears(app.buttons[AID.sessionPillChangeModel], "More")
        appears(text("Subtask"), "a delegated task beside its worker")
        XCTAssertFalse(text("Just finished").exists, "no Just finished separator")
        shot("open")
        step.tap()
        poll("its matter, over the thread") { !self.pill.exists }
        goBack("the matter")
        appears(pill, "the pill, back on the thread")
        XCTAssertFalse(step.exists, "closed again")
        pill.tap()
        appears(step, "open")
        app.buttons["Dismiss session details"].firstMatch.tap()
        poll("tapping outside closes it") { !self.step.exists }
    }

    internal func testTheScreenLinkOpensThePillFromAnywhere() {
        launch("AW1", open: Self.screen)
        appears(step, "the agents, on a cold launch")
        app.buttons["Dismiss session details"].firstMatch.tap()
        poll("closed") { !self.step.exists }
        // The top buttons leave while the pill is open: this one takes a tap once it is all the way back.
        let gear = app.buttons["thread.settings"].firstMatch
        poll("a page over the thread") {
            if self.pill.exists && gear.isHittable {
                gear.tap()
                _ = self.pill.waitForNonExistence(timeout: 2)
            }
            return !self.pill.exists
        }
        openLink(Self.screen)
        appears(step, "the agents, from a pushed page")
        app.buttons["Dismiss session details"].firstMatch.tap()
        poll("closed again") { !self.step.exists }
        element(AID.messagingTab).tap()
        openLink(Self.screen)
        appears(step, "the agents, from another tab")
    }
}
