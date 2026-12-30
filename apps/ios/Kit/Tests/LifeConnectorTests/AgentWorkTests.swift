import Foundation
import Testing
import Wire
@testable import LifeWire

// The phone's overview of agents' work (glossary, "agent work overview"): the pill's words and each ring's progress, from
// the read as Life sends it. Made-up work only.

private let read = #"""
    {"version":"v1","running":[
      {"turn":7,"title":"Car for Saturday","doing":"Comparing the last two quotes","steps":{"done":3,"total":5},
       "eta":null,"since":"2026-12-21T09:00:00.000Z","isStarting":false,"isSilent":false,"matter":"mat_car",
       "runsOn":{"driver":"claudeAgent","label":"Claude","model":"Opus 5.5"},"endedAt":null,"outcome":null},
      {"turn":8,"title":"Tax receipts","doing":null,"steps":null,"eta":"2026-12-21T10:00:00.000Z",
       "since":"2026-12-21T09:00:00.000Z","isStarting":false,"isSilent":false,"matter":null,
       "runsOn":{"driver":"codex","label":"Codex (ChatGPT)","model":null},"endedAt":null,"outcome":null}],
     "finished":[]}
    """#

@Test func agentWorkReadsAndLabelsThePillsSecondRow() throws {
    let now = try AgentWorkNow.parsed(read)
    #expect(now.running.map(\.turn) == [7, 8])
    #expect(now.label == "2 agents working")
    #expect(now.running[0].runsOn?.words == "Claude · Opus 5.5")
    #expect(now.running[1].runsOn?.words == "Codex (ChatGPT)")
    let one = AgentWorkNow(running: [now.running[0]], finished: [])
    #expect(one.label == "Comparing the last two quotes")
    let titled = AgentWorkNow(running: [now.running[1]], finished: [])
    #expect(titled.label == "Tax receipts")
    #expect(AgentWorkNow(running: [], finished: []).label == nil)
}

@Test func agentWorkProgressComesFromItsTaskListElseItsEstimate() throws {
    let now = try AgentWorkNow.parsed(read)
    let since = now.running[0].since
    // Its task list: 3 of 5 done, whatever the clock says.
    #expect(now.running[0].progress(at: since.addingTimeInterval(60)) == 0.6)
    #expect(now.running[0].meta(at: since.addingTimeInterval(6 * 60)) == "Step 4 of 5 · 6 min")
    // No list: half its estimated hour gone is half way; past its estimate it waits at 90 %, never done.
    #expect(now.running[1].progress(at: since.addingTimeInterval(30 * 60)) == 0.5)
    #expect(now.running[1].progress(at: since.addingTimeInterval(3 * 3600)) == 0.9)
    // Neither: no figure (the ring turns).
    let bare = AgentWork(turn: 9, title: "x", since: since)
    #expect(bare.progress(at: since) == nil)
    #expect(bare.meta(at: since.addingTimeInterval(20)) == "Just now")
}

@Test func aFinishedTurnSaysHowItEnded() {
    let since = Date(timeIntervalSince1970: 1_000_000)
    let done = AgentWork(
        turn: 1, title: "x", since: since, endedAt: since.addingTimeInterval(60), outcome: "finished")
    #expect(done.isDone)
    #expect(done.meta(at: since.addingTimeInterval(4 * 60)) == "Done 3 min ago")
    let failed = AgentWork(
        turn: 2, title: "x", since: since, endedAt: since.addingTimeInterval(60), outcome: "failed")
    #expect(!failed.isDone)
    #expect(failed.meta(at: since.addingTimeInterval(61)) == "Stopped just now")
}

@Test func pillBlocksOnlyOpenTheirOwnChat() throws {
    let work = try AgentWorkNow.parsed(
        #"""
        {"running":[],"finished":[],"pillBlocks":[
          {"pluginId":"timer","headline":"18:24","detail":"Second round","progress":0.5,"accent":"ok","action":"openChat"},
          {"pluginId":"quiet","headline":"Ready"}]}
        """#)
    let blocks = try #require(work.pillBlocks)
    #expect(blocks.map(\.headline) == ["18:24", "Ready"])
    #expect(blocks.first?.progress == 0.5)
    #expect(blocks.first?.opensChat("timer") == true)
    #expect(blocks.first?.opensChat("other") == false)
    #expect(blocks.last?.opensChat("quiet") == false)
    #expect(work.label == nil)
    #expect(try AgentWorkNow.parsed(read).pillBlocks == nil)
}

@Test func agentDisplayModelDeduplicatesAndOmitsSameAsMain() {
    let claude = AgentWork.RunsOn(driver: "claudeAgent", label: "Claude", model: "Claude Opus 5.6")
    #expect(claude.displayModel(matching: "GPT-6.3 Astra") == "Claude Opus 5.6")
    #expect(claude.displayModel(matching: "Claude Opus 5.6") == nil)
    #expect(claude.displayModel(matching: "claude opus 5.6") == nil)
    let fallback = AgentWork.RunsOn(driver: "pi", label: "Pi", model: nil)
    #expect(fallback.displayModel(matching: "Claude Opus 5.6") == "Pi")
    #expect(fallback.displayModel(matching: "Pi") == nil)
}
