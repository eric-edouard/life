import XCTest

/// AW1: while his workers run, the session pill grows a second row with their count, as tall as the buttons beside it,
/// and opens into one list: Life, each turn with its step, then "Just finished" (glossary, "agent work overview").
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
        appears(app.buttons[AID.sessionPillChangeModel], "Change")
        appears(text("Subtask"), "a delegated task beside its worker")
        appears(text("Just finished"), "the finished section")
        shot("open")
        step.tap()
        poll("its matter, over the thread") { !self.pill.exists }
        goBack("the matter")
        appears(pill, "the pill, back on the thread")
        XCTAssertFalse(step.exists, "closed again")
        pill.tap()
        appears(step, "open")
        pill.tap()
        poll("Life's row closes it") { !self.step.exists }
    }

    internal func testTheScreenLinkOpensThePillFromAnywhere() {
        launch("AW1", open: Self.screen)
        appears(step, "the agents, on a cold launch")
        pill.tap()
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
        pill.tap()
        poll("closed again") { !self.step.exists }
        element(AID.messagingTab).tap()
        openLink(Self.screen)
        appears(step, "the agents, from another tab")
    }

    internal func testPageAgentsOpenAMatterAndCloseOnNavigation() {
        launch("AW1")
        let gear = app.buttons["thread.settings"].firstMatch
        appears(gear, "Settings")
        gear.tap()
        let pageAgents = app.buttons[AID.pageAgents].firstMatch
        appears(pageAgents, "running agents in Settings")
        shot("settings-closed")
        pageAgents.tap()
        appears(step, "the same agents list over Settings")
        shot("settings-agents")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)).tap()
        poll("a tap outside dismisses the agents") { !self.step.exists }
        pageAgents.tap()
        appears(step, "the list opens again")
        step.tap()
        poll("the list closes on the way to the matter") { !self.step.exists }
        appears(pageAgents, "running agents on the matter")
        let toSettings = app.buttons["BackButton"].firstMatch
        appears(toSettings, "Back to Settings")
        toSettings.tap()
        appears(app.navigationBars["Settings"], "Settings restored")
        appears(pageAgents, "back in Settings")
        XCTAssertFalse(step.exists)
    }

    internal func testIdleSettingsHasNoAgentsButton() {
        launch("H1")
        let gear = app.buttons["thread.settings"].firstMatch
        appears(gear, "Settings")
        gear.tap()
        appears(app.navigationBars["Settings"], "Settings opened")
        XCTAssertFalse(app.buttons[AID.pageAgents].exists)
    }
}
