import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation
@testable import LifeSettingsMeta

/// Computer steps by id with their status, and the ones Life's own list says otherwise of.
private func setup(_ steps: [(String, String)], listed: [String: String] = [:]) throws -> ComputerSetup {
    let mac = steps.map {
        #"{"id":"\#($0.0)","label":"\#($0.0.uppercased())","section":"host","status":"\#($0.1)","canOpen":true}"#
    }
    let list = listed.sorted { $0.key < $1.key }.map {
        #"{"id":"\#($0.key)","label":"A","gain":"A","state":"\#($0.value)","isSkippable":true,"macStep":"\#($0.key)"}"#
    }
    let text = """
        {"sections":[],"settings":[],"macSteps":[\(mac.joined(separator: ","))],
         "setupSteps":[\(list.joined(separator: ","))]}
        """
    return ComputerSetup(try JSONDecoder.json().decode(SettingsView.self, from: Data(text.utf8)))
}

@Test func whatStoppedLeadsThenWhatIsLeft() throws {
    let setup = try setup(
        [("ai", "done"), ("google", "needed"), ("power", "waiting"), ("backup", "done"), ("reach", "needed")],
        listed: ["backup": "broken", "reach": "skipped"])
    #expect(setup.left.map(\.id) == ["backup", "google", "power"])
    #expect(setup.skipped.map(\.id) == ["reach"] && setup.done.map(\.id) == ["ai"])
    #expect(setup.lead == "2 steps left, one stopped working." && setup.summary == "1 step stopped working")
    #expect(setup.hasStopped)
}

@Test func neverSetUpIsNotRed() throws {
    let setup = try setup([("ai", "done"), ("google", "needed")])
    #expect(!setup.hasStopped && setup.lead == "1 step left." && setup.summary == "1 step left")
}

@Test func onlyWhatStoppedIsSaidAlone() throws {
    #expect(try setup([("ai", "broken")]).lead == "One stopped working.")
    #expect(try setup([("ai", "broken"), ("google", "broken")]).lead == "2 stopped working.")
}

@Test func whatLifeCannotCheckIsNeverDone() throws {
    #expect(ComputerSetup(nil).lead == "Unknown right now." && ComputerSetup(nil).summary == "Unknown")
    let unsure = try setup([("ai", "done"), ("google", "newer")])
    #expect(unsure.lead == "Life can’t check 1 step." && unsure.summary == "Unknown" && unsure.done.count == 1)
    let all = try setup([("ai", "done"), ("google", "done"), ("power", "done")])
    #expect(all.lead == "Nothing left to do." && all.summary == "All set" && all.doneNames == "AI, GOOGLE and more")
}

@Test func whatHeTurnedOffIsNotTicked() throws {
    // Off by his setting: the computer has nothing left to do, and Life's list says why.
    let setup = try setup([("ai", "done"), ("backup", "done")], listed: ["backup": "skipped"])
    #expect(setup.skipped.map(\.id) == ["backup"] && setup.done.map(\.id) == ["ai"])
}

@Test func whatStoppedStaysRedWhileItsWindowIsOpen() throws {
    let text = """
        {"sections":[],
         "settings":[{"key":"backup","label":"Backup","section":"host","value":true,"isChanged":true}],
         "macSteps":[{"id":"backup","label":"Backup","section":"host","status":"waiting","canOpen":true}],
         "setupSteps":[{"id":"backup","label":"Backup","gain":"A","state":"waiting","isSkippable":true,"macStep":"backup"}]}
        """
    let view = try JSONDecoder.json().decode(SettingsView.self, from: Data(text.utf8))
    #expect(ComputerSetup(view).hasStopped)
    // Opened for the first time, it only waits.
    #expect(try !setup([("power", "waiting")], listed: ["power": "waiting"]).hasStopped)
}
