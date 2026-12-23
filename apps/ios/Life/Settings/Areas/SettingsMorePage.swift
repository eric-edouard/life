import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// An area's settings one level down, or Developer's (`area` nil): switches in place, the rest open.
struct SettingsMorePage: View {
    let area: SettingsArea
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(ReadStore<RegisteredAgents>.self) private var agentsRead
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsPageScaffold(title: "More", question: area.title, ask: ask) {
            if let view = settings.value {
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    if area == .computer { ComputerMoreRows(view: view) }
                    if area == .automation {
                        SettingsRowButton(title: "Agents", detail: agents, id: AID.settingsSection("agents")) {
                            door.openSettings(.agents)
                        }
                    }
                    if area == .privacy { PrivacyMoreRows() }
                    if area == .aiUsage { AIAccountRows() }
                    SettingGroups(groups: SettingsMap.groups(of: area, in: visible(view)))
                    if area == .computer { ComputerMoreEnd(unlock: view.hostUnlock) }
                    if area == .aiUsage { AILimitsRow() }
                    ForEach(defaults) { row in LiveSettingRow(setting: row.setting, instruction: row.pick) }
                    if area == .interruptions {
                        SettingsRowButton(title: "Messages", detail: "Alerts from each app") {
                            door.openSettings(.messagingNetworks)
                        }
                    }
                    if area == .automation {
                        SettingsRowButton(
                            title: "Earlier instructions", detail: "What you changed or ended",
                            id: AID.instructionsHistory
                        ) { door.openSettings(.history) }
                    }
                    let changed = SettingsDefaultsPage.changed(in: area, of: view).count
                    SettingsRowButton(
                        title: "Defaults",
                        detail: changed == 0
                            ? "Nothing changed" : changed == 1 ? "1 setting changed" : "\(changed) settings changed",
                        id: AID.settingsDefaults
                    ) { door.openSettings(.defaults(area)) }
                    .padding(.top, Metrics.Spacing.l)
                }
            } else {
                ReadWait(state: settings[""])
            }
        }
        .task {
            if area == .automation { await life.refreshRegisteredAgents() }
            if instructions.value == nil { await life.refreshInstructions() }
        }
    }

    private var ask: SettingsAsk {
        switch area {
        case .aiUsage: .aiUsage
        case .automation: .automation
        case .computer: .computer
        case .privacy: .privacy
        default: .interruptions
        }
    }

    private var agents: String? {
        agentsRead.value.map { read in
            let count = read.agents.count { !$0.isOver }
            return count == 0 ? "None yet" : count == 1 ? "1 agent" : "\(count) agents"
        }
    }

    /// His defaults on everything that live here, written as his instructions.
    private var defaults: [InstructionsView.DefaultRow] {
        (instructions.value?.defaults ?? []).filter {
            SettingsMap.home(of: $0.setting.key, in: $0.section) == .more(area)
        }
    }

    private func visible(_ view: SettingsView) -> [Setting] {
        view.settings.filter { isVisibleSetting($0, view: view) }
    }
}

/// Groups of settings as lines.
struct SettingGroups: View {
    let groups: [SettingsMap.Group]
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
                    } else {
                        SettingsRowButton(title: setting.label, detail: setting.now, id: AID.settingsRow(setting.key)) {
                            door.openSetting(setting)
                        }
                    }
                } else if let title = entry.title {
                    SettingsRowButton(
                        title: title, detail: settings.map { "\($0.label): \($0.now)" }.joined(separator: "\n"),
                        id: AID.settingsRow(entry.id)
                    ) {
                        door.open(.settingDetail(SettingDetail(title: title, keys: entry.keys)))
                    }
                }
            }
        }
    }
}

/// What he changed in an area, each with its way back.
struct SettingsDefaultsPage: View {
    let area: SettingsArea
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var failure: String?

    static func changed(in area: SettingsArea, of view: SettingsView) -> [Setting] {
        view.settings.filter {
            let home = SettingsMap.home(of: $0.key, in: $0.section)
            return $0.isChanged && !$0.isUnavailable && home != .developer && home.area == area
                && isVisibleSetting($0, view: view)
        }
    }

    var body: some View {
        let changed = settings.value.map { Self.changed(in: area, of: $0) } ?? []
        SettingsPageScaffold(title: "Defaults", question: area.title) {
            if changed.isEmpty {
                Text("Everything here is as Life came.").font(.titleLight).foregroundStyle(Palette.muted)
            }
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            ForEach(changed) { setting in
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(setting.label).font(.rowTitle).foregroundStyle(Palette.fg)
                    Text("Now \(setting.now). Default \(setting.words(setting.default) ?? SettingRow.notSet).")
                        .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                    GlassKey(title: "Use default", isDisabled: life.isOutOfReach) { reset(setting) }
                        .accessibilityLabel("Use default for \(setting.label)")
                }
                .padding(.vertical, Metrics.Spacing.m)
            }
        }
    }

    private func reset(_ setting: Setting) {
        Optional(door).change(setting, to: .null) { confirmed in
            failure = nil
            Task { failure = await life.changeSetting(setting, to: .null, confirmed: confirmed) }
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
            SettingsRowButton(title: "Component gallery") { door.open(.gallery) }
            #if DEBUG
                SettingsRowButton(title: "Capture dump") { door.openSettings(.captureDump) }
            #endif
        }
    }
}
