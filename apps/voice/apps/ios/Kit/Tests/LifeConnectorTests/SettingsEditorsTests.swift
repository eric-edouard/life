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
    func page(_ key: String, _ value: SettingValue) throws -> Setting {
        let json = String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
        return try JSONDecoder().decode(
            Setting.self,
            from: Data(
                #"{"key":"\#(key)","label":"Page","section":"general","control":{"kind":"page"},"value":\#(json),"default":null,"isChanged":true,"rules":[]}"#
                    .utf8))
    }
    func payment(_ name: String, currency: String, payer: String? = nil) -> SettingValue {
        var parts: [String: SettingValue] = [
            "app": .record(["name": .string(name), "url": .string("https://app.example.test")]),
            "currency": .string(currency),
        ]
        if let payer { parts["payer"] = .string(payer) }
        return .record(parts)
    }
    let first = payment("Card app", currency: "USD", payer: "person:someone")
    let second = payment("Bank app", currency: "EUR")
    let list = try page("payments.payWith", .list([first, second]))
    #expect(!list.needsConfirm(to: .list([payment("Card app", currency: "EUR", payer: "person:someone"), second])))
    #expect(!list.needsConfirm(to: .list([second, first])))
    #expect(list.needsConfirm(to: .list([first])))
    #expect(list.destructiveChange(to: .list([])) == .reset)
    #expect(list.needsConfirm(to: .list([payment("Card app", currency: "USD"), second])))
    #expect(!list.needsConfirm(to: .list([first, second, payment("Wallet app", currency: "GBP")])))

    let runtime = try page(
        "desk.runtimes", .record(["codex": .record(["model": .string("model-a"), "effort": .string("low")])]))
    #expect(
        runtime.destructiveChange(to: .record(["codex": .record(["model": .string("model-a")])]))
            == .remove("codex.effort"))
    #expect(
        !runtime.needsConfirm(to: .record(["codex": .record(["model": .string("model-b"), "effort": .string("low")])])))
    #expect(runtime.destructiveChange(to: .record([:])) == .reset)
    let seat = try page(
        "desk.t3Seat",
        .record([
            "provider": .string("codex"), "model": .string("model-a"), "options": .record(["effort": .string("low")]),
        ]))
    #expect(
        seat.destructiveChange(to: .record(["provider": .string("codex"), "model": .string("model-a")]))
            == .remove("options"))
    let map = try page("deviceNames", .record(["a": .string("Phone"), "b": .string("Tablet")]))
    #expect(map.destructiveChange(to: .record(["a": .string("Phone")])) == .remove("b"))
    #expect(map.destructiveChange(to: .record([:])) == .reset)
}

/// Regression case: settings-visibility-needs.
@Test func settingVisibilityUsesNeedsMetadata() throws {
    let view = try SettingsView.parsed(wireText("life/read_settings.json"))
    let light = try #require(view.setting("phone.pendantLight"))
    let transcription = try #require(view.setting("transcription"))
    #expect(!light.isVisible(hasPendant: false, isOmi: false))
    #expect(!light.isVisible(hasPendant: true, isOmi: true))
    #expect(light.isVisible(hasPendant: true, isOmi: false))
    #expect(!transcription.isVisible(hasPendant: false, isOmi: false))
    #expect(transcription.isVisible(hasPendant: true, isOmi: true))
    #expect(view.setting("engine")?.isVisible(hasPendant: false, isOmi: true) == true)
}
