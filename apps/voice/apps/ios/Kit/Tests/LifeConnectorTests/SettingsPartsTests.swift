import Foundation
import Testing

@testable import LifeConnector

/// `read_settings`' parts beside its settings: Mac steps by section with their shared words, a setting's own step,
/// paired apps, his profile and the repos agents may post to; an older Life's read has none of them.
@Test func settingsDecodeMacStepsPairedAppsProfileAndPostRepos() throws {
    let view = try SettingsView.parsed(wireText("life/read_settings.json"))
    let words = try #require(view.macStepWords)
    #expect(!words.button.isEmpty && words.word(.needed) != nil && words.word(.broken) != nil)
    #expect(!view.macSteps.isEmpty && view.macSteps.allSatisfy { $0.status != .unknown })
    let mac = view.macSteps(in: "mac")
    #expect(mac.contains { $0.status == .broken })
    #expect(view.needsMac("mac"))
    #expect(!view.needsMac("general"))
    #expect(view.settings.contains { $0.macStep != nil })
    let profile = try #require(view.profile)
    #expect(profile.goals.first?.number == 1 && profile.called != nil)
    #expect(view.pairedApps.isEmpty && view.agentPostRepos.isEmpty)

    let older = try SettingsView.parsed(#"{"sections":[],"settings":[]}"#)
    #expect(older.macSteps.isEmpty && older.macStepWords == nil && older.profile == nil && older.pairedApps.isEmpty)
}

/// A step whose status Life left out reads as no status, never needing him; a waiting one needs nothing either.
@Test func aMacStepWithNoStatusOrWaitingNeedsNothingOfHim() throws {
    let view = try SettingsView.parsed(
        #"""
        {"sections":[],"settings":[],"macSteps":[{"id":"a","label":"A","section":"ai"},
        {"id":"b","label":"B","section":"ai","status":"waiting"}],
        "pairedApps":[{"client":"c1","name":"Phone","isPhone":true},{"client":"c2","name":"Desk","agent":"agt_1","isPhone":false}]}
        """#)
    #expect(view.macSteps.map(\.status) == [.unknown, .waiting])
    #expect(!view.needsMac("ai"))
    #expect(view.pairedApps.map(\.agent) == [nil, "agt_1"])
}

/// Profile's taps go as `change_directory_entry`: his languages on his own entry (`person` `me`), a goal removed by
/// its number, goals reordered by every number once.
@Test func profileChangesEncodeAsDirectoryEntries() throws {
    func json(_ change: DirectoryEntryChange) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(change)) as? [String: Any])
    }
    let languages = try json(.languages(["en", "fr"]))
    #expect(languages["kind"] as? String == "person" && languages["id"] as? String == "me")
    #expect(languages["languages"] as? [String] == ["en", "fr"] && languages["action"] as? String == "edit")
    let goal = ProfileSummary.Goal(number: 2, text: "Run", projects: [])
    let removed = try json(.removeGoal(goal))
    #expect(removed["action"] as? String == "remove" && removed["number"] as? Int == 2)
    #expect(try json(.reorderGoals([2, 1], said: "Move"))["order"] as? [Int] == [2, 1])
    #expect(try json(.called("Sam"))["called"] as? String == "Sam")
    #expect(try json(.mayKeep("Not health"))["kind"] as? String == "may_keep")
}

/// #2829: ending a line sends "now", for Life's clock; a day he picked goes as its instant.
@Test func anEndedLineEndsOnLifesClock() throws {
    let ended = InstructionRequest(scope: "all", text: "t", said: "t", effect: nil, until: .now, replaces: "i1")
    #expect(ended.until == "now")
    let day = Date(timeIntervalSince1970: 0)
    #expect(
        InstructionRequest(scope: "all", text: "t", said: "t", effect: nil, until: .at(day), replaces: nil).until
            == day.ISO8601Format())
}

/// #2830: an opened line's effect past the first ten shows them all, and "Life follows this" is always offered first.
@Test func anOpenedLinesEffectIsNeverHiddenAndCanBeCleared() throws {
    let view = try InstructionsView.parsed(wireText("life/read_instructions.json"))
    let effects = try #require(view.effects)
    #expect(effects.count > 10)
    let first = view.effectChoices(selected: nil, shown: 10)
    #expect(first.labels.first == Instruction.noEffect && first.shown == 10)
    let last = try #require(effects.last?.label)
    #expect(view.effectChoices(selected: last, shown: 10).shown == effects.count + 1)
}

/// How Life handles a matter or chat: its own lines, then the broader lines still deciding that reach it.
@Test func howLifeHandlesASubjectListsItsOwnLinesThenTheBroaderOnes() throws {
    let view = try InstructionsView.parsed(wireText("life/read_instructions.json"))
    let person = try #require(view.groups.flatMap(\.lines).first { $0.scope.hasPrefix("person:") })
    let chat = view.handling(own: ["channel:k1"], reaching: [person.scope])
    #expect(chat.own.isEmpty)
    #expect(chat.broader.contains(person) && chat.broader.contains { $0.isAll })
    #expect(view.handling(own: [person.scope], reaching: []).own == [person])
    #expect(view.modes?.family == "mode")
}

/// A matter's mode pill writes on `matter:<id>`, replacing its own mode line; its default ends that line now.
@Test func aMattersModePickReplacesOrEndsItsOwnLine() throws {
    let modes = try #require(try InstructionsView.parsed(wireText("life/read_instructions.json")).modes)
    let prepare = try #require(modes.pick(.string("prepare"), on: "matter:m1", replacing: ("i9", "tell")))
    #expect(prepare.scope == "matter:m1" && prepare.replaces == "i9" && prepare.until == nil)
    let back = try #require(modes.pick(.null, on: "matter:m1", replacing: ("i9", "tell")))
    #expect(back.effect == "tell" && back.until == "now")
    #expect(modes.pick(.null, on: "matter:m1", replacing: nil) == nil)
}

/// Text and spacing groups every basic Life defines: text, spacing, and his messages.
@Test func designBasicsGroupIntoTextSpacingAndYourMessages() throws {
    let basics = DesignCatalog.basicDefinitions
    #expect(Set(basics.map(\.group)) == [.text, .spacing, .messages])
    #expect(basics.allSatisfy { !$0.description.isEmpty })
    let size = try #require(basics.first { $0.name == "answer.body.size" })
    #expect(size.group == .text && size.min != nil && size.choices == nil)
    #expect(basics.first { $0.name == "owner.background" }?.choices?.isEmpty == false)
    #expect(basics.first { $0.name == "thread.turnGap" }?.group == .spacing)
}
