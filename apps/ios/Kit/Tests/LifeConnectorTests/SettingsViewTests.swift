@testable import LifeWire
import Foundation
import Testing

/// The Settings screen draws only what `read_settings` says (the design data, made from Life's definitions) and the
/// Instructions page only what `read_instructions` says (written by Life's own test).
@Test func settingsDecodeEveryControlAndSectionFromTheRead() throws {
    // Life's own read (its test writes it) and the simulator's, made from it with values changed.
    for text in [try wireText("life/read_settings.json"), try designText("read_settings")] {
        let read = try SettingsView.parsed(text)
        #expect(!read.settings.isEmpty)
        #expect(read.settings.allSatisfy { $0.control != .unknown })
        #expect(read.settings.allSatisfy { s in read.sections.contains { $0.id == s.section } })
        // Where an assistant adds Life, the connector's /mcp on its web address.
        #expect(read.connectorAddress?.path() == "/mcp")
    }
    let view = try SettingsView.parsed(designText("read_settings"))
    // A number says its unit: after it, or before it when Life says so.
    let hours = try #require(view.setting("preferences.cardDeadlineMarginHours"))
    #expect(hours.words(hours.value) == "5 hours")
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
    // How the chat list groups chats is picked in the list: read for the phone, on no Settings row or line.
    let rows = try #require(view.setting("phone.messagingRows"))
    #expect(rows.isChanged && !rows.isVisible(hasPendant: true))
    #expect(!view.summary(of: "messaging").contains("Person"))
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
    #expect(view.effects?.contains { $0.effect == "quiet" } == true)
    #expect(view.effects?.contains { $0.effect == "prepare" } == false)
    #expect(view.line(all.id) == all)
}

/// His default draws as pills on their section, the default not set; a pick replaces his line, the default ends it.
@Test func hisDefaultsDrawAsPillsAndAPickReplacesOrEndsTheLine() throws {
    let view = try InstructionsView.parsed(wireText("life/read_instructions.json"))
    let rows = try #require(view.defaults)
    #expect(rows.map(\.family) == ["loudness"])
    #expect(rows.allSatisfy { row in row.choices.filter { $0.effect == nil }.count == 1 })
    let loudness = try #require(rows.last)
    let setting = loudness.setting
    #expect(setting.control == .pills && setting.default == .null)
    #expect(setting.words(.null) == loudness.choices.first { $0.effect == nil }?.label)
    let other = try #require(loudness.choices.first { $0.effect != nil && $0.effect != loudness.effect })
    let pick = try #require(loudness.pick(.string(other.effect ?? "")))
    #expect(
        pick.effect == other.effect && pick.replaces == loudness.line && pick.until == "never" && pick.scope == "all")
    if loudness.line != nil {
        let normal = try #require(loudness.pick(.null))
        #expect(normal.effect == loudness.effect && normal.replaces == loudness.line && normal.until == "now")
    }
}

/// The phone carries out its own settings from the read; one the read lacks or has no value for keeps the phone's.
@Test func thePhonesOwnSettingsAreReadByTheirKeysAndAMissingOneIsNil() throws {
    let phone = try SettingsView.parsed(designText("read_settings")).phone
    #expect(
        phone
            == PhoneSettingValues(
                appearance: .dark, messagingRows: .person, pendantLight: 35,
                pendantBatteryWarning: 20, pendantStorageWarning: 80, hasNoPendant: false, isHapticsOn: true))
    let none = try SettingsView.parsed(#"{"sections":[],"settings":[]}"#)
    #expect(none.phone == PhoneSettingValues())
    let partial: SettingsView = try SettingsView.parsed(
        #"{"sections":[],"settings":[{"key":"phone.appearance","label":"Theme","section":"appearance","control":{"kind":"pills"},"default":"auto","value":"dark","isChanged":true,"rules":[]}]}"#
    )
    #expect(partial.phone.appearance == .dark)
}

/// `phone.haptics` is on in Life's own read; off, no haptic passes the phone's one gate, from the first tap after a
/// launch, and a Life without the setting changes nothing.
@Test func hapticsOffLetsNoHapticThrough() throws {
    let wire = try SettingsView.parsed(wireText("life/read_settings.json"))
    #expect(wire.setting("phone.haptics")?.control == .switch && wire.phone.isHapticsOn == true)
    let off = try SettingsView.parsed(
        #"{"sections":[],"settings":[{"key":"phone.haptics","label":"Haptics","section":"appearance","control":{"kind":"switch"},"default":true,"value":false,"isChanged":true,"rules":[]}]}"#
    ).phone
    #expect(off.isHapticsOn == false)

    let suite = "haptics-\(UUID().uuidString)"
    let kept = try #require(UserDefaults(suiteName: suite))
    defer { kept.removePersistentDomain(forName: suite) }
    #expect(PhoneHaptics.allowed("tap", in: kept) == "tap")
    PhoneHaptics.keep(off.isHapticsOn, in: kept)
    #expect(PhoneHaptics.allowed("tap", in: kept) == nil)
    PhoneHaptics.keep(PhoneSettingValues().isHapticsOn, in: kept)
    #expect(PhoneHaptics.allowed("tap", in: kept) == nil)
    PhoneHaptics.keep(true, in: kept)
    #expect(PhoneHaptics.allowed("tap", in: kept) == "tap")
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
            "phone.appearance", "phone.messagingRows", "phone.pendantLight",
            "phone.pendantBatteryWarning", "phone.noPendant",
        ])
    let off = PhoneSettingValues(pendantLight: 0)
    #expect(view.phoneChanges(to: off, onlyUnset: false).isEmpty)
}

/// A phone that moved its older picks still sends up, once, its pick for a key Life holds later (how the chat list groups chats),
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

@Test func destructiveSettingChangesConfirm() throws {
    let wire = try SettingsView.parsed(wireText("life/read_settings.json"))
    func withValue(_ setting: Setting, value: SettingValue, default fallback: SettingValue? = nil) throws -> Setting {
        let encoder = JSONEncoder()
        let encodedVal = String(decoding: try encoder.encode(value), as: UTF8.self)
        let encodedDefault = String(decoding: try encoder.encode(fallback ?? setting.default), as: UTF8.self)
        let encodedRules = String(decoding: try encoder.encode(setting.rules.map(\.rawValue)), as: UTF8.self)
        let control: String
        switch setting.control {
        case .pills: control = #"{"kind":"pills"}"#
        case .switch: control = #"{"kind":"switch"}"#
        case .stepper(let min, let max):
            let minText = min.map { "\($0)" } ?? "null"
            let maxText = max.map { "\($0)" } ?? "null"
            control = #"{"kind":"stepper","min":\#(minText),"max":\#(maxText)}"#
        case .number(let min, let max):
            let minText = min.map { "\($0)" } ?? "null"
            let maxText = max.map { "\($0)" } ?? "null"
            control = #"{"kind":"number","min":\#(minText),"max":\#(maxText)}"#
        case .text: control = #"{"kind":"text"}"#
        case .date: control = #"{"kind":"date"}"#
        case .list: control = #"{"kind":"list"}"#
        case .multi(let opts):
            let encodedOpts = String(decoding: try encoder.encode(opts), as: UTF8.self)
            control = #"{"kind":"multi","options":\#(encodedOpts)}"#
        case .page: control = #"{"kind":"page"}"#
        case .voice: control = #"{"kind":"voice"}"#
        case .unknown: control = #"{"kind":"unknown"}"#
        }
        let json =
            #"{"key":"\#(setting.key)","label":"\#(setting.label)","section":"\#(setting.section)","control":\#(control),"default":\#(encodedDefault),"value":\#(encodedVal),"isChanged":true,"rules":\#(encodedRules)}"#
        return try JSONDecoder().decode(Setting.self, from: Data(json.utf8))
    }

    // Non-empty page (`pastCalendar`) reset confirms `.reset`; already-null is a no-op.
    let pastCal = try #require(wire.setting("pastCalendar"))
    let activePastCal = try withValue(pastCal, value: .record(["account": .string("ada@example.com")]))
    #expect(activePastCal.destructiveChange(to: .null) == .reset)
    #expect(activePastCal.needsConfirm(to: .null) == true)
    let emptyPastCal = try withValue(pastCal, value: .null)
    #expect(emptyPastCal.destructiveChange(to: .null) == nil)
    #expect(emptyPastCal.needsConfirm(to: .null) == false)

    // List (`vocabulary`): reset confirms `.reset`, removing an item confirms `.remove`, adding or empty reset does not.
    let vocab = try #require(wire.setting("vocabulary"))
    let activeVocab = try withValue(vocab, value: .list([.string("Lumio"), .string("Halden")]))
    #expect(activeVocab.destructiveChange(to: .null) == .reset)
    #expect(activeVocab.needsConfirm(to: .null) == true)
    #expect(activeVocab.destructiveChange(to: .list([.string("Halden")])) == .remove("Lumio"))
    #expect(activeVocab.needsConfirm(to: .list([.string("Halden")])) == true)
    #expect(activeVocab.destructiveChange(to: .list([.string("Lumio"), .string("Halden"), .string("Kestrel")])) == nil)
    let emptyVocab = try withValue(vocab, value: .list([]))
    #expect(emptyVocab.destructiveChange(to: .null) == nil)

    // Multi (`sources`): reset confirms `.reset`, narrowing does not confirm, widening confirms non-destructively.
    let sources = try #require(wire.setting("sources"))
    let activeSources = try withValue(sources, value: .list([.string("mail"), .string("notes")]))
    #expect(activeSources.destructiveChange(to: .null) == .reset)
    #expect(activeSources.needsConfirm(to: .null) == true)
    #expect(activeSources.destructiveChange(to: .list([.string("mail")])) == nil)
    #expect(activeSources.needsConfirm(to: .list([.string("mail")])) == false)
    #expect(activeSources.destructiveChange(to: .list([.string("mail"), .string("notes"), .string("photos")])) == nil)
    #expect(activeSources.needsConfirm(to: .list([.string("mail"), .string("notes"), .string("photos")])) == true)

    // Text (`voice.url`, `memoryLanguage`) and date (`describePhotos.from`): reset or clearing confirms `.reset`;
    // resetting a value already equal to its non-null default is a no-op.
    let voiceURL = try #require(wire.setting("voice.url"))
    let activeVoiceURL = try withValue(voiceURL, value: .string("https://voice.example.test"))
    #expect(activeVoiceURL.destructiveChange(to: .null) == .reset)
    #expect(activeVoiceURL.destructiveChange(to: .string("")) == .reset)
    #expect(try withValue(voiceURL, value: .null).destructiveChange(to: .null) == nil)
    let lang = try #require(wire.setting("memoryLanguage"))
    #expect(try withValue(lang, value: .string("English")).destructiveChange(to: .null) == nil)
    #expect(try withValue(lang, value: .string("French")).destructiveChange(to: .null) == .reset)
    let photosFrom = try #require(wire.setting("describePhotos.from"))
    let activeDate = try withValue(photosFrom, value: .string("2026-01-01"))
    #expect(activeDate.destructiveChange(to: .null) == .reset)
    #expect(activeDate.destructiveChange(to: .string("")) == .reset)
    #expect(try withValue(photosFrom, value: .null).destructiveChange(to: .null) == nil)

    // All seven service-disable settings confirm `.turnOff` when disabling (false/null/off), never when already off.
    let services = [
        "backup", "connector", "agentService", "transcription", "todoList", "autoAdd", "voice.speakers",
    ]
    for key in services {
        let def = try #require(wire.setting(key), "missing \(key)")
        #expect(def.rules.contains(.disable), "\(key) must carry .disable")
        let onVal: SettingValue = key == "todoList" ? .record(["backend": .string("reminders")]) : .bool(true)
        let offVal: SettingValue = key == "todoList" ? .null : .bool(false)
        let active = try withValue(def, value: onVal)
        #expect(active.destructiveChange(to: offVal) == .turnOff, "\(key) disable")
        #expect(active.needsConfirm(to: offVal) == true, "\(key) needsConfirm")
        #expect(active.destructiveChange(to: .string("off")) == .turnOff, "\(key) off string")
        let inactive = try withValue(def, value: offVal)
        #expect(inactive.destructiveChange(to: offVal) == nil, "\(key) already off")
    }

    // Non-destructive pills (`phone.appearance`) and stepper (`preferences.cardDeadlineMarginHours`) stay false.
    let appearance = try #require(wire.setting("phone.appearance"))
    let dark = try withValue(appearance, value: .string("dark"))
    #expect(dark.destructiveChange(to: .string("light")) == nil)
    #expect(dark.needsConfirm(to: .string("light")) == false)
    #expect(dark.destructiveChange(to: .null) == nil)
    #expect(dark.needsConfirm(to: .null) == false)
    let stepper = try #require(wire.setting("preferences.cardDeadlineMarginHours"))
    let changedHours = try withValue(stepper, value: .number(7))
    #expect(changedHours.destructiveChange(to: .number(4)) == nil)
    #expect(changedHours.needsConfirm(to: .number(4)) == false)
    #expect(changedHours.destructiveChange(to: .null) == nil)
    #expect(changedHours.needsConfirm(to: .null) == false)
}

@Test func phoneSettingsWaitForEveryUpload() {
    let initialPhone = PhoneSettingValues(appearance: .dark, hasNoPendant: false)
    let updatedPhone = PhoneSettingValues(appearance: .light, hasNoPendant: true)

    // #2922: first-move upload finishes while `setNoPendant` is still in flight -> no duplicate `setNoPendant`,
    // and deferred `carryOut` runs once the final upload completes.
    var coord = PhoneSettingsCoordinator(movedKeys: [], noPendantUnsent: false)
    let firstAction = coord.onRead(phone: initialPhone)
    if case .uploadFirstMove(let keys) = firstAction {
        #expect(keys == Set(PhoneSettingValues.keys))
    } else {
        Issue.record("expected uploadFirstMove, got \(firstAction)")
    }
    #expect(coord.beginNoPendant(true) == true)
    #expect(coord.noPendantUnsent == true)
    // First-move completes while `noPendant` is still uploading: must NOT carry out or re-send noPendant.
    #expect(coord.finishFirstMove(accepted: true) == .none)
    #expect(coord.movedKeys == Set(PhoneSettingValues.keys))
    // Refresh from `changePhoneSettings` lands while `noPendant` is still uploading: recorded for deferred carry-out.
    #expect(coord.onRead(phone: updatedPhone) == .none)
    // `noPendant` finishes: clears unsent and flushes deferred carry-out with latest read, without re-sending noPendant.
    #expect(
        coord.finishNoPendant(accepted: true)
            == .carryOut(.init(phone: updatedPhone, shouldSendNoPendant: false)))
    #expect(coord.noPendantUnsent == false)

    // Rapid toggles serialize and coalesce to the latest intent: no out-of-order writes and no premature clear.
    #expect(coord.beginNoPendant(true) == true)
    #expect(coord.beginNoPendant(false) == nil)
    #expect(coord.beginNoPendant(true) == nil)
    #expect(coord.finishNoPendant(accepted: true) == .uploadNoPendant(true))
    #expect(coord.noPendantUnsent == true)
    #expect(coord.finishNoPendant(accepted: true) == .none)
    #expect(coord.noPendantUnsent == false)

    // Out-of-reach failure preserves `noPendantUnsent` without looping; next read triggers retry.
    #expect(coord.beginNoPendant(false) == false)
    #expect(coord.finishNoPendant(accepted: false) == .none)
    #expect(coord.noPendantUnsent == true)
    #expect(
        coord.onRead(phone: updatedPhone)
            == .carryOut(.init(phone: updatedPhone, shouldSendNoPendant: true)))

    // If `setNoPendant` starts before the first read lands while keys are still unmoved, finishing it runs
    // `uploadFirstMove` before `carryOut` so local settings are never overwritten before first-move uploads.
    var onboarding = PhoneSettingsCoordinator(movedKeys: [], noPendantUnsent: false)
    #expect(onboarding.beginNoPendant(true) == true)
    #expect(onboarding.onRead(phone: initialPhone) == .none)
    #expect(onboarding.finishNoPendant(accepted: true) == .uploadFirstMove(Set(PhoneSettingValues.keys)))
    #expect(
        onboarding.finishFirstMove(accepted: true)
            == .carryOut(.init(phone: initialPhone, shouldSendNoPendant: false)))
}

@Test func mintedPairingCodeDecodesFromWireFixtureAndFormatsExpiry() throws {
    let minted = try MintedPairingCode.parsed(try wireText("life/mint_pairing_code.json"))
    #expect(minted.code == "ABC234")
    #expect(minted.expiresAt == Date(timeIntervalSince1970: 1_794_996_000))
    let fiveMinutesEarlier = minted.expiresAt.addingTimeInterval(-300)
    #expect(minted.remainingSeconds(at: fiveMinutesEarlier) == 300)
    #expect(minted.isExpired(at: fiveMinutesEarlier) == false)
    #expect(minted.countdownText(at: fiveMinutesEarlier) == "5:00")
    let fortyTwoSecondsLeft = minted.expiresAt.addingTimeInterval(-42)
    #expect(minted.countdownText(at: fortyTwoSecondsLeft) == "0:42")
    #expect(minted.isExpired(at: minted.expiresAt) == true)
    #expect(minted.countdownText(at: minted.expiresAt) == nil)
    #expect(minted.remainingSeconds(at: minted.expiresAt.addingTimeInterval(10)) == 0)
}

@Test func structuredSettingEditsPreserveConcurrentChangesAndInFlightTyping() {
    // Case 1 (#4800): another client edits field `b` while the form edits field `a` — Save merges onto the fresh read.
    let baseline: SettingValue = .record(["a": .string("oldA"), "b": .string("oldB")])
    let draft: SettingValue = .record(["a": .string("newA"), "b": .string("oldB")])
    let freshHeld: SettingValue = .record(["a": .string("oldA"), "b": .string("fromAgent"), "c": .string("added")])
    #expect(
        freshHeld.applyingEdits(from: baseline, to: draft)
            == .record(["a": .string("newA"), "b": .string("fromAgent"), "c": .string("added")]))

    // Case 2 (#4800): user keeps typing into `a` (and `d`) while Save is in flight; when the server's refresh arrives,
    // re-applying the user's draft edits onto the incoming value preserves the in-flight typing.
    let draftWhileSaving: SettingValue = .record(["a": .string("newerA"), "b": .string("oldB"), "d": .string("typed")])
    let incomingAfterSave: SettingValue = .record(["a": .string("newA"), "b": .string("fromAgent")])
    #expect(
        incomingAfterSave.applyingEdits(from: baseline, to: draftWhileSaving)
            == .record(["a": .string("newerA"), "b": .string("fromAgent"), "d": .string("typed")]))

    // Deleting a field removes only that field while leaving sibling edits intact.
    let draftDeleted: SettingValue = .record(["b": .string("oldB")])
    #expect(
        freshHeld.applyingEdits(from: baseline, to: draftDeleted)
            == .record(["b": .string("fromAgent"), "c": .string("added")]))
}
