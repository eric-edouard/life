import Foundation
import Testing

@testable import LifeConnector

/// The Settings screen draws only what `read_settings` says (the design data, made from Life's definitions) and the
/// Instructions page only what `read_instructions` says (written by Life's own test).
@Test func settingsDecodeEveryControlAndSectionFromTheRead() throws {
    // Life's own read (its test writes it) and the simulator's, made from it with values changed.
    for text in [try wireText("life/read_settings.json"), try designText("read_settings")] {
        let read = try SettingsView.parsed(text)
        #expect(!read.settings.isEmpty)
        #expect(read.settings.allSatisfy { $0.control != .unknown })
        #expect(read.settings.allSatisfy { s in read.sections.contains { $0.id == s.section } })
        #expect(read.holdsPhoneSettings)
    }
    let view = try SettingsView.parsed(designText("read_settings"))
    // A number says its unit: after it, or before it when Life says so.
    let days = try #require(view.setting("preferences.askWithinDays"))
    #expect(days.words(days.value) == "5 days")
    let usd = try #require(view.settings.first { $0.unit?.isBefore == true })
    #expect(usd.words(.number(40)) == "\(usd.unit?.word ?? "")40")
    // A changed pill says its choice's label, not its stored value; a switch On or Off; not set, nothing.
    let pill = try #require(view.settings.first { $0.control == .pills && $0.isChanged })
    #expect(pill.words(pill.value) == pill.choices?.first { $0.value == pill.value }?.label)
    #expect(Setting.words(.bool(true)) == "On")
    #expect(Setting.words(.null) == nil)
    #expect(Setting.words(.list([.string("a"), .string("b")])) == "a, b")
}

@Test func theIPhoneShowsNoAndroidSettingAndTheRootShortWords() throws {
    let view = try SettingsView.parsed(designText("read_settings"))
    #expect(view.setting("phone.androidSyncOn") == nil)
    // At most two values per section, never typed words (an address), a date or a page.
    for section in view.sections {
        let line = view.summary(of: section.id)
        #expect(line.components(separatedBy: " · ").count <= 2)
        #expect(!line.contains("@") && !line.contains("://"))
    }
    // A list says its count with its unit, never its items.
    let list = try JSONDecoder().decode(
        Setting.self,
        from: Data(
            #"{"key":"k","label":"L","section":"s","control":{"kind":"list"},"unit":{"word":"words","isBefore":false},"default":null,"value":["a","b","c"],"isChanged":true,"rules":[],"info":{"title":"t","what":"w","effect":"e","default":"d"}}"#
                .utf8))
    #expect(list.short == "3 words")
}

@Test func aChangeNeedsHisConfirmWhenItsRulesSaySo() throws {
    let view = try SettingsView.parsed(designText("read_settings"))
    let confirm = try #require(view.settings.first { $0.rules.contains(.confirm) })
    #expect(confirm.needsConfirm(to: .null) == true)
    let leaves = try #require(
        view.settings.first { s in
            if case .multi = s.control { s.rules.contains(.leaves) && !s.value.items.isEmpty } else { false }
        })
    // Narrowing what leaves the Mac needs no confirm; widening it does.
    #expect(leaves.needsConfirm(to: .list(Array(leaves.value.items.dropLast()))) == false)
    #expect(leaves.needsConfirm(to: .list(leaves.value.items + [.string("photos")])) == true)
    let plain = try #require(view.settings.first { $0.rules.isEmpty })
    #expect(plain.needsConfirm(to: .number(9)) == false)
    // A reset reads as its default, as the gate does: back to a wider default asks; a live default's reset always asks.
    let setting = { (json: String) in try JSONDecoder().decode(Setting.self, from: Data(json.utf8)) }
    let head = #"{"key":"k","label":"L","section":"s","control":{"kind":"switch"},"isChanged":true,"rules":["leaves"]"#
    #expect(try setting(head + #","default":true,"value":false}"#).needsConfirm(to: .null) == true)
    #expect(try setting(head + #","default":false,"value":true}"#).needsConfirm(to: .null) == false)
    #expect(try setting(head + #","default":null,"value":"a","hasLiveDefault":true}"#).needsConfirm(to: .null) == true)
}

@Test func aChangeEncodesItsValueAsJSONAndConfirmedOnlyWhenTapped() throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    let text = { (r: SettingChangeRequest) in String(decoding: try encoder.encode(r), as: UTF8.self) }
    #expect(
        try text(SettingChangeRequest(key: "a.b", value: .number(3), confirmed: false))
            == #"{"changes":[{"key":"a.b","value":3}]}"#)
    #expect(
        try text(SettingChangeRequest(key: "a", value: .null, confirmed: true))
            == #"{"changes":[{"key":"a","value":null}],"confirmed":true}"#)
}

@Test func instructionsDecodeGroupsOverridesHistoryAndEffects() throws {
    let view = try InstructionsView.parsed(wireText("life/read_instructions.json"))
    #expect(view.groups.map(\.kind) == ["all", "person"])
    let all = try #require(view.groups.first?.lines.first)
    #expect(all.isAll && all.deciding == true)
    #expect(all.overriddenFor?.first?.name == "Test Ana")
    #expect(view.history?.first?.replacedBy != nil)
    #expect(view.effects?.contains { $0.effect == "prepare" } == true)
    #expect(view.line(all.id) == all)
}

/// His two defaults draw as pills on their section, the default not set; a pick replaces his line, the default ends it.
@Test func hisDefaultsDrawAsPillsAndAPickReplacesOrEndsTheLine() throws {
    let view = try InstructionsView.parsed(wireText("life/read_instructions.json"))
    let rows = try #require(view.defaults)
    #expect(rows.map(\.family) == ["mode", "loudness"])
    #expect(rows.allSatisfy { row in row.choices.filter { $0.effect == nil }.count == 1 })
    let loudness = try #require(rows.last)
    let setting = loudness.setting
    #expect(setting.control == .pills && setting.default == .null)
    #expect(setting.words(.null) == loudness.choices.first { $0.effect == nil }?.label)
    let now = Date(timeIntervalSince1970: 0)
    let other = try #require(loudness.choices.first { $0.effect != nil && $0.effect != loudness.effect })
    let pick = try #require(loudness.pick(.string(other.effect ?? ""), now: now))
    #expect(pick.effect == other.effect && pick.replaces == loudness.line && pick.until == nil && pick.scope == "all")
    if loudness.line != nil {
        let normal = try #require(loudness.pick(.null, now: now))
        #expect(normal.effect == loudness.effect && normal.replaces == loudness.line && normal.until != nil)
    }
}

/// The phone carries out its own settings from the read; one the read lacks or has no value for keeps the phone's.
@Test func thePhonesOwnSettingsAreReadByTheirKeysAndAMissingOneIsNil() throws {
    let phone = try SettingsView.parsed(designText("read_settings")).phone
    #expect(
        phone
            == PhoneSettingValues(
                appearance: .dark, messagingRows: .person, pendantLight: 35, pendantBatteryWarning: 20,
                pendantStorageWarning: 80, hasNoPendant: false))
    let older = try SettingsView.parsed(#"{"sections":[],"settings":[]}"#)
    #expect(!older.holdsPhoneSettings)
    #expect(older.phone == PhoneSettingValues())
}

/// His picks made on the phone go up to Life: once, only where Life still has its default; after, any that differs.
/// A value Life doesn't offer (the light Off, from an older build) never goes.
@Test func thePhonesOwnPicksGoUpOnlyWhereLifeDiffersAndOffersThem() throws {
    let view = try SettingsView.parsed(designText("read_settings"))
    let local = PhoneSettingValues(
        appearance: .light, messagingRows: .chat, pendantLight: 100, pendantBatteryWarning: 30,
        pendantStorageWarning: 80, hasNoPendant: true)
    #expect(
        view.phoneChanges(to: local, onlyUnset: true) == [
            .init(key: "phone.pendantBatteryWarning", value: .number(30)),
            .init(key: "phone.noPendant", value: .bool(true)),
        ])
    #expect(
        view.phoneChanges(to: local, onlyUnset: false).map(\.key) == [
            "phone.appearance", "phone.messagingRows", "phone.pendantLight", "phone.pendantBatteryWarning",
            "phone.noPendant",
        ])
    let off = PhoneSettingValues(pendantLight: 0)
    #expect(view.phoneChanges(to: off, onlyUnset: false).isEmpty)
}

/// A phone that moved its older picks still sends up, once, its pick for a key Life holds later ("Show chats by"),
/// while Life still has its default; the keys it moved already never go up again that way.
@Test func aKeyLifeHoldsLaterTakesThePhonesPickOnce() throws {
    let unset = try designText("read_settings")
        .replacing(
            #""isChanged": true,\#n      "key": "phone.messagingRows""#,
            with: #""isChanged": false,\#n      "key": "phone.messagingRows""#
        )
        .replacing(
            #""section": "messaging",\#n      "value": "person""#,
            with: #""section": "messaging",\#n      "value": "chat""#)
    let view = try SettingsView.parsed(unset)
    #expect(view.phone.messagingRows == .chat)
    let local = PhoneSettingValues(
        appearance: .light, messagingRows: .person, pendantLight: 100, pendantBatteryWarning: 30,
        pendantStorageWarning: 80, hasNoPendant: true)
    #expect(
        view.phoneChanges(to: local.only(["phone.messagingRows"]), onlyUnset: true) == [
            .init(key: "phone.messagingRows", value: .string("person"))
        ])
}
