import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// Which AI builds his memory: what it gets, what it keeps and its price, before he moves to it.
struct MemoryAIPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var picked: SettingValue?

    var body: some View {
        let setting = life.settings.value?.setting("engine")
        SettingsPageScaffold(
            title: setting?.label ?? "Memory AI", question: "Which AI builds your memory?", ask: .privacy
        ) {
            if let setting, !setting.isUnavailable, let choices = setting.choices {
                let shown = picked ?? setting.value
                let name = setting.words(shown) ?? "Unknown"
                AIChoice(
                    label: setting.label, choices: choices.map { ($0.value, $0.label) }, now: setting.value,
                    picked: $picked, setting: setting, value: shown)
                AIFlowExample(quotes: SharedExample.memory, name: name, color: Palette.fg)
                AITermsFacts(terms: .memory(engine: shown.text))
                if let effort = life.settings.value?.setting("memoryTier") {
                    SettingsRowButton(title: effort.label, detail: effort.now, id: AID.settingsRow(effort.key)) {
                        door.openSetting(effort)
                    }
                }
            } else if life.settings.value != nil {
                Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
            } else {
                ReadWait(state: life.settings)
            }
        }
    }
}

/// Which AI answers him and runs his agents, by account; the model and effort are one row below.
struct AgentAIPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var picked: String?

    var body: some View {
        let view = life.settings.value
        let setting = view?.setting("agentService.defaultSelection")
        SettingsPageScaffold(
            title: setting?.label ?? "Agent AI", question: "Which AI answers and works for you?", ask: .privacy
        ) {
            if let view, let setting, !setting.isUnavailable {
                let accounts = Self.accounts(setting)
                let now = Self.option(setting)?.instanceId ?? view.aiOverview?.agents.instanceId
                let shown = picked ?? now
                if accounts.isEmpty {
                    Text("No AI account is ready for your agents.").font(.titleLight).foregroundStyle(Palette.muted)
                } else {
                    let first = shown.flatMap { start(on: $0, setting) }
                    AIChoice(
                        label: setting.label, choices: accounts.map { ($0.id, $0.name) }, now: now, picked: $picked,
                        setting: setting, value: first?.value, starts: first?.label)
                }
                if let account = accounts.first(where: { $0.id == shown }) {
                    AIFlowExample(quotes: SharedExample.agents, name: account.name, color: Palette.ai)
                    AITermsFacts(
                        terms: .agent(driver: view.aiOverview?.accounts?.first { $0.instanceId == account.id }?.driver))
                }
                SettingsRowButton(
                    title: "Model and effort", detail: view.aiOverview?.agents.effective ?? setting.now,
                    id: AID.settingsRow(setting.key)
                ) { door.openSetting(setting) }
                if let ask = view.setting("agentService.roleSelections") {
                    SettingsRowButton(
                        title: ask.label, detail: ask.value == .null ? "Same as agents" : ask.now,
                        id: AID.settingsRow(ask.key)
                    ) { door.openSetting(ask) }
                }
            } else if view != nil {
                Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
            } else {
                ReadWait(state: life.settings)
            }
        }
        .task { await life.refreshRegisteredAgents() }
    }

    private static func accounts(_ setting: Setting) -> [(id: String, name: String)] {
        (setting.choices ?? []).compactMap(\.agent).reduce(into: []) { accounts, option in
            if !accounts.contains(where: { $0.id == option.instanceId }) {
                accounts.append((option.instanceId, option.account))
            }
        }
    }

    private static func option(_ setting: Setting) -> Setting.AgentOption? {
        setting.choices?.first { $0.value == setting.value }?.agent
    }

    /// What an account starts on: its default model, else the first Life offers there.
    private func start(on account: String, _ setting: Setting) -> Setting.Choice? {
        let offered = (setting.choices ?? []).filter { $0.agent?.instanceId == account }
        let model = life.agents.value?.choices.first { $0.instanceId == account }?.models.first { $0.isDefault == true }
        return offered.first { $0.agent?.modelId == model?.id } ?? offered.first
    }
}

/// A choice of AI that is looked at before it is taken: another one lit changes nothing until "Use".
private struct AIChoice<Value: Hashable>: View {
    let label: String
    let choices: [(value: Value, title: String)]
    let now: Value?
    @Binding var picked: Value?
    let setting: Setting
    /// What Life stores for the one lit.
    let value: SettingValue?
    /// The model an account would start on.
    var starts: String?
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isWriting = false
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            ChoiceSelector(label: label, choices: choices, selection: picked ?? now) { choice in
                (picked, failure) = (choice == now ? nil : choice, nil)
            }
            .disabled(isWriting)
            if let picked, let value, let name = title(picked) {
                Button("Use \(name)") { use(value) }.buttonStyle(.pill(.filled, isBusy: isWriting))
                    .disabled(life.isOutOfReach)
                if let starts {
                    Text("Starts with \(starts).").font(.line).foregroundStyle(Palette.muted)
                }
                if let current = now.flatMap(title) {
                    Text("\(current) is in use until then.").font(.line).foregroundStyle(Palette.muted)
                }
            }
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func title(_ value: Value) -> String? { choices.first { $0.value == value }?.title }

    private func use(_ value: SettingValue) {
        Optional(door).change(setting, to: value) { confirmed in
            (isWriting, failure) = (true, nil)
            Task {
                failure = await life.changeSetting(setting, to: value, confirmed: confirmed)
                isWriting = false
                if failure == nil { picked = nil }
            }
        }
    }
}

#if DEBUG
    #Preview("Memory AI") { PrivacyPreview { MemoryAIPage() } }
    #Preview("Memory AI, unknown") { PrivacyPreview(.unknown) { MemoryAIPage() } }
    #Preview("Agent AI") { PrivacyPreview { AgentAIPage() } }
    #Preview("Agent AI, long") { PrivacyPreview(.long) { AgentAIPage() } }
    #Preview("Agent AI, none") { PrivacyPreview(.empty) { AgentAIPage() } }
#endif
