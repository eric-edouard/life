@testable import LifeThreadState
import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation
@testable import LifeSettingsMeta

/// The server's own list of settings, as rows: what the map must place.
private struct SettingDefinition: Decodable {
    let key: String
    let section: String

    static func all() throws -> [SettingDefinition] {
        var root = URL(filePath: #filePath)
        for _ in 0..<5 { root.deleteLastPathComponent() }
        let rows = root.appending(path: "server/src/wire/settings/setting-rows.json")
        return try JSONDecoder().decode([SettingDefinition].self, from: Data(contentsOf: rows))
    }
}

private func view(_ settings: [(key: String, section: String, value: String)]) throws -> SettingsView {
    let sections = [
        "general", "notifications", "messaging", "appearance", "todosAndCalendar", "payments", "pendant", "sources",
        "ai", "agents", "profile", "devicesAndPairing", "host", "developer", "somethingNew",
    ].map { #"{"id":"\#($0)","title":"\#($0)"}"# }
    let rows = settings.map {
        #"{"key":"\#($0.key)","label":"\#($0.key)","section":"\#($0.section)","value":\#($0.value),"isChanged":true}"#
    }
    let json =
        #"{"sections":[\#(sections.joined(separator: ","))],"settings":[\#(rows.joined(separator: ","))]}"#
    return try JSONDecoder.json().decode(SettingsView.self, from: Data(json.utf8))
}

@Test func everySettingOfLifeHasAPlaceAndIsDrawnThere() throws {
    let definitions = try SettingDefinition.all()
    #expect(definitions.count > 80)
    // Android's own sync is never sent to the iPhone's screen, and how chats are grouped is picked in the chat list.
    let shown = definitions.filter { !["phone.androidSyncOn", "phone.messagingRows"].contains($0.key) }
    let view = try view(shown.map { ($0.key, $0.section, "true") })
    let more = SettingsArea.allCases.flatMap { SettingsMap.groups(of: $0, in: view.settings) }
    let developer = SettingsMap.groups(of: nil, in: view.settings)
    let rows = (more + developer).flatMap(\.entries).flatMap(\.keys)
    #expect(Set(rows).count == rows.count, "a setting is listed twice")
    for setting in view.settings {
        let place = SettingsMap.place(of: setting.key, in: view)
        #expect(place != nil, "\(setting.key) opens nowhere")
        // More is only ever under the setting he asked for, never where he is left.
        if case .more = place?.path.last { #expect(place?.setting == setting.key) }
        switch SettingsMap.home(of: setting.key, in: setting.section) {
        case .page: break
        case .privacy(let part):
            let listed = SettingsMap.groups(of: part, in: view.settings).flatMap(\.entries).flatMap(\.keys)
            #expect(listed.contains(setting.key) != SettingsMap.isInPlace(setting.key), "\(setting.key) is on no page")
        case .more, .developer: #expect(rows.contains(setting.key), "\(setting.key) is on no page")
        case .section(let id): Issue.record("\(setting.key)'s section \(id) is on no area")
        }
    }
    // The map names nothing Life no longer has.
    let known = Set(definitions.map(\.key))
    #expect(rows.allSatisfy(known.contains))
    #expect(known.contains(SettingsMap.interruptionLevel))
}

@Test func aSettingTheMapDoesNotKnowIsUnderMoreOfItsSectionsArea() throws {
    let view = try view([("brandNew", "notifications", "true"), ("newer", "somethingNew", "1")])
    #expect(SettingsMap.place(of: "brandNew", in: view)?.path == [.area(.interruptions), .more(.interruptions)])
    #expect(SettingsMap.place(of: "brandNew", in: view)?.setting == "brandNew")
    #expect(SettingsMap.groups(of: .interruptions, in: view.settings).last?.entries.first?.keys == ["brandNew"])
    #expect(SettingsMap.place(of: "newer", in: view)?.path == [.section("somethingNew")])
    #expect(SettingsMap.newSections(in: view).map(\.id) == ["somethingNew"])
}

@Test func aPluginsSettingOpensOverItsPlugin() throws {
    let keys = ["plugin.made-up._chats", "plugin.made-up.voice"]
    let view = try view(keys.map { ($0, "plugins", "null") })
    for key in keys {
        #expect(
            SettingsMap.place(of: key, in: view)
                == SettingsMap.Place(path: [.plugins, .plugin("made-up")], setting: key))
    }
    #expect(SettingsMap.pluginID(of: "phone.appearance") == nil)
}

@Test func everyLiveVoiceSettingOpensItsOnePage() throws {
    let keys = try SettingDefinition.all().map(\.key).filter(SettingsMap.isLiveVoice)
    #expect(keys.count == 9)
    let view = try view(keys.map { ($0, "pendant", "null") })
    for key in keys {
        #expect(SettingsMap.place(of: key, in: view) == SettingsMap.Place(path: [.area(.pendant), .liveVoice]))
    }
}

@Test func aComputerSettingOpensWhereItIsDrawn() throws {
    let view = try view([
        ("host.neverSleep", "host", "true"), ("backup", "host", "true"), ("openAtLogin", "host", "true"),
        ("connector.origin", "devicesAndPairing", "null"), ("brandNew", "host", "true"),
    ])
    #expect(
        SettingsMap.place(of: "host.neverSleep", in: view)
            == SettingsMap.Place(path: [.area(.computer), .computerSleep]))
    #expect(
        SettingsMap.place(of: "connector.origin", in: view)
            == SettingsMap.Place(path: [.area(.computer), .connectionAndSetup, .phone(.connection)]))
    #expect(
        SettingsMap.place(of: "backup", in: view) == SettingsMap.Place(path: [.area(.computer)], setting: "backup"))
    let rows = SettingsMap.groups(of: .computer, in: view.settings).flatMap(\.entries).flatMap(\.keys)
    #expect(rows == ["openAtLogin", "brandNew"])
}

@Test func whatTheComputersScreenGivesHasItsPlaces() throws {
    let view = try view([
        ("host.screenOnPhone", "host", "false"), ("screen.remembersWords", "host", "false"),
        ("screen.excludedApps", "host", "null"),
    ])
    #expect(
        SettingsMap.place(of: "host.screenOnPhone", in: view)
            == SettingsMap.Place(path: [.area(.computer), .connectionAndSetup], setting: "host.screenOnPhone"))
    for key in ["screen.remembersWords", "screen.excludedApps"] {
        #expect(
            SettingsMap.place(of: key, in: view)
                == SettingsMap.Place(path: [.area(.computer), .rememberedScreen]))
    }
    let rows = SettingsMap.groups(of: .computer, in: view.settings).flatMap(\.entries).flatMap(\.keys)
    #expect(rows == ["host.screenOnPhone"], "nothing falls under Other")
}

@Test func aSwitchThatNeedsTheComputersPermissionNamesItsStep() throws {
    let known = Set(try SettingDefinition.all().map(\.key))
    let keys = [SettingsMap.screenOnPhone, "screen.remembersWords"]
    #expect(keys.allSatisfy { known.contains($0) && SettingsMap.setupStep(of: $0) == "computer_screen" })
    #expect(SettingsMap.setupStep(of: "openAtLogin") == nil)
}

@Test func thePendantsLightOpensItsOwnPage() throws {
    let view = try view([(SettingsMap.light, "pendant", "50"), (SettingsMap.lightOff, "pendant", "false")])
    for key in [SettingsMap.light, SettingsMap.lightOff] {
        #expect(SettingsMap.place(of: key, in: view) == SettingsMap.Place(path: [.area(.pendant), .pendantLight]))
    }
}

@Test func theTranscriptionSettingsOpenOnTheirOwnPage() throws {
    let view = try view([("voice.transcriber", "developer", "null"), ("transcription", "pendant", "true")])
    let page: [SettingsPath] = [.area(.pendant), .speechToText]
    #expect(SettingsMap.place(of: "voice.transcriber", in: view) == SettingsMap.Place(path: page, setting: nil))
    #expect(
        SettingsMap.place(of: "transcription", in: view)
            == SettingsMap.Place(path: page, setting: "transcription"))
}

@Test func aLinkToASectionOrAnAreaStillOpensItsPage() throws {
    let view = try view([])
    #expect(SettingsMap.place(of: "notifications", in: view)?.path == [.area(.interruptions)])
    #expect(SettingsMap.place(of: "payments", in: view)?.path == [.area(.automation), .more(.automation)])
    #expect(SettingsMap.place(of: "host", in: view)?.path == [.area(.computer)])
    #expect(
        SettingsMap.place(of: "devicesAndPairing", in: view)?.path
            == [.area(.computer), .connectionAndSetup, .phone(.connection)])
    #expect(SettingsMap.place(of: "pendant", in: view)?.path == [.area(.pendant)])
    #expect(SettingsMap.place(of: "appearance", in: view)?.path == [.area(.phone)])
    #expect(
        SettingsMap.place(of: "messaging", in: view)?.path == [.area(.phone), .more(.phone), .messagingNetworks])
    #expect(SettingsMap.place(of: "ai-usage", in: view)?.path == [.area(.aiUsage)])
    #expect(SettingsMap.place(of: "sources", in: view)?.path == [.area(.privacy), .privacy(.sources)])
    #expect(SettingsMap.place(of: "profile", in: view)?.path == [.area(.privacy), .privacy(.aboutYou)])
    #expect(SettingsMap.place(of: "nothing", in: view) == nil)
    for (raw, page) in [("connection", PhonePage.connection), ("diagnostics", .diagnostics)] {
        #expect(SettingsPlace(raw) == .phone(page))
    }
}

/// The page names Life's agents are given (`wire/settings/settings-links.json`).
private struct LinkNames: Decodable {
    let pages: [String]
    let listed: [String]
}

@Test func everyPageAnAgentCanLinkToOpens() throws {
    var root = URL(filePath: #filePath)
    for _ in 0..<5 { root.deleteLastPathComponent() }
    let names = try JSONDecoder().decode(
        LinkNames.self, from: Data(contentsOf: root.appending(path: "server/src/wire/settings/settings-links.json")))
    #expect(Set(names.pages) == Set(SettingsLinks.pages.keys))
    #expect(Set(names.listed) == Set(SettingsLinks.listed.keys))
    #expect(Set(names.pages).isSuperset(of: PhonePage.allCases.map(\.rawValue)))
    // A page's name never hides a setting.
    #expect(Set(try SettingDefinition.all().map(\.key)).isDisjoint(with: names.pages))
    let view = try view([])
    #expect(
        SettingsMap.place(of: "ai-usage/limits", in: view)?.path == [.area(.aiUsage), .more(.aiUsage), .ai(.limits)])
    #expect(
        SettingsMap.place(of: "automation/agents/writer", in: view)?.path
            == [.area(.automation), .more(.automation), .agents, .agent("writer")])
    #expect(
        SettingsMap.place(of: "privacy/shared-with/maker", in: view)?.path
            == [.area(.privacy), .privacy(.sharedWith("maker"))])
    #expect(SettingsMap.place(of: "automation/agents/", in: view) == nil)
    #expect(
        SettingsMap.place(of: "phone/chat-filters/new", in: view)?.path
            == [.area(.phone), .more(.phone), .chatFilters, .chatFilter(id: nil)])
    // A page opens with no read of the settings; a setting's key waits for one.
    #expect(SettingsMap.place(of: "privacy", in: nil)?.path == [.area(.privacy)])
    #expect(SettingsMap.place(of: "voice.transcriber", in: nil) == nil)
}

@Test func aLinkWaitsForALifeThatAnswersAndOnlyThenIsNowhere() throws {
    let known = try view([("voice.transcriber", "developer", #""a""#)])
    let other = try view([])
    func end(_ raw: String, _ view: SettingsView?, isFresh: Bool) -> SettingsMap.LinkEnd {
        SettingsMap.linkEnd(of: raw, in: view, isFresh: isFresh)
    }
    let place = try #require(SettingsMap.place(of: "voice.transcriber", in: known))
    // The first read failed, or only an older one is kept: neither says the setting is gone.
    #expect(end("voice.transcriber", nil, isFresh: false) == .waits)
    #expect(end("voice.transcriber", other, isFresh: false) == .waits)
    // The next one that lands opens it, and a kept one that has it does at once.
    #expect(end("voice.transcriber", known, isFresh: true) == .opens(place))
    #expect(end("voice.transcriber", known, isFresh: false) == .opens(place))
    // Life answered without it.
    #expect(end("voice.transcriber", other, isFresh: true) == .isNowhere)
    // A page of this app waits for nothing.
    #expect(end("privacy", nil, isFresh: false) == .opens(.init(path: [.area(.privacy)])))
}

@Test func theExampleFollowsTheFourPartsAndIsNeverGuessed() throws {
    func parts(_ on: [Bool?], app: Bool = true) -> AutomationParts? {
        let known = zip(AutomationParts.keys, on).compactMap { key, isOn in isOn.map { (key, $0) } }
        return AutomationParts(Dictionary(uniqueKeysWithValues: known), needsTodoApp: !app)
    }
    let custom = try #require(parts([true, true, true, true]))
    #expect(custom.sentence == "Works only when asked, drafts replies, adds to-dos.")
    #expect(try #require(parts([false, true, false, false])).sentence == "Automatic work is off.")
    let off = try #require(parts([false, true, true, true]))
    #expect(off.sentence == "Automatic work is off.")
    #expect(off.examples.map(\.share) == [0, 0, 0])
    #expect(off.examples.map(\.you) == ["You write it", "You add it", "You do it"])
    // Only when asked, with New to-dos off: the sentence and the picture say the same.
    let asked = try #require(parts([true, true, true, false]))
    #expect(asked.sentence == "Works only when asked, drafts replies, adds no to-dos.")
    #expect(asked.examples[1].you == "You add it")
    #expect(custom.examples.map(\.share) == [0.66, 1, 0])
    #expect(parts([true, nil, true, false]) == nil)
    // Without a to-do app New to-dos can't be on, whatever is stored.
    #expect(try #require(parts([true, false, true, true], app: false)).examples[1].life == "Life suggests it")
    let asks = try #require(parts([true, false, true, false]))
    let small = try #require(parts([true, false, true, true]))
    #expect(asks.changed(to: small) { $0 } == "Changed: autoAdd on.")
    #expect(asks.changed(to: asks) { $0 } == nil)
}

@Test func aSettingIsFoundByItsOldNames() throws {
    let view = try view([("autoAdd", "todosAndCalendar", "false")])
    let setting = try #require(view.setting("autoAdd"))
    #expect(setting.label == "New to-dos")
    let isFound = { (words: String) in
        setting.searchedNames.contains { GlobalSearch.matches($0, tokens: GlobalSearch.tokens(of: words)) }
    }
    #expect(isFound("to-dos i mention"))
    #expect(isFound("autoadd"))
    // From a word's beginning only, as every search.
    #expect(!isFound("entio"))
}

private func overview(memory: String, agents: String) throws -> AIAccountsOverview {
    let accounts = """
        [{"instanceId":"a","driver":"x","label":"Claude","checkedAt":"2026-12-21T22:20:00Z","windows":[
          {"id":"w","kind":"weekly","label":"Week","usedPercent":38},
          {"id":"m","kind":"weekly","label":"Other model","modelIds":["tiny"],"usedPercent":100},
          {"id":"s","kind":"session","label":"Session"}]}]
        """
    let text = """
        {"at":"2026-12-21T22:30:00Z","memory":\(memory),
         "askLife":{"effective":"Claude · big","configured":"","source":"custom","instanceId":"a"},
         "agents":{"effective":"Claude · big","configured":"","instanceId":"\(agents)"},"accounts":\(accounts)}
        """
    return try JSONDecoder.wire.decode(AIAccountsOverview.self, from: Data(text.utf8))
}

private func spent(_ month: Double, left: Double) throws -> ModelSpending {
    func usd(_ amount: Double) -> String { #"{"amount":\#(amount),"currency":"USD"}"# }
    let text = """
        {"openRouter":{"creditLeft":\(usd(left)),
         "agents":{"estimatedListPriceCost":\(usd(0)),"hasCompleteCostData":true,"tokens":0},
         "memoryAndVoice":{"meteredUsageCost":\(usd(month)),"hasCompleteCostData":true}}}
        """
    return try JSONDecoder.wire.decode(ModelSpending.self, from: Data(text.utf8))
}

@Test func eachAccountShowsItsOwnShareAndUnknownIsNeverFull() throws {
    let router = try overview(memory: #"{"provider":"OpenRouter"}"#, agents: "a")
    let shares = AccountShare.of(router, spending: try spent(5, left: 15))
    #expect(shares.map(\.name) == ["OpenRouter", "Claude"])
    #expect(shares.map(\.jobs) == [[.memory], [.askLife, .agents]])
    // A window for a model nobody runs on, and one with no reading, count for nothing.
    #expect(shares.map(\.left) == [0.75, 0.62])
    #expect(AccountShare.line(shares) == "Plenty left")

    #expect(AccountShare.line(AccountShare.of(router, spending: nil)) == "Partly unknown")
    #expect(try AccountShare.line(AccountShare.of(router, spending: spent(5, left: 0))) == "OpenRouter is used up")
    #expect(try AccountShare.line(AccountShare.of(router, spending: spent(19, left: 1))) == "Almost used up")

    let own = try overview(memory: #"{"provider":"Claude","usage":{"usedPercent":90}}"#, agents: "b")
    let apart = AccountShare.of(own, spending: nil)
    #expect(apart.count == 3 && apart[2].left == nil, "an account T3 has no reading of stays unknown")
}

@Test func anotherLevelRelightsOnlyTheCardsLifeCanAnswerFor() throws {
    func card(_ hour: Int, _ levels: String?) -> String {
        """
        {"id":"dec_\(hour)","title":"Card \(hour)","at":"2026-12-21T\(hour):00:00.000Z","result":"pushed"\
        \(levels.map { ",\"atLevels\":\($0)" } ?? "")}
        """
    }
    let cards = [
        card(
            18, #"{"asked":{"result":"silent","isAbout":true},"high":{"result":"held"},"medium":{"result":"pushed"}}"#),
        card(10, #"{"asked":{"result":"pushed"},"high":{"result":"earlier"},"medium":{"result":"silent"}}"#),
        card(12, nil),
    ]
    let day = try JSONDecoder.wire.decode(
        YesterdayNotifications.self,
        from: Data(#"{"day":"2026-12-21","notifications":[\#(cards.joined(separator: ","))]}"#.utf8))
    #expect(YesterdayAtLevel(day, at: level("high"))?.words == "No notifications")
    #expect(YesterdayAtLevel(day, at: level("medium"))?.words == "About 1 notification")
    #expect(YesterdayAtLevel(day, at: level("asked"))?.words == "About 1 notification")
    #expect(YesterdayAtLevel(day, at: level("medium"))?.cards.map(\.isPushed) == [false, true], "oldest first")
    #expect(YesterdayAtLevel(day, at: level("medium"))?.isAsItWas == false, "both really came")
    let same = try JSONDecoder.wire.decode(
        YesterdayNotifications.self,
        from: Data(
            #"{"day":"2026-12-21","notifications":[\#(card(9, #"{"asked":{"result":"silent"},"high":{"result":"pushed"},"medium":{"result":"pushed"}}"#))]}"#
                .utf8))
    #expect(YesterdayAtLevel(same, at: level("high"))?.isAsItWas == true)

    let unanswered = try JSONDecoder.wire.decode(
        YesterdayNotifications.self, from: Data(#"{"day":"2026-12-21","notifications":[\#(card(12, nil))]}"#.utf8))
    #expect(YesterdayAtLevel(unanswered, at: level("high")) == nil)
    #expect(YesterdayAtLevel(day, at: level("a choice this app doesn’t know")) == nil)
}

private func level(_ value: String) -> InterruptionLevel { InterruptionLevel(value: value, title: "") }

@Test func aLevelPromisesDeadlinesOnlyWhereThisAppKnowsIt() {
    #expect(level("high").rest.hasPrefix("Deadlines still reach you"))
    #expect(level("asked").rest.contains("even urgent things and deadlines"))
    #expect(!level("later-added").rest.contains("eadline"))
}
