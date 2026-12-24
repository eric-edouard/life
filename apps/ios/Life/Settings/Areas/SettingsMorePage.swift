import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The named place of Interruptions, Automation or Privacy: a picture for each thing in it, switches in place.
struct SettingsMorePage: View {
    let area: SettingsArea
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let isRead = settings.value != nil
        NamedPlacePage(area: area) {
            if isRead {
                switch area {
                case .interruptions: AlertsAndWordingTiles()
                case .automation: AgentsAndAppsTiles()
                case .privacy: PeopleAndServicesTiles()
                case .pendant, .phone, .computer, .aiUsage: EmptyView()
                }
            }
        } rows: {
            if isRead {
                switch area {
                case .interruptions:
                    SettingsRowButton(
                        title: "Messages", detail: "Alerts from each app",
                        zooming: { door.openSettings(.messagingNetworks, zoom: .from($0)) }
                    )
                case .automation:
                    SettingsRowButton(
                        title: "Earlier instructions", detail: "What you changed or ended", id: AID.instructionsHistory,
                        zooming: { door.openSettings(.history, zoom: .from($0)) }
                    )
                case .privacy, .pendant, .phone, .computer, .aiUsage: EmptyView()
                }
                NamedPlaceFoot(area: area, drawn: drawn)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .task {
            if area == .automation { await life.refreshRegisteredAgents() }
            if instructions.value == nil { await life.refreshInstructions() }
        }
    }

    private var drawn: Set<String> {
        switch area {
        case .interruptions: AlertsAndWordingTiles.drawn
        case .automation: AgentsAndAppsTiles.drawn
        case .privacy, .pendant, .phone, .computer, .aiUsage: []
        }
    }
}

/// Groups of settings as lines.
struct SettingGroups: View {
    let groups: [SettingsMap.Group]

    /// Several settings read as one, in one short line: what is set of them, never each with its name.
    private static func summary(_ settings: [Setting]) -> String {
        if settings.contains(where: { SettingsMap.pendantAlerts.contains($0.key) }) { return pendantAlerts(settings) }
        if settings.allSatisfy(\.isUnavailable) { return "Unknown" }
        let set = settings.filter { !$0.isUnavailable && $0.value != .null && $0.value != .bool(false) }
            .map { $0.control == .switch ? $0.label : $0.now }.filter { $0 != SettingRow.notSet }
        return set.isEmpty ? SettingRow.notSet : set.joined(separator: ", ")
    }

    /// The alerts that are on, by name.
    static func pendantAlerts(_ settings: [Setting]) -> String {
        guard !settings.contains(where: \.isUnavailable) else { return "Unknown" }
        let names = [SettingsMap.pendantAlerts[0]: "low battery", SettingsMap.pendantAlerts[1]: "full storage"]
        let on = settings.filter { ($0.value.number ?? 0) > 0 }.map { names[$0.key] ?? "upload" }
        guard let first = on.first else { return "Off" }
        return ([first.prefix(1).uppercased() + first.dropFirst()] + on.dropFirst()).joined(separator: ", ")
    }

    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        ForEach(groups) { group in
            if !group.title.isEmpty { SettingsGroupTitle(title: group.title) }
            ForEach(group.entries) { entry in
                let settings = entry.keys.compactMap { settingsRead.value?.setting($0) }
                if let setting = settings.first, entry.title == nil {
                    if setting.control == .switch, !setting.isUnavailable {
                        LiveSettingRow(setting: setting, look: .line)
                        if setting.key == SettingsMap.unlockFromPhone { UnlockSetupRow() }
                    } else {
                        SettingsRowButton(
                            title: setting.label, detail: setting.now, id: AID.settingsRow(setting.key),
                            zooming: { door.openSetting(setting, zoom: .from($0)) }
                        )
                    }
                } else if let title = entry.title {
                    SettingsRowButton(
                        title: title, detail: Self.summary(settings),
                        id: AID.settingsRow(entry.id),
                        zooming: {
                            door.open(.settingDetail(SettingDetail(title: title, keys: entry.keys)), zoom: .from($0))
                        }
                    )
                }
            }
        }
    }
}

/// For building and testing Life: hidden until he turns it on, found by search either way.
struct DeveloperPage: View {
    @AppStorage(DeveloperPage.shownKey) private var isShown = false
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    static let shownKey = "settings.developer.shown"

    var body: some View {
        SettingsPageScaffold(title: "Developer", question: "For building and testing Life", ask: .computer) {
            Row(title: "Show Developer", isInList: true) {
                RowSwitch(title: "Show Developer", isOn: isShown) { isShown = $0 }
            }
            .padding(.horizontal, -Metrics.Spacing.l)
            .frame(minHeight: Metrics.Settings.row)
            if let view = settings.value {
                SettingGroups(groups: SettingsMap.groups(of: nil, in: view.settings))
            } else {
                ReadWait(state: settings[""])
            }
            SettingsGroupTitle(title: "This app")
            SettingsRowButton(title: "Component gallery", zooming: { door.open(.gallery, zoom: .from($0)) })
            #if DEBUG
                SettingsRowButton(title: "Capture dump", zooming: { door.openSettings(.captureDump, zoom: .from($0)) })
            #endif
        }
    }
}

#if DEBUG
    #Preview("Alerts and wording") { SettingsMorePage(area: .interruptions).areaPreview() }
    #Preview("Alerts and wording, dark, all off") {
        SettingsMorePage(area: .interruptions).areaPreview([
            "phone.pendantBatteryWarning": "0", "phone.pendantStorageWarning": "0", "openAppAfterMinutes": "0",
        ]).preferredColorScheme(.dark)
    }
    #Preview("Agents and apps, not read yet") { SettingsMorePage(area: .automation).areaPreview(isRead: false) }
#endif
