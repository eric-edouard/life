import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Which AI runs Life: one tap on an account moves everything to it, then how hard it thinks. A different AI for one
/// thing, the memory's and the backup are quiet rows under them.
struct AgentAIPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeThread.self) private var thread: LifeThread?
    @Environment(OutsideThreadDoor.self) private var door

    @State private var change = AISwitch(SettingsMap.agentAI)
    /// What he last tapped, shown while it saves.
    @State private var tapped: SettingValue?
    @State private var isExact = false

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
        if accounts.isEmpty {
            Text("No AI account is signed in on your computer.").font(.titleLight).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                AITiles(accounts: accounts, selected: pick.instanceId, overview: view.aiOverview, choices: choices) {
                    account in
                    guard account.instanceId != pick.instanceId else { return }
                    // A switch also drops the separate choices, which one tap back couldn't restore.
                    use(
                        pick.value(onAccount: account.instanceId), named: account.account,
                        canUndo: !hasOwnChoices(view))
                }
                .disabled(change.isBusy || life.isOutOfReach)
                .accessibilityIdentifier(AID.settingsRow(setting.key))
                AISwitchResult(change: change)
            }
            if let account = accounts.first(where: { $0.instanceId == pick.instanceId }) {
                thinking(pick, value: value, on: account, setting: setting, in: view)
            }
        }
    }

    @ViewBuilder private func thinking(
        _ pick: OneAIPick, value: SettingValue, on account: Setting.AgentOption, setting: Setting, in view: SettingsView
    ) -> some View {
        let choices = setting.choices ?? []
        let menu = AgentMenu(choices: choices, stored: value)
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            SettingsGroupTitle(title: "How hard it thinks", isFirst: true)
            if pick.depths.count > 1 {
                ChoiceSelector(
                    label: nil, choices: pick.depths.map { (value: $0, title: $0.rawValue) }, selection: pick.depth
                ) { depth in
                    guard depth != pick.depth, let next = pick.value(at: depth) else { return }
                    use(next, named: "\(depth.rawValue.lowercased()) thinking")
                }
                .disabled(change.isBusy || life.isOutOfReach)
            }
            ThinkingPicture(
                product: view.aiOverview?.product(ofAccount: account.instanceId, named: account.account)
                    ?? KnownProduct(id: account.instanceId),
                name: account.account, depth: ThinkingDepth(value, in: choices), isSmall: true)
            SettingsSwitchLine(title: "Choose the exact model", isOn: isExact, failure: nil) { on in
                Motion.animate { isExact = on }
            }
            if isExact {
                AIChoiceLines(menu: menu, showsAccounts: false) { next in
                    let chosen =
                        next.selected
                        ?? (next.model == menu.model ? nil : next.model.flatMap { pick.value(model: $0) })
                        ?? next.draft
                    if let chosen {
                        use(chosen, named: AISelection(chosen)?.words(in: choices, withAccount: false) ?? "it")
                    }
                }
                .disabled(change.isBusy || life.isOutOfReach)
                .appears()
            }
        }
    }

    private func rows(_ view: SettingsView, summary: AgentModelSummary) -> some View {
        let memory = view.setting(SettingsMap.memoryAI)
        let backup = view.aiOverview.map { BackupAI($0, choices: life.agentChoices) }
        return VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            SettingsRowButton(
                title: "Different AI for one thing", detail: ownWords(view, summary: summary),
                id: AID.settingsRow(SettingsMap.askLifeAI),
                zooming: { door.open(.aiSheet(.scopes), zoom: .from($0)) })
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
                zooming: { door.open(.aiSheet(.backup), zoom: .from($0)) })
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

    private func use(_ value: SettingValue, named name: String, canUndo: Bool = true) {
        tapped = value
        change.use(value, named: name, canUndo: canUndo, life: life, door: door)
    }
}

/// His accounts side by side, one ink tile sliding to the one in use.
private struct AITiles: View {
    let accounts: [Setting.AgentOption]
    let selected: String?
    let overview: AIAccountsOverview?
    let choices: [Setting.Choice]
    let choose: (Setting.AgentOption) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize
    @Namespace private var lens

    var body: some View {
        let shares = overview.map { AccountShare.all($0, spending: nil, choices: choices) } ?? []
        LazyVGrid(
            columns: Array(
                repeating: GridItem(.flexible(), spacing: Metrics.Spacing.m),
                count: typeSize.isAccessibilitySize ? 1 : 2),
            spacing: Metrics.Spacing.m
        ) {
            ForEach(accounts, id: \.instanceId) { account in
                tile(account, share: shares.first { $0.id == account.instanceId })
            }
        }
        .motion(Motion.morph, value: selected)
        .haptic(.selection, trigger: selected)
    }

    private func tile(_ account: Setting.AgentOption, share: AccountShare?) -> some View {
        let isSelected = account.instanceId == selected
        let left = share?.left.map { share?.isUsedUp == true ? "Used up" : "\(AccountShare.percent($0))% left" }
        let shape = RoundedRectangle(cornerRadius: Metrics.Settings.tileRadius)
        return Button {
            choose(account)
        } label: {
            VStack(spacing: Metrics.Spacing.s) {
                ProductTile(
                    product: overview?.product(ofAccount: account.instanceId, named: account.account)
                        ?? KnownProduct(id: account.instanceId),
                    name: account.account, size: Metrics.Settings.thinkingMark, isRound: true
                )
                .scaleEffect(isSelected ? 1 : 0.86)
                VStack(spacing: Metrics.Spacing.optical) {
                    Text(account.account).font(.rowTitle).foregroundStyle(isSelected ? Palette.bg : Palette.fg)
                    Text(left ?? "Limit unknown").font(.line)
                        .foregroundStyle(isSelected ? Palette.bg : Palette.muted)
                        .contentTransition(.numericText())
                }
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(Metrics.Spacing.l)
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
