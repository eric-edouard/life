@testable import LifeWire
import Foundation
import Testing
import Wire

/// `read_settings`' parts beside its settings: Mac steps by section with their shared words, a setting's own step,
/// paired apps and his profile; a read narrowed past them has none.
@Test func settingsDecodeMacStepsPairedAppsAndProfile() throws {
    let view = try SettingsView.parsed(wireText("life/read_settings.json"))
    let words = try #require(view.macStepWords)
    #expect(!words.button.isEmpty && words.word(.needed) != nil && words.word(.broken) != nil)
    #expect(!view.macSteps.isEmpty && view.macSteps.allSatisfy { $0.status != .unknown })
    let host = view.macSteps(in: "host")
    #expect(host.contains { $0.status == .broken })
    #expect(view.needsMac("host"))
    #expect(
        view.hostPower
            == .init(
                state: "on", isHeld: true, isOnBattery: false, battery: 80, isPluggedInOnly: nil, hasBattery: nil))
    #expect(view.macSteps(in: "messaging").contains { $0.status.needsHim })
    #expect(!view.needsMac("messaging"))
    #expect(!view.needsMac("general"))
    let profile = try #require(view.profile)
    #expect(profile.goals.first?.number == 1 && profile.called != nil)
    #expect(view.pairedApps.isEmpty)

    let narrowed = try SettingsView.parsed(#"{"sections":[],"settings":[]}"#)
    #expect(
        narrowed.macSteps.isEmpty && narrowed.macStepWords == nil && narrowed.profile == nil
            && narrowed.pairedApps.isEmpty)
}

/// A step whose status Life left out reads as no status, never needing him; a waiting one needs nothing either.
@Test func aMacStepWithNoStatusOrWaitingNeedsNothingOfHim() throws {
    let view = try SettingsView.parsed(
        #"""
        {"sections":[],"settings":[],"macSteps":[{"id":"a","label":"A","section":"ai","canOpen":false},
        {"id":"b","label":"B","section":"ai","status":"waiting","canOpen":false}],
        "pairedApps":[{"client":"c1","name":"Phone","isPhone":true},{"client":"c2","name":"Agent service","agent":"agt_1","isPhone":false}]}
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
    #expect(removed["goalsShown"] as? [String] == ["Run"])
    let reordered = try json(.reorderGoals([2, 1], goalsShown: ["Rest", "Run"], said: "Move"))
    #expect(reordered["order"] as? [Int] == [2, 1] && reordered["goalsShown"] as? [String] == ["Rest", "Run"])
    #expect(try json(.called("Sam"))["called"] as? String == "Sam")
    #expect(try json(.mayKeep("Not health"))["kind"] as? String == "may_keep")
}

/// #2829: ending a line sends "now", for Life's clock; a day he picked goes as its instant.
@Test func anEndedLineEndsOnLifesClock() throws {
    let ended = InstructionRequest(
        scope: "all", about: nil, text: "t", said: "t", effect: nil, until: .now, replaces: "i1")
    #expect(ended.until == "now")
    #expect(Instruction.isGlobalScope(" Everything "))
    #expect(Instruction.isGlobalScope("ALL"))
    #expect(!Instruction.isGlobalScope("All deliveries"))
    let cleared = InstructionRequest(
        scope: "all", about: "all", text: "t", said: "t", effect: "none", until: nil, replaces: "i1")
    #expect(cleared.effect == "none" && cleared.about == nil)
    let day = Date(timeIntervalSince1970: 0)
    #expect(
        InstructionRequest(scope: "all", about: nil, text: "t", said: "t", effect: nil, until: .at(day), replaces: nil)
            .until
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

/// How Life handles a matter or chat: its own lines, then the broader lines still deciding that reach it, never the
/// general ones, which would repeat on every page.
@Test func howLifeHandlesASubjectListsItsOwnLinesThenTheBroaderOnes() throws {
    let view = try InstructionsView.parsed(wireText("life/read_instructions.json"))
    let person = try #require(view.groups.flatMap(\.lines).first { !$0.isAll })
    let chat = view.handling(own: ["channel:k1"], reaching: [person.subject])
    #expect(chat.own.isEmpty)
    #expect(chat.broader == [person])
    #expect(view.groups.flatMap(\.lines).contains { $0.isAll })
    #expect(view.handling(own: [person.subject], reaching: []).own == [person])
}

/// A line of his words alone (no code effect) reaches everything: its scope is words a model reads, never a key.
@Test func aLineOfWordsAloneReachesEverythingAndReadsAsItsScope() throws {
    let json =
        #"{"id":"i9","scope":"the shop's supplier orders","label":"x","text":"Draft, never send","said":"t","at":"2026-11-18T10:00:00Z"}"#
    let words = try JSONDecoder.wire.decode(Instruction.self, from: Data(json.utf8))
    #expect(words.isAll && words.subject == "all" && words.from == "the shop's supplier orders")
}

/// A rule added on someone's page carries no effect: it is still theirs, by the page it was added on.
@Test func aRuleAddedOnAPageIsAboutThatPage() throws {
    let json =
        #"{"id":"i9","scope":"person:test-ana","label":"x","text":"Write in French","said":"t","at":"2026-11-18T10:00:00Z"}"#
    let words = try JSONDecoder.wire.decode(Instruction.self, from: Data(json.utf8))
    #expect(words.subject == "person:test-ana" && !words.isAll)
}

/// "Applies now" is said only of a control in force and "Ended" only past its end; words alone say neither.
@Test func aLineSaysItAppliesOnlyWhereLifeKnows() throws {
    func standing(_ more: String) throws -> String? {
        let json =
            #"{"id":"i9","scope":"all","label":"x","text":"t","said":"t","at":"2026-11-18T10:00:00Z"\#(more)}"#
        return try JSONDecoder.wire.decode(Instruction.self, from: Data(json.utf8))
            .standing(at: Date(timeIntervalSince1970: 1_800_000_000))
    }
    #expect(try standing(#","understood":"Quiet from goblin until castle.""#) == nil)
    #expect(try standing(#","about":"all","effect":"quiet","deciding":true"#) == "Applies now")
    #expect(try standing(#","about":"all","effect":"quiet","deciding":false"#) == nil)
    #expect(try standing(#","about":"all","effect":"quiet""#) == nil)
    let ended = Date(timeIntervalSince1970: 1_795_082_400).formatted(.dateTime.day().month())
    #expect(try standing(#","until":"2026-11-19T10:00:00Z""#) == "Ended \(ended)")
}

/// 26 Dec 2026: "remove that preference" amended a rule, and its sheet offered those words to edit as if they were the
/// rule. They are told apart from it, and only where they differ.
@Test func wordsThatAmendedALineNeverStandInForIt() throws {
    func said(_ words: String) throws -> String? {
        let json =
            #"{"id":"i9","scope":"all","label":"x","text":"Open a fresh thread","said":"\#(words)","at":"2026-11-18T10:00:00Z"}"#
        return try JSONDecoder.wire.decode(Instruction.self, from: Data(json.utf8)).saidOtherwise
    }
    #expect(try said("Can you remove that preference?") == "Can you remove that preference?")
    #expect(try said("Open a fresh thread") == nil)
    #expect(try said("") == nil)
}

/// A broader line says where it comes from: Everything, its scope's name, a network by name, else "that chat".
@Test func aBroaderLineNamesWhereItComesFrom() throws {
    #expect(try line(id: "a", scope: "all", effect: "quiet").from == "Everything")
    #expect(try line(id: "b", scope: "channel:whatsapp", effect: "quiet").from == "WhatsApp")
    #expect(try line(id: "c", scope: "channel:33600000001@s.whatsapp.net", effect: "quiet").from == "that chat")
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
        #"{"id":"\#(id)","scope":"\#(scope)","about":"\#(scope)","label":"x","effect":"\#(effect)","text":"t","said":"t","at":"2026-11-18T10:00:00Z"}"#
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

@Test func restoringAPreferenceReplacesTheLatestRevisionAndKeepsItsControl() throws {
    let view = try InstructionsView.parsed(wireText("life/read_instructions.json"))
    let prior = try #require(view.history?.first)
    let request = try #require(prior.restoration(at: Date(timeIntervalSince1970: 0)))
    #expect(request.restore == prior.id)
    #expect(request.replaces == view.groups.last?.lines.first?.id)
    #expect(request.scope == prior.scope && request.effect == prior.effect && request.about == prior.about)
    #expect(request.text == prior.text && request.via == "tap")
    #expect(view.groups.first?.lines.first?.restoration(at: Date(timeIntervalSince1970: 0)) == nil)
}
