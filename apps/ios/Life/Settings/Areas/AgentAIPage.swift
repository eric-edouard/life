import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// One unified Settings page for Ask Life and agent model selection: shows the actual resolved model and effort for
/// both, explains inheritance and timing plainly, and edits both inline without competing sheets.
struct AgentAIPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeThread.self) private var thread: LifeThread?
    @Environment(OutsideThreadDoor.self) private var door

    @State private var askEdited: AgentMenu?
    @State private var isDraftingSeparateAskLife = false
    @State private var isSavingAskLife = false
    @State private var askFailure: String?

    @State private var agentsEdited: AgentMenu?
    @State private var isSavingAgents = false
    @State private var agentsFailure: String?

    var body: some View {
        let view = settings.value
        let agentSetting = view?.setting(SettingsMap.agentAI)
        let askSetting = view?.setting(SettingsMap.askLifeAI)
        SettingsPageScaffold(
            title: "AI models", question: "Which AI answers you and runs your agents?", ask: .aiUsage
        ) {
            if let view {
                let summary = AgentModelSummary(settings: view, mainSession: thread?.mainSession)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                    askLifeSection(summary: summary, askSetting: askSetting, agentSetting: agentSetting, in: view)
                    agentsSection(summary: summary, agentSetting: agentSetting, in: view)
                    if !summary.statusNotes.isEmpty {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                            ForEach(summary.statusNotes, id: \.self) { SettingsNoteLine(text: $0) }
                        }
                    }
                    AISignIn(section: "agents")
                }
            } else {
                ReadWait(state: settings[""])
            }
        }
        .onChange(of: askSetting?.value) {
            askEdited = nil
            isDraftingSeparateAskLife = false
        }
        .onChange(of: agentSetting?.value) {
            agentsEdited = nil
        }
        .task { await life.refreshSettings() }
    }

    @ViewBuilder private func askLifeSection(
        summary: AgentModelSummary, askSetting: Setting?, agentSetting: Setting?, in view: SettingsView
    ) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            SettingsGroupTitle(title: "Ask Life", isFirst: true)
            SettingsFactRow(title: "Running on", detail: summary.askLifeResolved)
            if let switchNote = summary.askLifeSwitchNote {
                Text(switchNote.text)
                    .font(.line)
                    .foregroundStyle(switchNote.isFailed ? Palette.flag : Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if askSetting?.isUnavailable == false, askSetting?.choices?.contains(where: { $0.value != .null }) == true {
                Text([summary.askLifeInheritance, summary.askLifeTiming].filter { !$0.isEmpty }.joined(separator: " "))
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            } else if !summary.askLifeInheritance.isEmpty {
                Text(summary.askLifeInheritance).font(.line).foregroundStyle(Palette.muted)
            }

            if let askSetting, !askSetting.isUnavailable {
                let customChoices = (askSetting.choices ?? []).filter { $0.value != .null }
                if !customChoices.isEmpty {
                    let isSeparate = summary.isAskLifeCustom || isDraftingSeparateAskLife
                    SettingsSwitchLine(
                        title: "Use a different model", isOn: isSeparate, failure: askFailure
                    ) { wantSeparate in
                        toggleSeparateAskLife(
                            wantSeparate, isCurrentlyCustom: summary.isAskLifeCustom,
                            customChoices: customChoices, askSetting: askSetting, agentSetting: agentSetting)
                    }
                    .disabled(isSavingAskLife || life.isOutOfReach)
                    .accessibilityIdentifier(AID.settingsRow(askSetting.key))

                    if isSeparate {
                        let menu = askEdited ?? AgentMenu(choices: customChoices, stored: askSetting.value)
                        if let account = menu.account {
                            thinking(menu, on: account, in: view)
                        }
                        AIChoiceLines(menu: menu, showsAccounts: true) { next in
                            (askEdited, askFailure) = (next, nil)
                        }
                        .disabled(isSavingAskLife)

                        if askEdited != nil || isDraftingSeparateAskLife {
                            HStack(spacing: Metrics.Spacing.s) {
                                if isDraftingSeparateAskLife {
                                    Button(PhoneCopy.cancel) {
                                        Motion.animate {
                                            isDraftingSeparateAskLife = false
                                            askEdited = nil
                                            askFailure = nil
                                        }
                                    }
                                    .buttonStyle(.pill(.quiet))
                                    .disabled(isSavingAskLife)
                                }
                                Button("Save") { saveAskLife(menu, askSetting) }
                                    .buttonStyle(.pill(.filled, isBusy: isSavingAskLife))
                                    .disabled(menu.draft == nil || life.isOutOfReach)
                            }
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func agentsSection(
        summary: AgentModelSummary, agentSetting: Setting?, in view: SettingsView
    ) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            SettingsGroupTitle(title: "Agents")
            if let caption = summary.agentsCaption {
                SettingsFactRow(title: "Running on", detail: summary.agentsResolved)
                Text(caption)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(summary.agentsResolved).font(.rowTitle).foregroundStyle(Palette.fg)
            }

            if let agentSetting, !agentSetting.isUnavailable {
                let menu = agentsEdited ?? AgentMenu(choices: agentSetting.choices ?? [], stored: agentSetting.value)
                let hasAccounts = !menu.accounts.compactMap(\.agent).isEmpty
                if !hasAccounts {
                    Text("No AI account is signed in on your computer.")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    if let account = menu.account {
                        thinking(menu, on: account, in: view)
                    }
                    AIChoiceLines(menu: menu, showsAccounts: true) { next in
                        (agentsEdited, agentsFailure) = (next, nil)
                    }
                    .disabled(isSavingAgents)
                    .accessibilityIdentifier(AID.settingsRow(agentSetting.key))

                    if let edited = agentsEdited {
                        Button("Save") { saveAgents(edited, agentSetting) }
                            .buttonStyle(.pill(.filled, isBusy: isSavingAgents))
                            .disabled(edited.draft == nil || life.isOutOfReach)
                    } else if agentSetting.isChanged {
                        DefaultLine(word: agentSetting.words(agentSetting.default) ?? SettingRow.notSet, differs: true)
                        {
                            writeAgents(.null, agentSetting)
                        }
                        .disabled(isSavingAgents || life.isOutOfReach)
                    }
                }
                SettingsFailure(text: agentsFailure)
            } else if agentSetting != nil {
                Text("Unknown").font(.line).foregroundStyle(Palette.muted)
            }
        }
    }

    private func toggleSeparateAskLife(
        _ wantSeparate: Bool, isCurrentlyCustom: Bool, customChoices: [Setting.Choice],
        askSetting: Setting, agentSetting: Setting?
    ) {
        askFailure = nil
        if wantSeparate {
            var seed = AgentMenu(
                choices: customChoices, stored: AISelection.forAskLife(agentSetting?.value ?? .null))
            if seed.account == nil, let first = seed.accounts.compactMap(\.agent).first?.instanceId {
                seed.chooseAccount(first)
            }
            Motion.animate {
                askEdited = seed
                isDraftingSeparateAskLife = true
            }
        } else if isCurrentlyCustom {
            writeAskLife(.null, askSetting)
        } else {
            Motion.animate {
                isDraftingSeparateAskLife = false
                askEdited = nil
            }
        }
    }

    private func thinking(_ menu: AgentMenu, on account: String, in view: SettingsView) -> some View {
        let choices = life.agentChoices
        let name = menu.accounts.compactMap(\.agent).first { $0.instanceId == account }?.account ?? account
        return ThinkingPicture(
            product: view.aiOverview?.product(ofAccount: account, named: name) ?? KnownProduct(id: account),
            name: name, depth: ThinkingDepth(menu.draft ?? .null, in: choices), isSmall: true)
    }

    private func saveAskLife(_ menu: AgentMenu, _ setting: Setting) {
        guard let draft = menu.draft else { return }
        writeAskLife(AISelection.forAskLife(draft), setting)
    }

    private func writeAskLife(_ value: SettingValue, _ setting: Setting) {
        guard !isSavingAskLife else { return }
        Optional(door).change(setting, to: value) { confirmed in
            guard !isSavingAskLife else { return }
            (isSavingAskLife, askFailure) = (true, nil)
            Task {
                let ended = await life.changeSetting(setting, to: value, confirmed: confirmed)
                Motion.animate {
                    askFailure = ended.refusal
                    isSavingAskLife = false
                    if ended == .saved {
                        askEdited = nil
                        isDraftingSeparateAskLife = false
                    }
                }
            }
        }
    }

    private func saveAgents(_ menu: AgentMenu, _ setting: Setting) {
        guard let draft = menu.draft else { return }
        writeAgents(draft, setting)
    }

    private func writeAgents(_ value: SettingValue, _ setting: Setting) {
        guard !isSavingAgents else { return }
        Optional(door).change(setting, to: value) { confirmed in
            guard !isSavingAgents else { return }
            (isSavingAgents, agentsFailure) = (true, nil)
            Task {
                let ended = await life.changeSetting(setting, to: value, confirmed: confirmed)
                Motion.animate {
                    agentsFailure = ended.refusal
                    isSavingAgents = false
                    if ended == .saved { agentsEdited = nil }
                }
            }
        }
    }
}

#if DEBUG
    #Preview("Normal") { AIPreview.page(.normal) { AgentAIPage() } }
    #Preview("Long names") { AIPreview.page(.long) { AgentAIPage() } }
    #Preview("Unknown") { AIPreview.page(.unknown) { AgentAIPage() } }
    #Preview("Not read yet") { AIPreview.page(.empty) { AgentAIPage() } }
#endif
