import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// AI usage's named place.
struct AIMorePage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<InstructionsView>.self) private var instructions

    var body: some View {
        SettingsPageScaffold(title: SettingsArea.aiUsage.placeTitle, ask: .aiUsage) {
            if settings.value != nil {
                AIAccountRows()
                NamedPlaceRest(area: .aiUsage)
                AILimitsRow()
                ChangedByYouRow(area: .aiUsage)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .task { if instructions.value == nil { await life.refreshInstructions() } }
    }
}

/// Its first rows: every account, the agents' backup, the spending limit.
private struct AIAccountRows: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        let overview = view?.aiOverview
        SettingsGroupTitle(title: "Accounts", isFirst: true)
        SettingsRowButton(
            title: "AI accounts", detail: overview?.accounts.map { "\($0.count) signed in" } ?? "Unknown"
        ) { door.open(.aiSheet(.accounts)) }
        SettingsRowButton(title: "Backup AI", detail: overview.map { $0.backup ?? "None" } ?? "Unknown") {
            door.open(.aiSheet(.backup))
        }
        if let limit = view?.setting(SettingsMap.spendingLimit) {
            SettingsRowButton(
                title: limit.label,
                detail: limit.isUnavailable ? "Unknown" : limit.words(limit.value) ?? "No limit",
                id: AID.settingsRow(limit.key)
            ) { door.openSettings(.ai(.spendingLimit)) }
        }
    }
}

/// The way to the limits on background and agent work.
private struct AILimitsRow: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let limits = SettingsMap.limits.compactMap { settings.value?.setting($0) }
        let own = limits.count(where: \.isChanged)
        SettingsRowButton(
            title: "Limits", detail: own == 0 ? "\(limits.count) settings" : "\(own) of \(limits.count) set by you"
        ) { door.openSettings(.ai(.limits)) }
        .padding(.top, Metrics.Spacing.l)
    }
}

/// How much background and agent work may use, each limit opening on its own number.
struct AILimitsPage: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsPageScaffold(
            title: "Limits", question: "How much background and agent work may use.", ask: .aiUsage
        ) {
            if let view = settings.value {
                ForEach(SettingsMap.limits.compactMap { view.setting($0) }) { limit in
                    SettingsRowButton(
                        title: limit.label,
                        detail: limit.isChanged && !limit.isUnavailable ? "Set by you: \(limit.now)" : limit.now,
                        id: AID.settingsRow(limit.key)
                    ) { door.open(.aiSheet(.limit(limit.key))) }
                }
            } else {
                ReadWait(state: settings[""])
            }
        }
    }
}

/// The model and effort each account starts with.
struct AIModelsPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var failure: String?

    var body: some View {
        let setting = settings.value?.setting(SettingsMap.accountDefaults)
        SettingsPageScaffold(
            title: setting?.label ?? "Models and effort", question: "What does each account start with?", ask: .aiUsage
        ) {
            if let setting {
                let choices = life.agentChoices
                let defaults = AccountDefaults(setting.value)
                let listed = AgentMenu(choices: choices, value: .null).accounts.compactMap(\.agent)
                // One he set and T3 no longer lists stays, to change or clear.
                let rest = defaults.accounts.filter { id in !listed.contains { $0.instanceId == id } }
                let accounts =
                    listed.map { ($0.instanceId, $0.account) } + rest.map { ($0, DataRecipient.product(ofAccount: $0)) }
                ForEach(accounts, id: \.0) { id, name in
                    SettingsRowButton(
                        title: name,
                        detail: setting.isUnavailable
                            ? "Unknown"
                            : AISelection(defaults.selection(of: id))?.words(in: choices, withAccount: false)
                    ) { door.open(.aiSheet(.model(.account(id, name: name)))) }
                }
                if accounts.isEmpty {
                    Text("No AI account is signed in on your computer.").font(.titleLight)
                        .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                }
                DefaultLine(word: "Each account’s own", differs: setting.isChanged && !setting.isUnavailable) {
                    clear(setting)
                }
                .disabled(life.isOutOfReach)
                .padding(.top, Metrics.Spacing.l)
                SettingsFailure(text: failure)
            } else {
                ReadWait(state: settings[""])
            }
        }
    }

    private func clear(_ setting: Setting) {
        Optional(door).change(setting, to: .null) { confirmed in
            failure = nil
            Task { failure = await life.changeSetting(setting, to: .null, confirmed: confirmed).refusal }
        }
    }
}

#if DEBUG
    #Preview("Accounts and models") { AIPreview.page(.normal) { AIMorePage() } }
    #Preview("Limits") { AIPreview.page(.normal) { AILimitsPage() } }
    #Preview("Limits, not read yet") { AIPreview.page(.empty) { AILimitsPage() } }
    #Preview("Models") { AIPreview.page(.long) { AIModelsPage() } }
    #Preview("Models, unknown") { AIPreview.page(.unknown) { AIModelsPage() } }
#endif
