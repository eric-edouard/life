import XCTest

/// AW1: while his workers run, the agents' pill floats above the Life tab's field with their count, hides while he
/// types, and zooms "Working on" out of itself: each turn with its step, then "Just finished" (glossary, "agent work
/// overview"). Made-up work (`fixtures/e2e/agent_work.json`).
@MainActor internal final class AW1AgentWorkTests: FlowTest {
    internal func testThePillOpensWorkingOn() {
        launch("AW1")
        let pill: XCUIElement = element(AID.agentWorkPill)
        appears(pill, "the agents' pill")
        XCTAssertEqual(pill.label, "4 agents working")
        pill.tap()
        appears(element(AID.agentWorkPage), "Working on")
        appears(text("Comparing the last two quotes"), "the first turn's step")
        appears(text("Subtask"), "a delegated task beside its worker")
        appears(text("Just finished"), "the finished section")
        goBack("Working on")
        appears(pill, "the pill, back on the thread")
    }
}
