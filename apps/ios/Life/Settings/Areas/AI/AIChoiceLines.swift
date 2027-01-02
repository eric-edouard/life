import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The account, the model and the effort of one AI choice, each a line with its menu. It only edits `menu`: whoever
/// draws it writes the whole choice (and passes `acceptsRetention` when the user tapped "Use <model>" on a marked
/// OpenRouter model).
struct AIChoiceLines: View {
    let menu: AgentMenu
    var showsAccounts = true
    /// The words for no account of its own, where that is a choice; nil: he has to pick one.
    var usual: String?
    /// The only accounts to offer; nil: all of them.
    var only: [String]?
    let edit: (AgentMenu, String?) -> Void

    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    private typealias Names = [(choice: String?, name: String)]
    private typealias Efforts = [(choice: SettingValue?, name: String)]

    var body: some View {
        let openRouterModels = settings.value?.openRouterModels ?? []
        let agentModels = OpenRouterPickerCatalog.agentModels(
            from: menu.models, catalog: openRouterModels, currentId: menu.model)
        let isOpenRouter = menu.account == AIAccountChangeRequest.openRouter
        let useOpenRouterPicker = isOpenRouter && !agentModels.isEmpty
        let isMissingSavedOpenRouterModel =
            isOpenRouter && menu.model != nil && !menu.models.contains { $0.modelId == menu.model }
        let pausedForRetention =
            settings.value?.openRouterPause(for: .agents).flatMap { $0.reason == .retention ? $0.model : nil }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if showsAccounts {
                line("AI") {
                    RowMenu(title: "AI", choices: accounts, selection: menu.account) { id in
                        change { $0.chooseAccount(id) }
                    }
                }
            }
            if let account = menu.account {
                line("Model") {
                    if useOpenRouterPicker {
                        Button {
                            door.open(
                                .settings(
                                    .aiSheet(
                                        .openRouterModel(
                                            currentId: menu.model,
                                            job: .agents,
                                            models: agentModels,
                                            pausedModelId: pausedForRetention
                                        ) { picked, acceptsRetention in
                                            change(acceptsRetention: acceptsRetention) {
                                                $0.chooseModel(picked.savedId)
                                            }
                                        }
                                    )),
                                zoom: .system
                            )
                        } label: {
                            RowValue(text: openRouterModelName(in: agentModels))
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                    } else {
                        RowMenu(title: "Model", choices: models, selection: menu.model) { id in
                            change { if let id { $0.chooseModel(id) } else { $0.chooseDefaultModel(of: account) } }
                        }
                    }
                }
                if isMissingSavedOpenRouterModel {
                    Text("Couldn’t check").font(.line).foregroundStyle(Palette.muted)
                }
                if let model = menu.model, !efforts.isEmpty {
                    line("Thinking effort") {
                        RowMenu(title: "Thinking effort", choices: efforts, selection: menu.selected) { value in
                            change { if let value { $0.chooseEffort(value) } else { $0.chooseModel(model) } }
                        }
                    }
                }
            }
        }
    }

    private func openRouterModelName(in models: [OpenRouterPickerModel]) -> String {
        guard let current = menu.model else { return "Default model" }
        if let match = models.first(where: { $0.savedId == current }) {
            return match.name
        }
        return current
    }

    private var accounts: Names {
        let first: Names =
            if let usual {
                [(choice: nil, name: usual)]
            } else if menu.account == nil, menu.selected == nil {
                [(choice: nil, name: "Choose")]
            } else {
                []
            }
        let listed: Names = menu.accounts.compactMap { choice in
            guard let agent = choice.agent else {
                return usual == nil ? (choice: nil, name: choice.label) : nil
            }
            guard only?.contains(agent.instanceId) != false else { return nil }
            return (choice: agent.instanceId, name: agent.account)
        }
        return first + listed
    }

    private var models: Names {
        [(choice: nil, name: "Default model")] + menu.models.map { (choice: $0.modelId, name: $0.model) }
    }

    /// Empty for a model without efforts.
    private var efforts: Efforts {
        let listed = menu.efforts.filter { $0.agent?.effort != nil }
        guard !listed.isEmpty else { return [] }
        let isOpen = !listed.contains { $0.value == menu.selected }
        let open: Efforts = isOpen ? [(choice: nil, name: "Default")] : []
        return open + listed.map { (choice: $0.value, name: $0.agent?.effort ?? "") }
    }

    private func change(acceptsRetention: String? = nil, _ change: (inout AgentMenu) -> Void) {
        var next = menu
        change(&next)
        edit(next, acceptsRetention)
    }

    private func line<Control: View>(_ name: String, @ViewBuilder control: () -> Control) -> some View {
        AIChoiceLine(name: name, control: control)
    }
}

/// One line of an AI choice: its name, then its menu.
struct AIChoiceLine<Control: View>: View {
    let name: String
    @ViewBuilder let control: Control

    var body: some View {
        LabeledContent {
            control
        } label: {
            Text(name).font(.rowTitle).foregroundStyle(Palette.fg)
        }
        .frame(minHeight: Metrics.tapTarget)
    }
}
