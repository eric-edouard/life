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
        SettingsPageScaffold(title: "More", question: area.title, ask: area.ask) {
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
                    if area == .computer { ComputerMoreEnd() }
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

    private var agents: String? {
        agentsRead.value.map { read in
            let count = read.agents.count { !$0.isOver }
            return count == 0 ? "None yet" : count == 1 ? "1 agent" : "\(count) agents"
        }
    }

    /// His defaults on everything that live here, written as his instructions.
    private var defaults: [DefaultRow] {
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
                        SettingsRowButton(title: setting.label, detail: setting.now, id: AID.settingsRow(setting.key)) {
                            door.openSetting(setting)
                        }
                    }
                } else if let title = entry.title {
                    SettingsRowButton(
                        title: title, detail: Self.summary(settings),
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
    @Environment(\.dynamicTypeSize) private var size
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
        SettingsPageScaffold(title: "Defaults", question: area.title, ask: area.ask) {
            if changed.isEmpty {
                Text("Everything here is as Life came.").font(.titleLight).foregroundStyle(Palette.muted)
            }
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
            ForEach(changed) { setting in
                let row =
                    size.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
                    : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
                row {
                    SettingsRowWords(
                        title: setting.label,
                        detail: "\(setting.now). Default: \(setting.words(setting.default) ?? SettingRow.notSet)",
                        isFlagged: false
                    )
                    .frame(maxWidth: .infinity, alignment: .leading)
                    GlassKey(title: "Use default", isDisabled: life.isOutOfReach) { reset(setting) }
                        .accessibilityLabel("Use default for \(setting.label)")
                }
                .padding(.vertical, Metrics.Spacing.s)
                .frame(minHeight: Metrics.Settings.row)
            }
        }
    }

    private func reset(_ setting: Setting) {
        Optional(door).change(setting, to: .null) { confirmed in
            failure = nil
            Task { failure = await life.changeSetting(setting, to: .null, confirmed: confirmed).refusal }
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
