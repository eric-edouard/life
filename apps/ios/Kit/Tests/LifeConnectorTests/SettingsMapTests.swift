import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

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
    // Android's own sync is never sent to the iPhone's screen.
    let shown = definitions.filter { $0.key != "phone.androidSyncOn" }
    let view = try view(shown.map { ($0.key, $0.section, "true") })
    let more = SettingsArea.allCases.flatMap { SettingsMap.groups(of: $0, in: view.settings) }
    let developer = SettingsMap.groups(of: nil, in: view.settings)
    let rows = (more + developer).flatMap(\.entries).flatMap(\.keys)
    #expect(Set(rows).count == rows.count, "a setting is listed twice")
    for setting in view.settings {
        #expect(SettingsMap.place(of: setting.key, in: view) != nil, "\(setting.key) opens nowhere")
        switch SettingsMap.home(of: setting.key, in: setting.section) {
        case .page: break
        case .more, .developer: #expect(rows.contains(setting.key), "\(setting.key) is on no page")
        case .section(let id, let area):
            #expect(area.sections.contains(id), "\(setting.key)'s section \(id) is on no area")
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
}

@Test func aLinkToASectionOrAnAreaStillOpensItsPage() throws {
    let view = try view([])
    #expect(SettingsMap.place(of: "notifications", in: view)?.path == [.area(.interruptions)])
    #expect(SettingsMap.place(of: "payments", in: view)?.path == [.area(.automation), .more(.automation)])
    #expect(SettingsMap.place(of: "host", in: view)?.path == [.section("host")])
    #expect(SettingsMap.place(of: "pendant", in: view)?.path == [.section("pendant")])
    #expect(SettingsMap.place(of: "ai-usage", in: view)?.path == [.area(.aiUsage)])
    #expect(SettingsMap.place(of: "nothing", in: view) == nil)
    for (raw, page) in [("connection", PhonePage.connection), ("diagnostics", .diagnostics)] {
        #expect(SettingsPlace(raw) == .phone(page))
    }
}

@Test func theFourPartsReadAsOneLevelElseCustomElseUnknown() {
    func state(_ works: Bool?, _ asked: Bool?, _ drafts: Bool?, _ adds: Bool?, app: Bool = true) -> Automation.State {
        Automation(works: works, onlyWhenAsked: asked, drafts: drafts, addsTodos: adds, hasTodoApp: app).state
    }
    #expect(state(true, true, false, false) == .level(.whenAsked))
    #expect(state(true, false, true, false) == .level(.asksFirst))
    #expect(state(true, false, true, true) == .level(.smallTasks))
    #expect(state(true, true, true, true) == .custom)
    #expect(state(false, false, true, false) == .custom)
    #expect(state(true, nil, true, false) == .unknown)
    // Without a to-do app New to-dos can't be on, whatever is stored.
    #expect(state(true, false, true, nil, app: false) == .level(.asksFirst))
    #expect(
        Automation(works: true, onlyWhenAsked: true, drafts: true, addsTodos: true).sentence
            == "Works only when asked, drafts replies, adds to-dos.")
    #expect(Automation(works: nil, onlyWhenAsked: true, drafts: true, addsTodos: true).examples.isEmpty)
}

@Test func aLevelWritesOnlyThePartsThatDifferAndUndoGivesThemBack() throws {
    let parts = [
        ("agentService", "agents", "true"), ("agentService.requestedWorkSince", "agents", "true"),
        ("messaging.agentReplies", "messaging", "false"), ("autoAdd", "todosAndCalendar", "false"),
    ]
    let now = try view(parts + [("todoList", "todosAndCalendar", #"{"backend":"reminders"}"#)])
    let changes = now.changes(to: .smallTasks)
    #expect(changes.map(\.key) == ["agentService.requestedWorkSince", "messaging.agentReplies", "autoAdd"])
    #expect(now.undoing(changes).map(\.value) == [.bool(true), .bool(false), .bool(false)])
    #expect(now.changes(to: .whenAsked).isEmpty)
    let noApp = try view(parts + [("todoList", "todosAndCalendar", "null")])
    #expect(!noApp.changes(to: .smallTasks).map(\.key).contains("autoAdd"))
    let unknown = try view(Array(parts.dropFirst()))
    #expect(unknown.changes(to: .asksFirst).isEmpty)
}

@Test func aSettingIsFoundByItsOldNames() throws {
    let view = try view([("autoAdd", "todosAndCalendar", "false")])
    let setting = try #require(view.setting("autoAdd"))
    #expect(setting.label == "New to-dos")
    #expect(setting.matches("to-dos i mention"))
    #expect(setting.matches("autoadd"))
}
