import Foundation
import Testing

@testable import LifeConnector

/// Regression case `structured-settings-editors`: the server's real descriptors decode and seed composite drafts.
@Test func structuredSettingsEditors() throws {
    let view = try SettingsView.parsed(wireText("life/read_settings.json"))
    for key in [
        "mail", "todoList", "appointmentsCalendar", "pastCalendar", "payments.payWith", "deviceNames",
        "desk.roleRuntimes", "desk.runtimes", "desk.claudeLogin", "personal.histories", "desk.t3Seat", "desk.lifeWork",
    ] {
        let setting = try #require(view.setting(key))
        #expect(setting.control == .page)
        #expect(setting.editor != nil)
    }
    let mail = try #require(view.setting("mail")?.editor)
    #expect(mail.emptyValue == .record(["from": .string(""), "to": .string("")]))
    let todo = try #require(view.setting("todoList")?.editor)
    guard case .union(let variants) = todo else { Issue.record("Expected backend variants"); return }
    #expect(variants.count == 2)
    #expect(variants.map(\.variantLabel) == ["Reminders", "Google"])
    #expect(variants[0].acceptsVariant(.record(["backend": .string("reminders")])))
    #expect(
        !variants[0].acceptsVariant(.record(["backend": .string("google"), "account": .string("test@example.com")])))
    #expect(variants[1].emptyValue == .record(["backend": .string("google"), "account": .string("")]))
    #expect(view.setting("deviceNames")?.editor?.emptyValue == .record([:]))
    #expect(view.setting("payments.payWith")?.editor?.emptyValue == .list([]))
}

/// Regression case `settings-unknown-voice`: an unreachable voice switch has no inferred Off or Reset state.
@Test func settingsUnknownVoice() throws {
    let view = try SettingsView.parsed(wireText("life/read_settings.json"))
    let setting = try #require(view.setting("transcription"))
    #expect(setting.value == .null && setting.isUnavailable && !setting.differs(setting.value))
    let days = try #require(view.setting("preferences.askWithinDays"))
    #expect(!days.isUnavailable)
    #expect(days.differs(.number(17)))
}

@Test func settingsGoalEditKeepsNumberAndText() throws {
    let data = try JSONEncoder().encode(DirectoryEntryChange.editGoal(number: 2, text: "Learn to swim"))
    let json = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(json["kind"] as? String == "goal" && json["action"] as? String == "edit")
    #expect(json["number"] as? Int == 2 && json["text"] as? String == "Learn to swim")
}

@Test func settingsRemovingSpendingCapConfirms() throws {
    let setting = try JSONDecoder().decode(
        Setting.self,
        from: Data(
            #"{"key":"budget.monthlyUsd","label":"Monthly cap","section":"ai","control":{"kind":"number"},"value":25,"default":null,"isChanged":true,"rules":["disable"]}"#
                .utf8))
    #expect(setting.destructiveChange(to: .null) == .removeCap)
    #expect(setting.needsConfirm(to: .null))
    #expect(!setting.needsConfirm(to: .number(40)))
}

/// Regression case: settings-destructive-instruction-effects.
@Test func instructionsConfirmEffectsThatCloseOpenMatters() {
    for effect in [nil, "out", "suppress", "do", "watch", "quiet"] as [String?] {
        let request = InstructionRequest(
            scope: "all", text: "A rule", said: "A rule", effect: effect,
            until: nil, replaces: nil)
        #expect(request.closesOpenMatters == (effect == "out" || effect == "suppress"))
        let ended = InstructionRequest(
            scope: "all", text: "A rule", said: "A rule", effect: effect,
            until: .now, replaces: "rule_1")
        #expect(!ended.closesOpenMatters)
    }
}

/// Regression case: settings-page-removals-confirm.
@Test func structuredPageRemovalsConfirm() throws {
    let list = try JSONDecoder().decode(
        Setting.self,
        from: Data(
            #"{"key":"payments.payWith","label":"Pay with","section":"general","control":{"kind":"page"},"value":["card","cash"],"default":null,"isChanged":true,"rules":[]}"#
                .utf8))
    #expect(list.destructiveChange(to: .list([.string("card")])) == .remove("cash"))
    #expect(list.destructiveChange(to: .list([])) == .reset)
    #expect(list.destructiveChange(to: .list([.string("card"), .string("cash"), .string("transfer")])) == nil)
    let map = try JSONDecoder().decode(
        Setting.self,
        from: Data(
            #"{"key":"deviceNames","label":"Device names","section":"general","control":{"kind":"page"},"value":{"a":"Phone","b":"Tablet"},"default":null,"isChanged":true,"rules":[]}"#
                .utf8))
    #expect(map.destructiveChange(to: .record(["a": .string("Phone")])) == .remove("b"))
    #expect(map.destructiveChange(to: .record([:])) == .reset)
    #expect(map.destructiveChange(to: .record(["a": .string("New phone"), "b": .string("Tablet")])) == nil)
}
