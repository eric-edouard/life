import LifeNavigation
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
    case model(AIModelTarget)
}

/// Whose model and effort he picks.
enum AIModelTarget: Hashable {
    case agents, askLife
    /// What this account starts with.
    case account(String, name: String)
}

extension OutsideThreadDoor {
    /// Opens an AI usage setting where it is drawn; false for any other setting.
    func openAISetting(_ key: String) -> Bool {
        switch SettingsMap.aiPage(of: key) {
        case .limits: open(.aiSheet(.limit(key)))
        case .agents where key == SettingsMap.askLifeAI: open(.aiSheet(.model(.askLife)))
        case let page? where key != SettingsMap.memoryEffort: openSettings(.ai(page))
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
        case .model(let target): AIModelSheet(target: target, close: close)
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
}

/// One account: each of its limits, its saved resets, or the permission to read them.
struct AIAccountSheet: View {
    let id: String
    let close: () -> Void
    @State private var spending: ModelSpending?
    @State private var isAsking = false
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
        let terms = AccountTerms(isMemory ? view?.setting(SettingsMap.memoryAI)?.value.text : account?.driver)
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            Text(
                [share?.jobWords, terms.price == "Unknown" ? nil : terms.price].compactMap(\.self).map { "\($0)." }
                    .joined(separator: " ")
            )
            .font(.titleLight).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            if let overview, isMemory {
                memory(overview.memory)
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

    @ViewBuilder private func memory(_ memory: AIAccountsOverview.Memory) -> some View {
        if memory.engine == "openrouter" {
            let router = spending?.openRouter
            FactPair(facts: [
                ("Credit left", router?.creditLeft?.words ?? "Unknown"),
                ("Spent this month", router?.memoryAndVoice.meteredUsageCost.words ?? "Unknown"),
            ])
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
            GlassKey(title: "Use", isDisabled: life.isOutOfReach || life.isActingOnAIAccount) {
                door.open(.aiSheet(.reset(account, creditId: creditId)))
            }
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
                }))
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

    var body: some View {
        switch result {
        case .done: EmptyView()
        case .unsure(let note):
            Text(note).font(.titleLight).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
        case .failed(let why): SettingsFailure(text: why)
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

/// Every account Life can tell of, and the sign-ins only his computer takes.
struct AIAccountsSheet: View {
    let close: () -> Void
    @State private var spending: ModelSpending?
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    init(spending: ModelSpending? = nil, close: @escaping () -> Void) {
        self.close = close
        _spending = State(initialValue: spending)
    }

    var body: some View {
        let view = settings.value
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            if let overview = view?.aiOverview {
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    ForEach(AccountShare.all(overview, spending: spending, choices: life.agentChoices)) { share in
                        SettingsRowButton(title: share.name, detail: detail(share)) {
                            door.open(.aiSheet(.account(share.id)))
                        }
                    }
                }
            } else {
                Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
            }
            if let view, let words = view.macStepWords {
                let steps = view.macSteps(in: "ai") + view.macSteps(in: "agents")
                if !steps.isEmpty { MacStepRows(steps: steps, words: words) }
            }
            Text("Sign in to more accounts on your computer.").font(.line).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .sheetScroll { SheetHeader(title: "AI accounts", close: close) }
        .fittedSheet()
        .task { if let read = await life.readSpending() { spending = read } }
    }

    private func detail(_ share: AccountShare) -> String {
        let figure = share.figure
        let left =
            share.needsAccess
            ? "Permission needed"
            : figure.isAmount
                ? "\(figure.words) \(share.credit == nil ? "" : "credit ")left"
                : figure.words == "Unknown" ? "Usage unknown" : figure.words
        return "\(share.jobWords). \(left)"
    }
}

/// The account agents move to when theirs is used up; chosen in T3.
struct AIBackupSheet: View {
    let close: () -> Void
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        let overview = settings.value?.aiOverview
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Text("When the usual account reaches its limit, agents continue on this one.").font(.titleLight)
                .foregroundStyle(Palette.muted)
            Text(overview.map { $0.backup ?? "None" } ?? "Unknown").font(.header).foregroundStyle(Palette.fg)
            Text("Choose it in T3 on your computer.").font(.line).foregroundStyle(Palette.muted)
        }
        .fixedSize(horizontal: false, vertical: true)
        .sheetScroll { SheetHeader(title: "Backup AI", close: close) }
        .fittedSheet()
    }
}

/// Writes a limit's number as he taps: one write at a time, the last number he left always sent, even once the sheet
/// is gone.
@Observable final class AILimitWriter {
    /// The number he sees before Life has it; null: the default.
    private(set) var pending: SettingValue?
    private(set) var failure: String?
    private var isWriting = false

    func set(_ value: SettingValue, of setting: Setting, life: LifeStore) {
        (pending, failure) = (value, nil)
        guard !isWriting else { return }
        isWriting = true
        Task {
            var sent: SettingValue?
            while let next = pending, next != sent, failure == nil {
                sent = next
                failure = await life.changeSetting(setting, to: next, confirmed: false).refusal
            }
            (pending, isWriting) = (nil, false)
        }
    }
}

/// One limit: what it does, its number to move or type, and its default.
struct AILimitSheet: View {
    let key: String
    let close: () -> Void
    @State private var writer = AILimitWriter()
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let setting = settings.value?.setting(key)
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let setting {
                if let what = setting.info?.what {
                    Text(what).font(.titleLight).foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                let stored = writer.pending ?? setting.value
                let shown = stored == .null ? setting.default : stored
                if !setting.isUnavailable, let value = shown.amount, let range = setting.numbers {
                    let isOwn = writer.pending.map { $0 != .null && $0 != setting.default } ?? setting.isChanged
                    Text(isOwn ? "Set by you" : "Life’s usual limit").font(.rowTitle).foregroundStyle(Palette.fg)
                    dial(value, in: range, of: setting)
                    AmountField(title: "Any number", now: value, range: range) {
                        writer.set(.number($0), of: setting, life: life)
                    }
                    DefaultLine(word: setting.words(setting.default) ?? SettingRow.notSet, differs: isOwn) {
                        writer.set(.null, of: setting, life: life)
                    }
                } else {
                    Text("Unknown").font(.rowTitle).foregroundStyle(Palette.fg)
                }
                SettingsFailure(text: writer.failure)
                Button {
                    door.open(.settingsAsk(.aiUsage))
                } label: {
                    Text("Or just ask Life").font(.line).underline().foregroundStyle(Palette.muted)
                        .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget).contentShape(.rect)
                }
                .buttonStyle(.plain)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .disabled(life.isOutOfReach)
        .sheetScroll { SheetHeader(title: setting?.label ?? "Limit", close: close) }
        .fittedSheet()
    }

    private func dial(_ value: Double, in range: ClosedRange<Double>, of setting: Setting) -> some View {
        HStack {
            step(.minus, "Less", from: value, up: false, in: range, of: setting)
            VStack(spacing: Metrics.Spacing.optical) {
                Text(setting.unit?.isBefore == true ? setting.words(.number(value)) ?? "" : value.formatted())
                    .font(.settingsState).monospacedDigit().foregroundStyle(Palette.fg)
                    .contentTransition(.numericText(value: value)).accessibleLineLimit().minimumScaleFactor(0.5)
                if let unit = setting.unit, !unit.isBefore {
                    Text(unit.word == "%" ? "percent" : unit.word).font(.line).foregroundStyle(Palette.muted)
                }
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .combine)
            step(.plus, "More", from: value, up: true, in: range, of: setting)
        }
        .frame(maxWidth: .infinity)
        .haptic(.selection, trigger: value)
    }

    private func step(
        _ mark: Glyph.Mark, _ name: String, from value: Double, up: Bool, in range: ClosedRange<Double>,
        of setting: Setting
    ) -> some View {
        let next = SpendingLimits.step(value, up: up, in: range)
        let isAtEnd = next == value
        return Button {
            Motion.animate { writer.set(.number(next), of: setting, life: life) }
        } label: {
            Glyph(mark, size: 18).foregroundStyle(Palette.fg)
                // Dimmed inside the glass: a faded glass loses its material.
                .opacity(isAtEnd ? Metrics.Opacity.dim : 1)
                .frame(width: Metrics.askDisc, height: Metrics.askDisc).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.control.interactive(!isAtEnd), in: .circle)
        .disabled(isAtEnd)
        .accessibilityLabel("\(name), \(setting.label)")
    }
}

/// The account, the model and the effort of the agents, of Ask Life alone, or of one account's start. A draft until
/// Save: Life takes one whole choice.
struct AIModelSheet: View {
    let target: AIModelTarget
    let close: () -> Void
    @State private var edited: AgentMenu?
    @State private var isSaving = false
    @State private var failure: String?
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let setting = settings.value?.setting(key)
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if target == .askLife {
                Text("Ask Life can use a different AI than your other agents.").font(.titleLight)
                    .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
            if let setting, !setting.isUnavailable {
                pickers(edited ?? stored(setting))
                if let edited {
                    Button("Save") { save(edited, setting) }
                        .buttonStyle(.pill(.filled, isBusy: isSaving))
                        .disabled(edited.draft == nil || life.isOutOfReach)
                } else if target == .agents, setting.isChanged {
                    DefaultLine(word: setting.words(setting.default) ?? SettingRow.notSet, differs: true) {
                        write(.null, setting)
                    }
                    .disabled(isSaving || life.isOutOfReach)
                }
                SettingsFailure(text: failure)
            } else if setting != nil {
                Text("Unknown").font(.rowTitle).foregroundStyle(Palette.fg)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .sheetScroll { SheetHeader(title: title(setting), close: close) }
        .fittedSheet()
        .onChange(of: setting?.value) { edited = nil }
    }

    private var key: String {
        switch target {
        case .agents: SettingsMap.agentAI
        case .askLife: SettingsMap.askLifeAI
        case .account: SettingsMap.accountDefaults
        }
    }

    private func title(_ setting: Setting?) -> String {
        switch target {
        case .agents: "Model and effort"
        case .askLife: setting?.label ?? "Ask Life AI"
        case .account(_, let name): name
        }
    }

    private func stored(_ setting: Setting) -> AgentMenu {
        switch target {
        case .agents, .askLife: AgentMenu(choices: setting.choices ?? [], stored: setting.value)
        case .account(let id, _):
            AgentMenu(choices: life.agentChoices, stored: AccountDefaults(setting.value).selection(of: id))
        }
    }

    private var isAccount: Bool { if case .account = target { true } else { false } }

    private typealias Accounts = [(choice: String?, name: String)]
    private typealias Efforts = [(choice: SettingValue?, name: String)]

    @ViewBuilder private func pickers(_ menu: AgentMenu) -> some View {
        let unset: Accounts = menu.account == nil && menu.selected == nil ? [(choice: nil, name: "Choose")] : []
        let accounts: Accounts = menu.accounts.map {
            (choice: $0.agent?.instanceId, name: $0.agent?.account ?? $0.label)
        }
        let models: Accounts = menu.models.map { (choice: $0.modelId, name: $0.model) }
        VStack(spacing: Metrics.Spacing.s) {
            if !isAccount {
                line("AI") {
                    RowMenu(title: "AI", choices: unset + accounts, selection: menu.account) { id in
                        edit(menu) { $0.chooseAccount(id) }
                    }
                }
            }
            if let account = menu.account {
                line("Model") {
                    RowMenu(
                        title: "Model",
                        choices: [(choice: nil, name: "Default model")] + models,
                        selection: menu.model
                    ) { id in
                        edit(menu) { if let id { $0.chooseModel(id) } else { $0.chooseDefaultModel(of: account) } }
                    }
                }
                let efforts = menu.efforts.filter { $0.agent?.effort != nil }
                let isOpen = !efforts.contains { $0.value == menu.selected }
                let open: Efforts = isOpen ? [(choice: nil, name: "Default")] : []
                let named: Efforts = efforts.map { (choice: $0.value, name: $0.agent?.effort ?? "") }
                if !efforts.isEmpty, let model = menu.model {
                    line("Thinking effort") {
                        RowMenu(title: "Thinking effort", choices: open + named, selection: menu.selected) { value in
                            edit(menu) { if let value { $0.chooseEffort(value) } else { $0.chooseModel(model) } }
                        }
                    }
                }
            }
        }
    }

    private func line<Control: View>(_ name: String, @ViewBuilder control: () -> Control) -> some View {
        LabeledContent {
            control()
        } label: {
            Text(name).font(.rowTitle).foregroundStyle(Palette.fg)
        }
        .frame(minHeight: Metrics.tapTarget)
        .disabled(isSaving)
    }

    private func edit(_ menu: AgentMenu, _ change: (inout AgentMenu) -> Void) {
        var next = menu
        change(&next)
        (edited, failure) = (next, nil)
    }

    private func save(_ menu: AgentMenu, _ setting: Setting) {
        guard let draft = menu.draft else { return }
        switch target {
        case .agents: write(draft, setting)
        case .askLife: write(AISelection.forAskLife(draft), setting)
        // Every account's start is in one value: only this one's changes.
        case .account(let id, _):
            let change = { (held: SettingValue) in AccountDefaults(held).setting(id, to: draft) }
            write(change(setting.value), setting) { await life.changeSetting(setting, confirmed: $0, by: change) }
        }
    }

    private func write(_ value: SettingValue, _ setting: Setting) {
        write(value, setting) { await life.changeSetting(setting, to: value, confirmed: $0) }
    }

    /// `value` is what it comes to as he sees it, which "Are you sure?" is asked about.
    private func write(_ value: SettingValue, _ setting: Setting, save: @escaping (Bool) async -> SettingSave) {
        guard !isSaving else { return }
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

#if DEBUG
    #Preview("Account") { AIPreview.showing(.normal) { AIAccountSheet(id: "claude", close: { /* made up */  }) } }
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
    #Preview("Backup") { AIPreview.showing(.normal) { AIBackupSheet(close: { /* made up */  }) } }
    #Preview("Limit") {
        AIPreview.showing(.normal) {
            AILimitSheet(key: "preferences.workSpendingStopPercent", close: { /* made up */  })
        }
    }
    #Preview("Limit, unknown") {
        AIPreview.showing(.unknown) {
            AILimitSheet(key: "preferences.workSpendingStopPercent", close: { /* made up */  })
        }
    }
    #Preview("Model") { AIPreview.showing(.normal) { AIModelSheet(target: .agents, close: { /* made up */  }) } }
    #Preview("Model, one account") {
        AIPreview.showing(.normal) {
            AIModelSheet(target: .account("claude", name: "Claude"), close: { /* made up */  })
        }
    }
#endif
