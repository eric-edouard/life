@testable import LifeWire
import Foundation
import Testing
import Wire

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
    let person = try #require(view.groups.flatMap(\.lines).first { !$0.isAll })
    let chat = view.handling(own: ["channel:k1"], reaching: [person.scope])
    #expect(chat.own.isEmpty)
    #expect(chat.broader.contains(person) && chat.broader.contains { $0.isAll })
    #expect(view.handling(own: [person.scope], reaching: []).own == [person])
    #expect(view.modes?.family == "mode")
}

/// A matter's mode pill always writes its effect out on `matter:<id>` ("Handle it" as `handle`, since a matter has no
/// default of its own), replacing the newest mode line there; with none, the pill shown is his pick on Everything.
@Test func aMattersModePickWritesItsEffectAndReplacesItsNewestLine() throws {
    let modes = try #require(try InstructionsView.parsed(wireText("life/read_instructions.json")).modes)
    let handle = try #require(modes.choices.first { $0.effect == nil }?.label)
    let prepare = try #require(modes.choices.first { $0.effect == "prepare" }?.label)
    #expect(modes.pick(on: []) == (nil, modes.choices.first { $0.effect == modes.effect }?.label ?? ""))
    let written = try #require(modes.pick(handle, on: "matter:m1", replacing: nil))
    #expect(written.effect == "handle" && written.scope == "matter:m1" && written.until == nil)
    let older = try line(id: "i1", scope: "matter:m1", effect: "tell")
    let newer = try line(id: "i2", scope: "matter:m1", effect: "handle")
    let shown = modes.pick(on: [older, newer])
    #expect(shown.line?.id == "i2" && shown.label == handle)
    #expect(modes.pick(prepare, on: "matter:m1", replacing: shown.line)?.replaces == "i2")
    // With no line of its own, the pill is the matter's mode as Life holds it (a broader line's), not Everything's.
    #expect(modes.pick(on: [], effective: "tell").label == modes.choices.first { $0.effect == "tell" }?.label)
    #expect(modes.pick(on: [], effective: "handle").label == handle)
    // A later broader line holding over his own: the pill shows Life's mode, and a pick still replaces his line.
    let held = modes.pick(on: [older, newer], effective: "tell")
    #expect(held.line?.id == "i2" && held.label == modes.choices.first { $0.effect == "tell" }?.label)
}

/// A broader line says where it comes from: Everything, its scope's name, a network by name, else "that chat".
@Test func aBroaderLineNamesWhereItComesFrom() throws {
    #expect(try line(id: "a", scope: "all", effect: "tell").from == "Everything")
    #expect(try line(id: "b", scope: "channel:whatsapp", effect: "tell").from == "WhatsApp")
    #expect(try line(id: "c", scope: "channel:33600000001@s.whatsapp.net", effect: "tell").from == "that chat")
}

/// A matter is held against its people, its project and its sources' channels; a chat against its channel, its network
/// and its person; a person's merged page against that person and each merged chat (scopes `subjectOfMatter` reads).
@Test func aMatterAndAChatNameTheScopesLifeHoldsThemAgainst() throws {
    let matter = try JSONDecoder.wire.decode(Matter.self, from: Data(try wireText("life/read_matter.json").utf8))
    let held = matter.instructionSubject
    #expect(held.own == ["matter:\(matter.row.id)"])
    #expect(held.reaching.contains("person:gran") && held.reaching.contains("person:partner"))
    #expect(!held.reaching.contains { $0.hasPrefix("person:person:") })
    #expect(Set(matter.row.parties.map(\.ref)).isSubset(of: held.reaching))

    func chat(_ file: String) throws -> ChatPageChat {
        struct Page: Decodable { let chat: ChatPageChat }
        return try JSONDecoder.wire.decode(Page.self, from: Data(try wireText(file).utf8)).chat
    }
    let one = try #require(try chat("life/read_messaging_chat_page.json").instructionSubject)
    #expect(one.own == ["channel:33600000001@s.whatsapp.net"])
    #expect(one.reaching == ["channel:whatsapp", "person:ben"])
    let merged = try #require(try chat("life/read_messaging_chat_page_person.json").instructionSubject)
    #expect(merged.own == ["person:ben"] && merged.reaching.contains("channel:telegram"))
}

/// An instruction line as `read_instructions` gives one.
private func line(id: String, scope: String, effect: String) throws -> Instruction {
    let json =
        #"{"id":"\#(id)","scope":"\#(scope)","label":"x","effect":"\#(effect)","text":"t","said":"t","at":"2026-11-18T10:00:00Z"}"#
    return try JSONDecoder.wire.decode(Instruction.self, from: Data(json.utf8))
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

/// #2921: `DesignChange.resetAll` encodes the single batch reset command.
@Test func designResetAllIsOneUndo() throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let text = String(decoding: try encoder.encode(DesignChange.resetAll), as: UTF8.self)
    #expect(text == #"{"kind":"resetAll"}"#)
}
