import Foundation
import Testing
import Wire
@testable import LifeWire

/// #2920: `hand_over` returns `{state:"asked",move:askId}`, and `RegisteredAgent.switchStatus` derives progress or
/// failure solely from the agent service's `switch` read and the accepted ask receipt (ignoring stale moves).
@Test func agentRuntimeMoveWaitsForRead() throws {
    let receipt = try #require(
        AgentChangeResult.parsed(#"{"action":"hand_over","agent":"agt_1","move":"ask_new","state":"asked"}"#))
    #expect(receipt.state == .asked && receipt.move == "ask_new")

    func agent(withSwitch sw: [String: Any]?) throws -> RegisteredAgent {
        let text = try edited("read_registered_agents") { json in
            var list = json["agents"] as? [[String: Any]] ?? []
            if let sw { list[0]["switch"] = sw } else { list[0].removeValue(forKey: "switch") }
            json["agents"] = list
        }
        return try #require(JSONDecoder.wire.decode(RegisteredAgents.self, from: Data(text.utf8)).agents.first)
    }

    // Pending ask before the agent service records the move -> moving, keeps pending.
    let noSwitch = try agent(withSwitch: nil)
    #expect(noSwitch.switchStatus(pendingAsk: "ask_new") == (.moving, false))
    #expect(noSwitch.switchStatus(pendingAsk: nil) == (.idle, false))

    // Stale failed move from an older ask is ignored while waiting for `ask_new`, and never shown on a fresh visit.
    let staleFailed = try agent(withSwitch: [
        "ask": "ask_old", "to": "codex", "phase": "failed", "reason": "Codex did not start.",
        "at": "2026-11-18T10:00:00.000Z",
    ])
    #expect(staleFailed.switchStatus(pendingAsk: "ask_new") == (.moving, false))
    #expect(staleFailed.switchStatus(pendingAsk: nil) == (.idle, false))

    // Matching starting switch -> moving (both with and without pendingAsk).
    let starting = try agent(withSwitch: ["ask": "ask_new", "to": "codex", "phase": "starting", "at": NSNull()])
    #expect(starting.runtimeSwitch?.toRuntime == .codex)
    #expect(starting.switchStatus(pendingAsk: "ask_new") == (.moving, false))
    #expect(starting.switchStatus(pendingAsk: nil) == (.moving, false))

    // Committed main-session/idle-agent switch (`waiting`) and `done` settle cleanly and clear pending.
    let waiting = try agent(withSwitch: [
        "ask": "ask_new", "to": "codex", "phase": "waiting", "at": "2026-11-18T10:00:00.000Z",
    ])
    #expect(waiting.switchStatus(pendingAsk: "ask_new") == (.idle, true))
    #expect(waiting.switchStatus(pendingAsk: nil) == (.idle, false))
    let done = try agent(withSwitch: [
        "ask": "ask_new", "to": "codex", "phase": "done", "at": "2026-11-18T10:00:00.000Z",
    ])
    #expect(done.switchStatus(pendingAsk: "ask_new") == (.idle, true))

    // Matching failed switch surfaces exact server reason and clears pending (no perpetual spinner).
    let failed = try agent(withSwitch: [
        "ask": "ask_new", "to": "codex", "phase": "failed", "reason": "Codex can't run on your Mac right now.",
        "at": "2026-11-18T10:00:00.000Z",
    ])
    #expect(failed.switchStatus(pendingAsk: "ask_new") == (.failed("Codex can't run on your Mac right now."), true))

    // A stopped agent service helper never leaves a `starting` or pending switch spinning forever.
    #expect(
        starting.switchStatus(pendingAsk: nil, isAgentServiceAvailable: false) == (
            .failed("Life isn’t running your agents."), false
        ))
    #expect(
        starting.switchStatus(pendingAsk: "ask_new", isAgentServiceAvailable: false)
            == (.failed("Life isn’t running your agents."), true))
    #expect(noSwitch.switchStatus(pendingAsk: nil, isAgentServiceAvailable: false) == (.idle, false))
}
