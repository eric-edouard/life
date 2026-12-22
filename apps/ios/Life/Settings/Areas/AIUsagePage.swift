import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// What is left on each AI account, what Life itself used month by month, and the way to every choice about both.
struct AIUsagePage: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var spending: ModelSpending?
    @State private var earlier: [AIMonth]
    @State private var hasRead: Bool
    @State private var agents = AISwitch(SettingsMap.agentAI)

    /// What the page has before its own read: nothing, or a preview's.
    init(spending: ModelSpending? = nil, earlier: [AIMonth] = []) {
        _spending = State(initialValue: spending)
        _earlier = State(initialValue: earlier)
        _hasRead = State(initialValue: spending != nil)
    }

    var body: some View {
        let view = life.settings.value
        let choices = life.agentChoices
        let overview = view?.aiOverview
        let shares = overview.map { AccountShare.of($0, spending: spending, choices: choices) } ?? []
        let dry = shares.first(where: \.isUsedUp)
        SettingsPageScaffold(
            title: SettingsArea.aiUsage.title, question: dry.map { "\($0.name) is used up" }, ask: .aiUsage
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                if overview != nil {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                        ForEach(shares) { share in
                            AIAccountButton(
                                share: share,
                                isReading: !hasRead && share.left == nil && share.id == AccountShare.memoryID
                            ) { door.open(.aiSheet(.account(share.id))) }
                        }
                        SettingsNoteLine(text: "Whole accounts, including your own chats.")
                    }
                } else if view != nil {
                    Text("Usage unknown.").font(.titleLight).foregroundStyle(Palette.muted)
                } else {
                    ReadWait(state: life.settings)
                }
                if let overview, dry != nil || agents.change != nil || agents.failure != nil {
                    usedUp(shares, in: overview, choices: choices)
                }
                UsedByLife(now: AIMonth(start: monthStart, spending: spending), earlier: earlier, isReading: !hasRead)
            }
            .padding(.bottom, Metrics.Spacing.l)
            if let view { rows(view) }
        }
        .task {
            async let settings: Void = life.refreshSettings()
            async let now = life.readSpending()
            if let read = await now { spending = read }
            hasRead = true
            await settings
            if !life.isOutOfReach {
                let months = await life.readEarlierAIMonths(now: .now)
                Motion.animate { earlier = months }
            }
        }
    }

    private var monthStart: Date { Calendar.current.dateInterval(of: .month, for: .now)?.start ?? .now }

    /// What stopped, and the one tap that starts it again on another account.
    @ViewBuilder private func usedUp(
        _ shares: [AccountShare], in overview: AIAccountsOverview, choices: [Setting.Choice]
    ) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if let paused = AccountShare.paused(shares, backup: overview.backup) {
                Text(paused).font(.titleLight).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
            }
            if let offer = AccountShare.offer(shares, in: overview, choices: choices) {
                ActionPill(isCompact: false, title: "Use \(offer.name)", isBusy: agents.isBusy) {
                    agents.use(AISelection.account(offer.id), named: offer.name, life: life, door: door)
                }
                .disabled(life.isOutOfReach)
            }
            AISwitchResult(change: agents)
        }
    }

    @ViewBuilder private func rows(_ view: SettingsView) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            SettingsRowButton(
                title: view.setting(SettingsMap.memoryAI)?.label ?? "Memory AI",
                detail: view.setting(SettingsMap.memoryAI)?.now ?? "Unknown", id: AID.settingsRow(SettingsMap.memoryAI)
            ) { door.openSettings(.ai(.memory)) }
            SettingsRowButton(
                title: view.setting(SettingsMap.agentAI)?.label ?? "Agent AI", detail: view.agentAIWords,
                id: AID.settingsRow(SettingsMap.agentAI)
            ) { door.openSettings(.ai(.agents)) }
            let limit = view.setting(SettingsMap.spendingLimit)
            if view.isSpendingCounted(spending) != false || limit?.isChanged == true {
                SettingsRowButton(
                    title: limit?.label ?? "Spending limit",
                    detail: SpendingLimits.words(
                        spent: spending?.month?.amount, limit: limit.flatMap { $0.isUnavailable ? nil : $0.value }),
                    id: AID.settingsRow(SettingsMap.spendingLimit)
                ) { door.openSettings(.ai(.spendingLimit)) }
            }
            SettingsRowButton(
                title: "More", detail: "Accounts, AI by project",
                id: AID.settingsMore(SettingsArea.aiUsage.rawValue)
            ) { door.openSettings(.more(.aiUsage)) }
        }
    }
}

extension SettingsView {
    /// "Claude, Opus, high effort", then Ask Life's when it has its own.
    fileprivate var agentAIWords: String {
        let choices = setting(SettingsMap.agentAI)?.choices ?? []
        let agents = setting(SettingsMap.agentAI).flatMap { AISelection($0.value) }
        let ask = setting(SettingsMap.askLifeAI).flatMap { AISelection($0.value) }
        let usual = agents?.words(in: choices) ?? aiOverview.map { $0.agents.effectiveWords } ?? "Unknown"
        return ask == nil || ask == agents ? usual : "\(usual). Ask Life: \(ask?.words(in: choices) ?? "")"
    }

    /// Whether anything Life runs on is paid by use; nil when unknown.
    func isSpendingCounted(_ spending: ModelSpending?) -> Bool? {
        let agents = [aiOverview?.agents.instanceId, aiOverview?.askLife.instanceId].compactMap(\.self)
        let drivers = agents.map { id in aiOverview?.accounts?.first { $0.instanceId == id }?.driver }
        return SpendingLimits.isCounting(
            providers: [setting(SettingsMap.memoryAI)?.value.text, setting("backfillEngine")?.value.text] + drivers,
            spending: spending)
    }
}

extension AIAccountsOverview.Agents {
    /// Life's own words, their parts as one sentence.
    var effectiveWords: String { effective.replacing(" · ", with: ", ") }
}

/// One AI account: what is left, whose work it does, when it is full again.
struct AIAccountButton: View {
    let share: AccountShare
    /// Its first read has not come back: neither known nor unknown.
    var isReading = false
    let open: () -> Void

    var body: some View {
        let figure = share.figure
        let foot = share.foot(now: .now)
        let color = share.isUsedUp ? Palette.flag : Palette.fg
        Button(action: open) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) {
                        name.lineLimit(1)
                        Spacer(minLength: Metrics.Spacing.m)
                        amount(figure, color: color)
                    }
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        name
                        amount(figure, color: color)
                    }
                }
                UsageBar(left: share.left, color: share.jobs.contains(.memory) ? Palette.fg : Palette.ai)
                HStack(alignment: .firstTextBaseline) {
                    Text(share.jobWords).foregroundStyle(Palette.muted)
                    Spacer(minLength: Metrics.Spacing.s)
                    if let foot { Text(foot).foregroundStyle(share.isUsedUp ? Palette.flag : Palette.muted) }
                }
                .font(.line).multilineTextAlignment(.leading)
            }
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel(
            [
                share.name, share.jobWords,
                isReading ? "Reading" : figure.words + (figure.isAmount ? " left" : ""), foot,
            ].compactMap(\.self).joined(separator: ", ")
        )
        .accessibilityAction(.default, open)
    }

    private var name: some View { Text(share.name).font(.rowTitle).foregroundStyle(Palette.fg) }

    @ViewBuilder private func amount(_ figure: (words: String, isAmount: Bool), color: Color) -> some View {
        if isReading {
            Spinner(size: .small)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                Text(figure.words).font(.settingsFigure).contentTransition(.numericText())
                if figure.isAmount { Text("left").font(.lineStrong) }
            }
            .foregroundStyle(color)
        }
    }
}

/// Life's own part of it: this month in words, then the last months as bars.
private struct UsedByLife: View {
    let now: AIMonth
    let earlier: [AIMonth]
    let isReading: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text("Used by Life in \(now.start.formatted(.dateTime.month(.wide)))").font(.rowTitle)
                .foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                legend("Memory", now.memory, color: Palette.fg)
                legend("Agents", now.agents, color: Palette.ai)
            }
            let months = AIMonth.shown(earlier + [now])
            if !months.isEmpty { MonthBars(months: months) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func legend(_ name: String, _ tokens: Int?, color: Color) -> some View {
        HStack(spacing: Metrics.Spacing.s) {
            Circle().fill(color).frame(width: Metrics.Settings.tileMark, height: Metrics.Settings.tileMark)
                .accessibilityHidden(true)
            Text("\(name): \(isReading ? "Reading" : AIMonth.words(tokens))").font(.line).foregroundStyle(Palette.fg)
        }
        .accessibilityElement(children: .combine)
    }
}

/// A quiet centred line inside a page.
struct SettingsNoteLine: View {
    let text: String

    var body: some View {
        Text(text).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity)
    }
}

#if DEBUG
    #Preview("Normal") {
        AIPreview.page(.normal) { AIUsagePage(spending: AIPreview.spending, earlier: AIPreview.earlier) }
    }
    #Preview("Used up") {
        AIPreview.page(.usedUp) { AIUsagePage(spending: AIPreview.spending, earlier: AIPreview.earlier) }
    }
    #Preview("Unknown") { AIPreview.page(.unknown) { AIUsagePage() } }
    #Preview("Long names") {
        AIPreview.page(.long) { AIUsagePage(spending: AIPreview.spending, earlier: AIPreview.earlier) }
    }
    #Preview("Not read yet") { AIPreview.page(.empty) { AIUsagePage() } }
#endif
