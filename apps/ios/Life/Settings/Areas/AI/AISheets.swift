import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// What opens over AI usage's pages.
enum AISheet {
    /// One account's usage, by its row's id (`AccountShare`).
    case account(String)
    case accounts
    case backup
    /// "Use a saved reset?", for the account as he saw it and the one he chose of its resets.
    case reset(AccountPlanUsage, creditId: String?)
    /// One of `SettingsMap.limits`.
    case limit(String)
    case model(String, name: String)
    case openRouterModel(
        currentId: String?,
        job: OpenRouterModelPickerSheet.Job,
        models: [OpenRouterPickerModel]? = nil,
        pausedModelId: String? = nil,
        onPick: (OpenRouterPickerModel, String?) -> Void
    )
    /// AI by project: every area and project with a choice of its own, or one of them by its id.
    case scopes
    case scope(String)
    case agent(String)
    case agentAccess
}

extension OutsideThreadDoor {
    /// Opens an AI usage setting where it is drawn; false for any other setting.
    func openAISetting(_ key: String, zoom: ZoomOrigin) -> Bool {
        if key == AgentScopes.key {
            open(.aiSheet(.scopes), zoom: zoom)
            return true
        }
        if key == SettingsMap.agentAccess {
            open(.aiSheet(.agentAccess), zoom: zoom)
            return true
        }
        switch SettingsMap.aiPage(of: key) {
        case .limits: open(.aiSheet(.limit(key)), zoom: zoom)
        case let page? where key != SettingsMap.memoryEffort:
            openSettings(.ai(page), zoom: zoom)
        default: return false
        }
        return true
    }
}

struct AISheetView: View {
    let sheet: AISheet
    let close: () -> Void
    @Environment(LifeStore.self) private var life

    var body: some View {
        switch sheet {
        case .account(let id): AIAccountSheet(id: id, close: close)
        case .accounts: AIAccountsSheet(close: close)
        case .backup: AIBackupSheet(close: close)
        case .reset(let account, let creditId):
            AIResetSheet(account: account, close: close) {
                await life.actOnAIAccount(.useSavedReset(creditId: creditId), on: account)
            }
        case .limit(let key): AILimitSheet(key: key, close: close)
        case .model(let id, let name): AIModelSheet(id: id, name: name, close: close)
        case .openRouterModel(let currentId, let job, let models, let pausedModelId, let onPick):
            OpenRouterModelPickerSheet(
                currentId: currentId, job: job, models: models, pausedModelId: pausedModelId,
                onPick: onPick, close: close)
        case .scopes: AIScopesSheet(close: close)
        case .scope(let id): AIScopeSheet(id: id, close: close)
        case .agent(let id): AgentSheet(id: id, close: close)
        case .agentAccess: AgentAccessSheet(close: close)
        }
    }
}

/// What he asks of one AI account beyond a setting; each asks "Are you sure?" every time.
enum AIAccountAct: Equatable {
    /// `creditId`: the one he chose among several.
    case useSavedReset(creditId: String?)
    case allowUsageAccess
}

enum AIAccountActResult: Equatable {
    case done
    /// It may have gone through: Life's words as they are. Never sent again by itself.
    case unsure(String)
    case failed(String)
    /// His computer is too old for it: nothing was asked.
    case needsUpdate(String)
}

/// One account: each of its limits, its saved resets, or the permission to read them.
struct AIAccountSheet: View {
    let id: String
    let close: () -> Void
    @State private var spending: ModelSpending?
    @State private var isAsking = false
    @State private var zoomScope = UUID()
    @State private var said: AIAccountActResult?
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    init(id: String, spending: ModelSpending? = nil, close: @escaping () -> Void) {
        (self.id, self.close) = (id, close)
        _spending = State(initialValue: spending)
    }

    var body: some View {
        let view = settings.value
        let overview = view?.aiOverview
        let share = overview.flatMap {
            AccountShare.all($0, spending: spending, choices: life.agentChoices).first { $0.id == id }
        }
        let account = overview?.accounts?.first { $0.instanceId == id }
        let isMemory = id == AccountShare.memoryID
        let retention = view?.openRouterRetention(for: isMemory ? .memory : .agents)
        let terms = AccountTerms(
            isMemory ? view?.setting(SettingsMap.memoryAI)?.value.text : account?.driver,
            openRouterRetention: retention)
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            Text(
                [share?.jobWords, terms.price == "Unknown" ? nil : terms.price].compactMap(\.self).map { "\($0)." }
                    .joined(separator: " ")
            )
            .font(.titleLight).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            if let overview, isMemory {
                memory(overview.memory)
            } else if id == "pi" || account?.driver == "pi" {
                openRouterUsage()
            } else if let overview, let account {
                usage(account, in: overview)
            } else {
                unknown
            }
        }
        .sheetScroll { SheetHeader(title: share?.name ?? "AI account", close: close) }
        .fittedSheet()
        .task { if let read = await life.readSpending() { spending = read } }
    }

    private var unknown: some View {
        Text("Usage unknown.").font(.titleLight).foregroundStyle(Palette.fg)
    }

    @ViewBuilder private func openRouterUsage() -> some View {
        let router = spending?.openRouter
        let total = router?.totalMonthly?.words ?? router?.memoryAndVoice.meteredUsageCost.words ?? "Unknown"
        let agentsCost =
            router == nil
            ? "Unknown"
            : (router?.agents.meteredUsageCost?.words
                ?? ((router?.agents.tokens ?? 0) > 0 ? "Unknown" : "$0.00"))
        FactPair(facts: [
            ("Credit left", router?.creditLeft?.words ?? "Unknown"),
            ("Spent this month", total),
        ])
        FactPair(facts: [
            ("Memory and voice", router?.memoryAndVoice.meteredUsageCost.words ?? "Unknown"),
            ("Ask Life and agents", agentsCost),
        ])
    }

    @ViewBuilder private func memory(_ memory: AIAccountsOverview.Memory) -> some View {
        if memory.engine == "openrouter" {
            openRouterUsage()
        } else if let usage = memory.usage {
            AILimitBar(
                name: "Plan", left: min(1, max(0, 1 - usage.usedPercent / 100)), resetsAt: usage.resetsAt,
                color: Palette.fg)
        } else {
            unknown
        }
        if let status = memory.status {
            Text(status).font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func usage(_ account: AccountPlanUsage, in overview: AIAccountsOverview) -> some View {
        if account.needsUsageAccess == true {
            Text("T3 needs your permission to read this account’s usage.").font(.titleLight)
                .foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
            ActionPill(
                isCompact: false, title: "Allow on your computer", isBusy: isAsking,
                loadingTitle: "Waiting for your computer"
            ) { allow(account) }
            .disabled(life.isOutOfReach || life.isActingOnAIAccount)
        } else if account.windows.isEmpty {
            unknown
        } else {
            let models = ModelsInUse(on: id, in: overview, choices: life.agentChoices)
            ForEach(account.windows) { window in
                AILimitBar(
                    name: window.label, left: window.usedPercent.map { min(1, max(0, 1 - $0 / 100)) },
                    resetsAt: window.resetsAt, pace: window.pace(now: .now),
                    isInUse: models.isCounted(by: window) != false)
            }
        }
        if let said { AIActSaid(result: said) }
        if let saved = account.savedResets, saved.count > 0 { resets(saved, of: account) }
    }

    /// The saved resets, each kind on its line when the plan has several.
    @ViewBuilder private func resets(_ saved: AccountPlanUsage.SavedResets, of account: AccountPlanUsage) -> some View {
        let options = saved.options ?? []
        if options.count > 1 {
            ForEach(options) { option in
                resetRow(
                    option.count > 1 ? "\(option.count) \(option.label)" : option.label, until: option.expiresAt,
                    detail: option.description, of: account, creditId: option.creditId)
            }
        } else {
            resetRow(
                saved.count == 1 ? "1 saved reset" : "\(saved.count) saved resets",
                until: saved.nextExpiresAt, detail: "Fills your limits again", of: account, creditId: nil)
        }
    }

    private func resetRow(
        _ title: String, until: Date?, detail: String, of account: AccountPlanUsage, creditId: String?
    ) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
                Text(until.map { "Use before \(AccountShare.day($0))" } ?? detail).font(.line)
                    .foregroundStyle(Palette.muted)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            let useSource = zoomID(zoomScope, "use-\(creditId ?? title)")
            GlassKey(title: "Use", isDisabled: life.isOutOfReach || life.isActingOnAIAccount) {
                door.open(.aiSheet(.reset(account, creditId: creditId)), zoom: .from(useSource))
            }
            .pageZoomSource(useSource)
            .accessibilityLabel("Use \(title)")
        }
    }

    private func allow(_ account: AccountPlanUsage) {
        guard !isAsking else { return }
        door.open(
            .confirm(
                .init(
                    title: "Are you sure?",
                    message: "Your computer lets T3 read how much of \(account.label) is left.", action: "Allow"
                ) {
                    guard !isAsking else { return }
                    (isAsking, said) = (true, nil)
                    Task {
                        said = await life.actOnAIAccount(.allowUsageAccess, on: account)
                        isAsking = false
                    }
                }),
            zoom: .system)
    }
}

/// One limit of an account: what is left and when it is full again.
struct AILimitBar: View {
    let name: String
    let left: Double?
    let resetsAt: Date?
    var pace: UsagePace?
    var color = Palette.ai
    /// False: it counts a model nobody runs on.
    var isInUse = true

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg)
                    if !isInUse { Text("Not the model in use").font(.line).foregroundStyle(Palette.muted) }
                }
                Spacer(minLength: Metrics.Spacing.m)
                VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
                    Text(left.map { "\(AccountShare.percent($0))% left" } ?? "Unknown").font(.settingsFigure)
                        .foregroundStyle(Palette.fg).contentTransition(.numericText())
                    Text(AccountShare.reset(resetsAt, now: .now) ?? "Reset time unknown").font(.line)
                        .foregroundStyle(Palette.muted)
                }
                .multilineTextAlignment(.trailing)
            }
            UsageBar(left: left, color: color, height: Metrics.Settings.usageWindowBar, pace: pace)
                .opacity(isInUse ? 1 : Metrics.Opacity.earlier)
            if let pace { UsageFoot(pace: pace) }
        }
        .accessibilityElement(children: .combine)
    }
}

/// What came of an act that isn't plainly done.
private struct AIActSaid: View {
    let result: AIAccountActResult
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        switch result {
        case .done: EmptyView()
        case .unsure(let note):
            Text(note).font(.titleLight).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
        case .failed(let why): SettingsFailure(text: why)
        case .needsUpdate(let why): SettingsUpdateNeeded(text: why) { door.openUpdates() }
        }
    }
}

/// "Use a saved reset?": the one question before it goes, asked every time. An answer that isn't sure leaves only
/// Life's words, never the button again.
struct AIResetSheet: View {
    let account: AccountPlanUsage
    let close: () -> Void
    let use: () async -> AIAccountActResult
    @State private var isUsing = false
    @State private var said: AIAccountActResult?
    @Environment(LifeStore.self) private var life

    var body: some View {
        let count = account.savedResets?.count ?? 0
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            if let said {
                AIActSaid(result: said)
                Button("Close", action: close).buttonStyle(.pill(.quiet))
            } else {
                Text(
                    "\(account.label) starts full again now. You have \(count == 1 ? "1 saved reset" : "\(count) saved resets"), and this uses one."
                )
                .font(.titleLight).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: Metrics.Spacing.s) {
                    Button(PhoneCopy.cancel, action: close).buttonStyle(.pill(.quiet)).disabled(isUsing)
                    Button("Use it", action: send).buttonStyle(.pill(.filled, isBusy: isUsing))
                        .disabled(life.isOutOfReach || life.isActingOnAIAccount)
                }
            }
        }
        .sheetScroll { SheetHeader(title: "Use a saved reset?", close: close) }
        .fittedSheet()
        .interactiveDismissDisabled(isUsing)
    }

    private func send() {
        guard !isUsing else { return }
        isUsing = true
        Task {
            let result = await use()
            isUsing = false
            if result == .done { close() } else { said = result }
        }
    }
}

/// Every account Life can tell of, with real brand marks, usage bars and the sign-ins only his computer takes.
struct AIAccountsSheet: View {
    let close: () -> Void
    @State private var spending: ModelSpending?
    @State private var openingStepId: String?
    @State private var failure: String?
    @State private var zoomScope = UUID()
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    init(spending: ModelSpending? = nil, close: @escaping () -> Void) {
        self.close = close
        _spending = State(initialValue: spending)
    }

    var body: some View {
        let view = settings.value
        let shares =
            view?.aiOverview.map { AccountShare.all($0, spending: spending, choices: life.agentChoices) } ?? []
        let addSteps = computerAddSteps(in: view)
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let overview = view?.aiOverview {
                Text(shares.isEmpty ? "No accounts" : shares.count == 1 ? "1 account" : "\(shares.count) accounts")
                    .font(.titleLight).foregroundStyle(Palette.muted)
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    ForEach(shares) { share in accountRow(share, in: overview) }
                }
            } else {
                Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
            }
            if addSteps.isEmpty {
                Text("Sign in to more accounts on your computer.").font(.line).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                VStack(spacing: Metrics.Spacing.s) {
                    ForEach(addSteps) { step in
                        let label =
                            addSteps.count == 1 ? "Add one on your computer" : "Open \(step.label) on your computer"
                        Button(label) { openAddStep(step.id) }
                            .buttonStyle(.pill(.quiet, isBusy: openingStepId == step.id))
                            .disabled(openingStepId != nil || life.isOutOfReach)
                    }
                }
            }
            SettingsFailure(text: failure)
        }
        .sheetScroll { SheetHeader(title: "AI accounts", close: close) }
        .fittedSheet()
        .task { if let read = await life.readSpending() { spending = read } }
    }

    private func openAddStep(_ stepId: String) {
        Task {
            (openingStepId, failure) = (stepId, nil)
            failure = await life.openMacSetupStep(stepId)
            openingStepId = nil
        }
    }

    private func accountRow(_ share: AccountShare, in overview: AIAccountsOverview) -> some View {
        let product = overview.product(ofAccount: share.id, named: share.name)
        let source = zoomID(zoomScope, "account-\(share.id)")
        return Button {
            door.open(.aiSheet(.account(share.id)), zoom: .from(source))
        } label: {
            HStack(alignment: .top, spacing: Metrics.Spacing.content) {
                ProductTile(product: product, name: share.name, size: Metrics.Settings.accountLogo)
                    .padding(.top, Metrics.Spacing.xs)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    HStack(spacing: Metrics.Spacing.m) {
                        SettingsRowWords(title: share.name, detail: detail(share), isFlagged: false)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if share.needsAccess {
                            Text("Allow").font(.lineStrong).foregroundStyle(Palette.fg)
                                .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.s)
                                .pillFill(Palette.tint)
                        } else {
                            RowValue()
                        }
                    }
                    .frame(minHeight: Metrics.Settings.row)
                    if share.left != nil {
                        UsageBar(
                            left: share.left, color: Palette.fg, height: Metrics.Settings.usageWindowBar,
                            pace: share.pace(now: .now))
                    }
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .pageZoomSource(source)
    }

    private func computerAddSteps(in view: SettingsView?) -> [MacStep] {
        guard let view else { return [] }
        return (view.macSteps(in: "agents") + view.macSteps(in: "ai")).filter(\.canOpen)
    }

    private func detail(_ share: AccountShare) -> String {
        let figure = share.figure
        if share.needsAccess { return "Limit not known yet" }
        let left =
            figure.isAmount
            ? "\(figure.words) \(share.credit == nil ? "" : "credit ")left"
            : figure.words == "Unknown" ? "Limit not known yet" : figure.words
        return share.jobWords.isEmpty ? left : "\(share.jobWords), \(left)"
    }
}

/// One account's default model and effort.
struct AIModelSheet: View {
    let id: String
    let name: String
    let close: () -> Void
    @State private var edited: AgentMenu?
    @State private var acceptsRetention: String?
    @State private var isSaving = false
    @State private var failure: String?
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let setting = settings.value?.setting(SettingsMap.accountDefaults)
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let setting, !setting.isUnavailable {
                let menu = edited ?? stored(setting)
                AIChoiceLines(menu: menu, showsAccounts: false) { next, accepted in
                    (edited, acceptsRetention, failure) = (next, accepted, nil)
                }
                .disabled(isSaving)
                if let edited {
                    Button("Save") { save(edited, setting) }
                        .buttonStyle(.pill(.filled, isBusy: isSaving))
                        .disabled(edited.draft == nil || life.isOutOfReach)
                }
                SettingsFailure(text: failure)
            } else if setting != nil {
                Text("Unknown").font(.rowTitle).foregroundStyle(Palette.fg)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .sheetScroll { SheetHeader(title: name, close: close) }
        .fittedSheet()
        .onChange(of: setting?.value) { (edited, acceptsRetention) = (nil, nil) }
        .task { await life.refreshSettings() }
    }

    private func stored(_ setting: Setting) -> AgentMenu {
        AgentMenu(choices: life.agentChoices, stored: AccountDefaults(setting.value).selection(of: id))
    }

    private func save(_ menu: AgentMenu, _ setting: Setting) {
        guard let draft = menu.draft else { return }
        let accepted = acceptsRetention
        let change = { (held: SettingValue) in AccountDefaults(held).setting(id, to: draft) }
        write(change(setting.value), setting, acceptsRetention: accepted) {
            await life.changeSetting(setting, confirmed: $0, acceptsRetention: accepted, by: change)
        }
    }

    /// `value` is what it comes to as he sees it, which "Are you sure?" is asked about.
    private func write(
        _ value: SettingValue, _ setting: Setting, acceptsRetention: String? = nil,
        save: @escaping (Bool) async -> SettingSave
    ) {
        guard !isSaving else { return }
        if acceptsRetention != nil {
            (isSaving, failure) = (true, nil)
            Task {
                let ended = await save(true)
                (failure, isSaving) = (ended.refusal, false)
                if ended == .saved { close() }
            }
            return
        }
        Optional(door).change(setting, to: value) { confirmed in
            guard !isSaving else { return }
            (isSaving, failure) = (true, nil)
            Task {
                let ended = await save(confirmed)
                (failure, isSaving) = (ended.refusal, false)
                if ended == .saved { close() }
            }
        }
    }
}

/// The three access modes for new agent work. Absent or unknown values default to Full Access.
enum AgentAccessMode: String, CaseIterable, Identifiable {
    case full
    case ask
    case isolated

    var id: String { rawValue }

    init(settingValue: SettingValue?) {
        switch settingValue?.text {
        case Self.ask.rawValue: self = .ask
        case Self.isolated.rawValue: self = .isolated
        default: self = .full
        }
    }

    var title: String {
        switch self {
        case .full: "Full Access"
        case .ask: "Ask me first"
        case .isolated: "Isolated"
        }
    }

    var applyLabel: String {
        switch self {
        case .full: "Use Full Access"
        case .ask: "Ask me first"
        case .isolated: "Use Isolated"
        }
    }

    func detail(hasOpenRouter: Bool) -> String {
        switch self {
        case .full: "Agents never stop to ask"
        case .ask: "Asks on your phone before commands, file changes and app actions"
        case .isolated:
            hasOpenRouter
                ? "Read only. Agents can’t finish work that changes something"
                : "Read only. Needs OpenRouter"
        }
    }

    var spokenFlow: String {
        switch self {
        case .full: "Agents read, run commands, change files and use apps without stopping."
        case .ask: "Agents read freely, then stop at your phone before each command, file change and app action."
        case .isolated: "Agents read, and stop there."
        }
    }

    static func rowDetail(for setting: Setting) -> String {
        if setting.isUnavailable { return "Unknown" }
        return Self(settingValue: setting.value).title
    }
}

/// 3-way Agent Access picker: choosing updates the diagram first, and the primary button applies the change.
struct AgentAccessSheet: View {
    let close: () -> Void
    @State private var selected: AgentAccessMode?
    @State private var isSaving = false
    @State private var isConnectingOpenRouter = false
    @State private var isOpenRouterUnready = false
    @State private var isOpeningAccounts = false
    @State private var failure: String?
    @State private var openRouterUpdate: String?
    @ScaledMetric(relativeTo: .body) private var radioSize: CGFloat = 24
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        let setting = view?.setting(SettingsMap.agentAccess)
        let current = AgentAccessMode(settingValue: setting?.value)
        let active = selected ?? current
        let hasOpenRouter = hasOpenRouterAccount(in: view)
        let needsOpenRouter = active == .isolated && !hasOpenRouter
        let isSame = active == current

        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let setting, !setting.isUnavailable {
                AgentAccessFlowDiagram(mode: active)

                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    ForEach(AgentAccessMode.allCases) { mode in
                        optionRow(mode, isSelected: active == mode, hasOpenRouter: hasOpenRouter)
                    }
                }
                .disabled(isSaving || isConnectingOpenRouter)

                Text("Applies to new tasks. A task already running keeps the access it started with.")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)

                if needsOpenRouter {
                    Button("Connect OpenRouter", action: confirmOpenRouter)
                        .buttonStyle(.pill(.filled, isBusy: isConnectingOpenRouter))
                        .disabled(isConnectingOpenRouter || life.isOutOfReach)
                } else if isSame {
                    Button("In use now") {}
                        .buttonStyle(.pill(.quiet))
                        .disabled(true)
                } else {
                    Button(active.applyLabel) { apply(active, to: setting) }
                        .buttonStyle(.pill(.filled, isBusy: isSaving))
                        .disabled(isSaving || life.isOutOfReach)
                }

                SettingsFailure(text: failure)
                if isOpenRouterUnready, !hasOpenRouter {
                    SettingsFailure(text: "OpenRouter isn’t ready yet. Set it up in Life on your computer.")
                    Button("Open on your computer", action: openAccounts)
                        .buttonStyle(.pill(.quiet, isBusy: isOpeningAccounts))
                        .disabled(isOpeningAccounts || life.isOutOfReach)
                }
                if let openRouterUpdate {
                    SettingsUpdateNeeded(text: openRouterUpdate) { door.openUpdates() }
                }
            } else if setting != nil {
                Text("Unknown").font(.rowTitle).foregroundStyle(Palette.fg)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .sheetScroll { SheetHeader(title: "Agent access", close: close) }
        .fittedSheet()
        .onChange(of: setting?.value) {
            selected = nil
            failure = nil
            isOpenRouterUnready = false
        }
        .task { await life.refreshSettings() }
    }

    private func hasOpenRouterAccount(in view: SettingsView?) -> Bool {
        guard let choices = view?.setting(SettingsMap.agentAI)?.choices else { return false }
        return AgentMenu(choices: choices, value: .null).accounts.compactMap(\.agent)
            .contains { $0.instanceId == AIAccountChangeRequest.openRouter }
    }

    private func optionRow(_ mode: AgentAccessMode, isSelected: Bool, hasOpenRouter: Bool) -> some View {
        Button {
            Motion.animate {
                selected = mode
                failure = nil
                isOpenRouterUnready = false
            }
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(mode.title).font(.rowTitle).foregroundStyle(Palette.fg)
                    Text(mode.detail(hasOpenRouter: hasOpenRouter))
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                ZStack {
                    Circle().fill(isSelected ? Palette.fg : Palette.tint)
                    if isSelected {
                        Glyph(.tick, size: 12).foregroundStyle(Palette.bg)
                    }
                }
                .frame(width: radioSize, height: radioSize)
            }
            .padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.Settings.row)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier(AID.settingsRow("\(SettingsMap.agentAccess).\(mode.rawValue)"))
    }

    private func apply(_ mode: AgentAccessMode, to setting: Setting) {
        guard !isSaving else { return }
        (isSaving, failure) = (true, nil)
        Task {
            let ended = await life.changeSetting(setting, to: .string(mode.rawValue), confirmed: true)
            (failure, isSaving) = (ended.refusal, false)
            if ended == .saved { close() }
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
                ) { Task { await connectOpenRouter() } }), zoom: .system)
    }

    private func connectOpenRouter() async {
        guard !isConnectingOpenRouter else { return }
        (isConnectingOpenRouter, failure, openRouterUpdate, isOpenRouterUnready) = (true, nil, nil, false)
        let result = await life.turnOnOpenRouter()
        isConnectingOpenRouter = false
        switch result {
        case .failed(let why), .unsure(let why): failure = why
        case .needsUpdate(let why): openRouterUpdate = why
        case .done:
            isOpenRouterUnready = !hasOpenRouterAccount(in: settings.value)
        }
    }

    private func openAccounts() {
        guard !isOpeningAccounts else { return }
        (isOpeningAccounts, failure) = (true, nil)
        Task {
            failure = await life.openMacSetupStep("agents")
            isOpeningAccounts = false
        }
    }
}

/// Visual flow showing what agents do in each access mode: Read, Command, File, App, with phone stops for Ask me first.
private struct AgentAccessFlowDiagram: View {
    let mode: AgentAccessMode
    @ScaledMetric(relativeTo: .body) private var stepCircleSize: CGFloat = 36
    @ScaledMetric(relativeTo: .footnote) private var stopBadgeSize: CGFloat = 26

    private let steps: [(label: String, mark: Glyph.Mark)] = [
        ("Read", .search),
        ("Command", .computer),
        ("File", .doc),
        ("App", .apps),
    ]

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            ZStack {
                connectorLine
                HStack(spacing: Metrics.Spacing.zero) {
                    ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                        let isDimmed = mode == .isolated && index > 0
                        VStack(spacing: Metrics.Spacing.xs) {
                            Text(step.label)
                                .font(.meta)
                                .foregroundStyle(Palette.muted)
                            ZStack {
                                Circle().fill(Palette.bg)
                                Glyph(step.mark, size: 16).foregroundStyle(Palette.fg)
                            }
                            .frame(width: stepCircleSize, height: stepCircleSize)
                        }
                        .opacity(isDimmed ? 0.28 : 1)
                        .frame(maxWidth: .infinity)
                    }
                }
            }
            if mode == .ask {
                stopBadge
                    .hidden()
                    .frame(maxWidth: .infinity)
                    .overlay {
                        GeometryReader { proxy in
                            ForEach(1...3, id: \.self) { slot in
                                stopBadge
                                    .position(
                                        x: proxy.size.width * CGFloat(slot) / 4,
                                        y: proxy.size.height / 2)
                            }
                        }
                    }
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.l)
        .frame(maxWidth: .infinity)
        .background(Palette.tile, in: RoundedRectangle(cornerRadius: Metrics.Settings.tileRadius))
        .motion(Motion.standard, value: mode)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(mode.spokenFlow)
        .accessibilityAddTraits(.isImage)
    }

    private var stopBadge: some View {
        ZStack {
            Circle().fill(Palette.flag)
            Glyph(.phone, size: 12).foregroundStyle(Palette.bg)
        }
        .frame(width: stopBadgeSize, height: stopBadgeSize)
    }

    private var connectorLine: some View {
        GeometryReader { proxy in
            let w = proxy.size.width
            let y = proxy.size.height - stepCircleSize / 2
            let stepW = w / 4
            let startX = stepW * 0.5
            let endX = mode == .isolated ? stepW * 1.05 : stepW * 3.5
            Path { path in
                path.move(to: CGPoint(x: startX, y: y))
                path.addLine(to: CGPoint(x: endX, y: y))
            }
            .stroke(
                mode == .isolated ? Palette.muted.opacity(0.45) : Palette.fg.opacity(0.45),
                style: StrokeStyle(lineWidth: 2, lineCap: .round))
        }
    }
}

#if DEBUG
    #Preview("Account") { AIPreview.showing(.normal) { AIAccountSheet(id: "claude", close: { /* made up */  }) } }
    #Preview("Agent access") { AIPreview.showing(.normal) { AgentAccessSheet(close: { /* made up */  }) } }
    #Preview("Account, credit") {
        AIPreview.showing(.normal) {
            AIAccountSheet(id: AccountShare.memoryID, spending: AIPreview.spending, close: { /* made up */  })
        }
    }
    #Preview("Account, permission needed") {
        AIPreview.showing(.unknown) { AIAccountSheet(id: "claude", close: { /* made up */  }) }
    }
    #Preview("Account, unknown") {
        AIPreview.showing(.empty) { AIAccountSheet(id: "claude", close: { /* made up */  }) }
    }
    #Preview("Reset") {
        AIPreview.showing(.normal) {
            if let account = AIPreview.account {
                AIResetSheet(account: account, close: { /* made up */  }, use: { .done })
            }
        }
    }
    #Preview("Reset, unsure") {
        AIPreview.showing(.normal) {
            if let account = AIPreview.account {
                AIResetSheet(
                    account: account, close: { /* made up */  },
                    use: { .unsure("Your saved reset may have been used. Check this account before trying again.") })
            }
        }
    }
    #Preview("Accounts") {
        AIPreview.showing(.long) { AIAccountsSheet(spending: AIPreview.spending, close: { /* made up */  }) }
    }
    #Preview("Model, one account") {
        AIPreview.showing(.normal) {
            AIModelSheet(id: "claude", name: "Claude", close: { /* made up */  })
        }
    }
#endif
