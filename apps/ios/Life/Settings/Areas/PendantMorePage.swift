import CaptureTypes
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The pendant's settings one level down.
struct PendantMorePage: View {
    @Environment(LifeStore.self) private var life
    @Environment(SyncStore.self) private var sync

    var body: some View {
        PendantMoreContent(knowsVoice: sync.voiceChecks.hasProfile.map { $0 && !sync.voiceChecks.isThin })
            .task {
                async let settings: Void = life.refreshSettings()
                async let voice = sync.readVoice()
                _ = await (settings, voice)
            }
    }
}

private struct PendantMoreContent: View {
    /// Nil: his computer hasn't said.
    let knowsVoice: Bool?
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(CaptureStore.self) private var capture
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsPageScaffold(title: "More", question: SettingsArea.pendant.title, ask: .pendant) {
            if let view = settingsRead.value {
                SettingsRowButton(
                    title: "Voice recognition",
                    detail: knowsVoice.map { $0 ? "Knows your voice" : "Not confirmed" } ?? "Unknown"
                ) { door.openSettings(.voiceRecognition) }
                let names = SettingsMap.speakerNames.compactMap(view.setting)
                if !names.isEmpty {
                    SettingsRowButton(
                        title: "Speaker names", detail: Self.speakerNames(names),
                        id: AID.settingsRow(SettingsMap.speakerNames.joined(separator: "+"))
                    ) {
                        door.open(.settingDetail(SettingDetail(title: "Speaker names", keys: names.map(\.key))))
                    }
                }
                if let words = view.setting(SettingsMap.customWords) {
                    let count = words.value.items.count
                    SettingsRowButton(
                        title: words.label,
                        detail: words.isUnavailable
                            ? "Unknown" : count == 0 ? "None yet" : count == 1 ? "1 word" : "\(count) words",
                        id: AID.settingsRow(words.key)
                    ) { door.openSetting(words) }
                }
                let alerts = SettingsMap.pendantAlerts.compactMap(view.setting).filter {
                    isVisibleSetting($0, view: view)
                }
                if !alerts.isEmpty {
                    SettingsRowButton(
                        title: "Pendant alerts", detail: Self.alerts(alerts),
                        id: AID.settingsRow(SettingsMap.pendantAlerts.joined(separator: "+"))
                    ) {
                        door.open(.settingDetail(SettingDetail(title: "Pendant alerts", keys: alerts.map(\.key))))
                    }
                }
                if view.phone.hasNoPendant != true {
                    SettingsRowButton(
                        title: "Light guide", detail: "What its light means", id: "pendant.settings.lightGuide"
                    ) { door.open(.pendantLightGuide) }
                    if capture.hasKnownPendant {
                        SettingsRowButton(
                            title: "Replace this pendant", detail: "Pair a different pendant", id: "pendant.replace"
                        ) { door.open(.pendantReplace) }
                    }
                }
                AreaMoreFoot(area: .pendant, drawn: Set(SettingsMap.speakerNames + [SettingsMap.customWords]))
            } else {
                ReadWait(state: settingsRead[""])
            }
        }
    }

    /// The usual sets by name; another mix, or one Life couldn't read, says so.
    static func speakerNames(_ settings: [Setting]) -> String {
        guard settings.count == SettingsMap.speakerNames.count, !settings.contains(where: \.isUnavailable) else {
            return "Unknown"
        }
        return switch settings.map(\.value.isOn) {
        case [false, false, false]: "Off"
        case [true, false, false]: "People you named"
        case [true, true, true]: "Also suggestions"
        default: "Custom"
        }
    }

    /// The alerts that are on, by name.
    static func alerts(_ settings: [Setting]) -> String {
        guard !settings.contains(where: \.isUnavailable) else { return "Unknown" }
        let names = [SettingsMap.pendantAlerts[0]: "low battery", SettingsMap.pendantAlerts[1]: "full storage"]
        let on = settings.filter { ($0.value.number ?? 0) > 0 }.map { names[$0.key] ?? "upload" }
        guard let first = on.first else { return "Off" }
        return ([first.prefix(1).uppercased() + first.dropFirst()] + on.dropFirst()).joined(separator: ", ")
    }
}

#if DEBUG
    #Preview("More, pendant") { PendantMoreContent(knowsVoice: true).areaPreview() }
    #Preview("More, pendant, long") {
        PendantMoreContent(knowsVoice: false).areaPreview([
            "vocabulary": #"["Oakridge","Nok","Bellweather"]"#, "voiceNaming": "true", "voiceGuessesShown": "true",
        ])
    }
    #Preview("More, pendant, all off") {
        PendantMoreContent(knowsVoice: false).areaPreview([
            "voice.speakers": "false", "phone.pendantBatteryWarning": "0", "phone.pendantStorageWarning": "0",
            "openAppAfterMinutes": "0", "phone.noPendant": "true",
        ])
    }
    #Preview("More, pendant, unknown") {
        PendantMoreContent(knowsVoice: nil).areaPreview(
            unknown: ["vocabulary", "voice.speakers", "openAppAfterMinutes"])
    }
#endif
