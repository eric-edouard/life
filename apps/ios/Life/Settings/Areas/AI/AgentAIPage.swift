import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Which AI runs Life: one tap on an account moves everything to it, then its model and thinking effort. A different
/// AI for one thing, the memory's and the backup are quiet rows under them.
struct AgentAIPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeThread.self) private var thread: LifeThread?
    @Environment(OutsideThreadDoor.self) private var door

    @State private var change = AISwitch(SettingsMap.agentAI)
    @State private var isTurningOn = false
    /// Why OpenRouter isn't an account after "Turn on".
    @State private var openRouterFailure: String?
    /// Turned on, and still no account to use: its page on his computer finishes it.
    @State private var isOpenRouterUnready = false
    @State private var isOpeningAccounts = false
    /// Its computer is too old to turn it on from here.
    @State private var openRouterUpdate: String?
    /// What he last tapped, shown while it saves.
    @State private var tapped: SettingValue?

    var body: some View {
        let view = settings.value
        SettingsPageScaffold(title: "AI models", question: "Which AI runs Life?", ask: .aiUsage) {
            if let view {
                let summary = AgentModelSummary(settings: view, mainSession: thread?.mainSession)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                    if let setting = view.setting(SettingsMap.agentAI), !setting.isUnavailable {
                        choice(setting, in: view)
                    } else {
                        Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
                    }
                    rows(view, summary: summary)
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
        .task { await life.refreshSettings() }
    }

    @ViewBuilder private func choice(_ setting: Setting, in view: SettingsView) -> some View {
        let choices = setting.choices ?? []
        let value = change.isBusy ? tapped ?? setting.value : setting.value
        let pick = OneAIPick(
            choices: choices, value: value,
            accountDefaults: view.setting(SettingsMap.accountDefaults)?.value ?? .null,
            running: view.aiOverview?.agents.instanceId)
        let accounts = AgentMenu(choices: choices, value: .null).accounts.compactMap(\.agent)
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if accounts.isEmpty {
                Text("No AI account is signed in on your computer.").font(.titleLight).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            AITiles(
                accounts: accounts, selected: pick.instanceId, overview: view.aiOverview, choices: choices,
                isTurningOn: isTurningOn, turnOn: confirmOpenRouter
            ) { account in
                guard account.instanceId != pick.instanceId else { return }
                // A switch also drops the separate choices, which one tap back couldn't restore.
                use(
                    pick.value(onAccount: account.instanceId), named: AITiles.name(of: account),
                    canUndo: !hasOwnChoices(view))
            }
            .disabled(change.isBusy || isTurningOn || life.isOutOfReach)
            .accessibilityIdentifier(AID.settingsRow(setting.key))
            AISwitchResult(change: change)
            SettingsFailure(text: openRouterFailure)
            if isOpenRouterUnready, !accounts.contains(where: { $0.instanceId == AIAccountChangeRequest.openRouter }) {
                SettingsFailure(text: "OpenRouter isn’t ready yet. Set it up in Life on your computer.")
                Button("Open on your computer", action: openAccounts)
                    .buttonStyle(.pill(.quiet, isBusy: isOpeningAccounts))
                    .disabled(isOpeningAccounts || life.isOutOfReach)
            }
            if let openRouterUpdate { SettingsUpdateNeeded(text: openRouterUpdate) { door.openUpdates() } }
        }
        if !accounts.isEmpty, pick.instanceId != nil {
            model(pick, value: value, choices: choices, in: view)
        }
    }

    private func confirmOpenRouter() {
        door.open(
            .confirm(
                .init(
                    title: "Turn on OpenRouter?",
                    message:
                        "Ask Life and your agents will use OpenRouter. You pay by use. What you send isn’t normally stored. Some models are marked “May keep a copy”.",
                    action: "Turn on"
                ) { Task { await turnOnOpenRouter() } }), zoom: .system)
    }

    private func turnOnOpenRouter() async {
        (isTurningOn, openRouterFailure, openRouterUpdate, isOpenRouterUnready) = (true, nil, nil, false)
        let result = await life.turnOnOpenRouter()
        isTurningOn = false
        switch result {
        case .failed(let why), .unsure(let why): openRouterFailure = why
        case .needsUpdate(let why): openRouterUpdate = why
        case .done:
            let choices = settings.value?.setting(SettingsMap.agentAI)?.choices ?? []
            let isListed = AgentMenu(choices: choices, value: .null).accounts.compactMap(\.agent)
                .contains { $0.instanceId == AIAccountChangeRequest.openRouter }
            isOpenRouterUnready = !isListed
        }
    }

    private func openAccounts() {
        guard !isOpeningAccounts else { return }
        (isOpeningAccounts, openRouterFailure) = (true, nil)
        Task {
            openRouterFailure = await life.openMacSetupStep("agents")
            isOpeningAccounts = false
        }
    }

    /// The real model and thinking effort, each saved as he picks it.
    private func model(_ pick: OneAIPick, value: SettingValue, choices: [Setting.Choice], in view: SettingsView)
        -> some View
    {
        let menu = AgentMenu(choices: choices, stored: value)
        let pauses = (view.openRouterPauses ?? []).filter { $0.use == .agents }
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(pauses, id: \.model) { agentPause in
                let agentModels = OpenRouterPickerCatalog.agentModels(
                    from: menu.models, catalog: view.openRouterModels ?? [], currentId: menu.model)
                OpenRouterPauseCard(
                    pause: agentPause,
                    isBusy: change.isBusy,
                    isDisabled: life.isOutOfReach,
                    onKeepUsing: { change.keepUsing(agentPause, life: life) },
                    onChooseAnother: menu.model != "openrouter/\(agentPause.model)"
                        ? nil
                        : {
                            door.open(
                                .settings(
                                    .aiSheet(
                                        .openRouterModel(
                                            currentId: menu.model,
                                            job: .agents,
                                            models: agentModels,
                                            pausedModelId: agentPause.reason == .retention ? agentPause.model : nil
                                        ) { picked, acceptsRetention in
                                            var next = menu
                                            next.chooseModel(picked.savedId)
                                            let chosen =
                                                next.selected
                                                ?? pick.value(model: picked.savedId)
                                                ?? next.draft
                                            if let chosen {
                                                use(chosen, named: picked.name, acceptsRetention: acceptsRetention)
                                            }
                                        }
                                    )),
                                zoom: .system
                            )
                        }
                )
            }
            AIChoiceLines(menu: menu, showsAccounts: false) { next, acceptsRetention in
                let chosen =
                    next.selected
                    ?? (next.model == menu.model ? nil : next.model.flatMap { pick.value(model: $0) })
                    ?? next.draft
                if let chosen {
                    use(
                        chosen,
                        named: AISelection(chosen)?.words(in: choices, withAccount: false) ?? "it",
                        acceptsRetention: acceptsRetention)
                }
            }
            if pick.instanceId == AIAccountChangeRequest.openRouter,
                let speed = view.setting(SettingsMap.openRouterSpeed)
            {
                SettingsRowButton(
                    title: speed.label, detail: speed.now, id: AID.settingsRow(speed.key),
                    zooming: { door.openSetting(speed, zoom: .from($0)) })
            }
        }
        .disabled(change.isBusy || life.isOutOfReach)
    }

    private func rows(_ view: SettingsView, summary: AgentModelSummary) -> some View {
        let memory = view.setting(SettingsMap.memoryAI)
        let backup = view.aiOverview.map { BackupAI($0, choices: life.agentChoices) }
        return VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if let access = view.setting(SettingsMap.agentAccess) {
                SettingsRowButton(
                    title: access.label, detail: access.now, id: AID.settingsRow(access.key),
                    zooming: { door.openSetting(access, zoom: .from($0)) })
            }
            SettingsRowButton(
                title: "Different AI for one thing", detail: ownWords(view, summary: summary),
                id: AID.settingsRow(SettingsMap.askLifeAI),
                zooming: { door.open(.settings(.aiSheet(.scopes)), zoom: .from($0)) })
            SettingsRowButton(
                title: memory?.label ?? "Memory AI", detail: memory?.now ?? "Unknown",
                id: AID.settingsRow(SettingsMap.memoryAI),
                zooming: { door.openSettings(.ai(.memory), zoom: .from($0)) })
            SettingsRowButton(
                title: "When it runs out",
                detail: backup.map { backup in
                    backup.name.map { backup.unused == nil ? "\($0) takes over" : "Nobody takes over now" }
                        ?? "Nobody takes over"
                } ?? "Unknown",
                zooming: { door.open(.settings(.aiSheet(.backup)), zoom: .from($0)) })
        }
    }

    private func hasOwnChoices(_ view: SettingsView) -> Bool {
        AgentModelSummary(settings: view).isAskLifeCustom || ownProjects(view) > 0
    }

    private func ownProjects(_ view: SettingsView) -> Int {
        AgentScopes(view.setting(AgentScopes.key)?.value ?? .null).list(named: view.agentScopes ?? [])
            .count { $0.selection != nil }
    }

    private func ownWords(_ view: SettingsView, summary: AgentModelSummary) -> String {
        let projects = ownProjects(view)
        let parts = [
            summary.isAskLifeCustom ? "Ask Life: \(summary.askLifeResolved)" : nil,
            projects == 0 ? nil : projects == 1 ? "1 project" : "\(projects) projects",
        ].compactMap(\.self)
        return parts.isEmpty ? "None" : parts.joined(separator: ", ")
    }

    private func use(
        _ value: SettingValue, named name: String, canUndo: Bool = true, acceptsRetention: String? = nil
    ) {
        tapped = value
        change.use(value, named: name, canUndo: canUndo, acceptsRetention: acceptsRetention, life: life, door: door)
    }
}

/// His accounts side by side, one ink tile sliding to the one in use.
private struct AITiles: View {
    let accounts: [Setting.AgentOption]
    let selected: String?
    let overview: AIAccountsOverview?
    let choices: [Setting.Choice]
    let isTurningOn: Bool
    let turnOn: () -> Void
    let choose: (Setting.AgentOption) -> Void
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var typeSize
    @Namespace private var lens

    var body: some View {
        let shares = overview.map { AccountShare.all($0, spending: nil, choices: choices) } ?? []
        let hasOpenRouter = accounts.contains { $0.instanceId == AIAccountChangeRequest.openRouter }
        let count = accounts.count + (hasOpenRouter ? 0 : 1)
        LazyVGrid(
            columns: Array(
                repeating: GridItem(.flexible(), spacing: Metrics.Spacing.m),
                count: typeSize.isAccessibilitySize ? 1 : min(3, count)),
            spacing: Metrics.Spacing.m
        ) {
            ForEach(accounts, id: \.instanceId) { account in
                tile(account, share: shares.first { $0.id == account.instanceId })
            }
            if !hasOpenRouter {
                card(
                    product: .openRouter, name: "OpenRouter", line: isTurningOn ? "Turning on" : "Turn on",
                    isSelected: false, action: turnOn)
            }
        }
        .motion(Motion.morph, value: selected)
        .haptic(.selection, trigger: selected)
    }

    static func name(of account: Setting.AgentOption) -> String {
        account.instanceId == AIAccountChangeRequest.openRouter ? "OpenRouter" : account.account
    }

    private func tile(_ account: Setting.AgentOption, share: AccountShare?) -> some View {
        let isRouter = account.instanceId == AIAccountChangeRequest.openRouter
        let left = share?.left.map { share?.isUsedUp == true ? "Used up" : "\(AccountShare.percent($0))% left" }
        let product =
            isRouter
            ? .openRouter
            : overview?.product(ofAccount: account.instanceId, named: account.account)
                ?? KnownProduct(id: account.instanceId)
        return card(
            product: product, name: Self.name(of: account),
            line: left ?? (isRouter ? "Pay as you go" : "Limit unknown"),
            isSelected: account.instanceId == selected
        ) { choose(account) }
    }

    /// One account: its mark straight on the card, the one in use in ink.
    private func card(
        product: KnownProduct?, name: String, line: String, isSelected: Bool, action: @escaping () -> Void
    ) -> some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.Settings.tileRadius)
        // On the ink card the mark takes the other scheme's colour, so it still shows.
        let inked: ColorScheme = scheme == .dark ? .light : .dark
        return Button(action: action) {
            VStack(spacing: Metrics.Spacing.m) {
                ProductMark(product: product, name: name, size: Metrics.Settings.accountChoiceMark)
                    .environment(\.colorScheme, isSelected ? inked : scheme)
                    .scaleEffect(isSelected ? 1 : 0.86)
                VStack(spacing: Metrics.Spacing.optical) {
                    Text(name).font(.rowTitle).foregroundStyle(isSelected ? Palette.bg : Palette.fg)
                    Text(line).font(.line)
                        .foregroundStyle(isSelected ? Palette.bg : Palette.muted)
                        .contentTransition(.numericText())
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, Metrics.Spacing.l)
            .padding(.horizontal, Metrics.Spacing.s)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background {
                shape.fill(Palette.tile)
                if isSelected { shape.fill(Palette.fg).matchedGeometryEffect(id: "lens", in: lens) }
            }
            .contentShape(shape)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.96))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

#if DEBUG
    #Preview("Normal") { AIPreview.page(.normal) { AgentAIPage() } }
    #Preview("Long names") { AIPreview.page(.long) { AgentAIPage() } }
    #Preview("Used up") { AIPreview.page(.usedUp) { AgentAIPage() } }
    #Preview("Unknown") { AIPreview.page(.unknown) { AgentAIPage() } }
    #Preview("Not read yet") { AIPreview.page(.empty) { AgentAIPage() } }
#endif
