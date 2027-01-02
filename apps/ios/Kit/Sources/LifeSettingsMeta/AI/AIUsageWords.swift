import Foundation
import LifeWire
import LifeNavigation

// What the AI usage pages say of an account, a month and a limit, from Life's reads alone. What a read leaves out is
// "Unknown", never 0.

extension AccountShare {
    /// "Ask Life and agents".
    public var jobWords: String { Self.words(jobs) ?? "Not in use" }

    /// What is left: "62%", "$14.20", "Used up", "Unknown". `isAmount`: "left" follows it.
    public var figure: (words: String, isAmount: Bool) {
        if isUsedUp { return ("Used up", false) }
        if let credit { return (credit.words, true) }
        return left.map { ("\(Self.percent($0))%", true) } ?? ("Unknown", false)
    }

    public func foot(now: Date, calendar: Calendar = .current) -> String? {
        if credit != nil { return "Pay as you go" }
        if needsAccess { return "Permission needed" }
        return Self.reset(resetsAt, now: now, calendar: calendar)
    }

    public static func percent(_ left: Double) -> Int { Int((left * 100).rounded()) }

    /// "Resets at 18:00" today, "Resets Friday" this week, else "Resets 6 January".
    public static func reset(_ at: Date?, now: Date, calendar: Calendar = .current) -> String? {
        guard let at, at > now else { return nil }
        if calendar.isDate(at, inSameDayAs: now) {
            return "Resets at \(at.formatted(style(calendar).hour().minute()))"
        }
        let isThisWeek = at.timeIntervalSince(now) < 6 * 86_400
        return "Resets \(isThisWeek ? at.formatted(style(calendar).weekday(.wide)) : day(at, calendar: calendar))"
    }

    /// "6 January".
    public static func day(_ at: Date, calendar: Calendar = .current) -> String {
        at.formatted(style(calendar).day().month(.wide))
    }

    private static func style(_ calendar: Calendar) -> Date.FormatStyle {
        Date.FormatStyle(
            locale: calendar.locale ?? .autoupdatingCurrent, calendar: calendar, timeZone: calendar.timeZone)
    }

    private static func words(_ jobs: [Job]) -> String? {
        guard !jobs.isEmpty else { return nil }
        let names = jobs.enumerated().map { index, job in
            switch job {
            case .memory: index == 0 ? "Memory" : "memory"
            case .askLife: "Ask Life"
            case .agents: index == 0 ? "Agents" : "agents"
            }
        }
        return names.count < 3
            ? names.joined(separator: " and ")
            : "\(names.dropLast().joined(separator: ", ")) and \(names[names.count - 1])"
    }

    /// What a used-up account stops: "Ask Life and agents are paused, not memory." Nil when none is used up. The backup
    /// serves Ask Life alone, so his agents wait whatever it is.
    public static func paused(_ shares: [AccountShare], in overview: AIAccountsOverview) -> String? {
        let dry = shares.filter(\.isUsedUp).flatMap(\.jobs)
        let backup = BackupAI(overview)
        let goesOn = dry.contains(.askLife) && backup.takesOver ? backup.name : nil
        let stopped = goesOn == nil ? dry : dry.filter { $0 != .askLife }
        let relay = goesOn.map { "Ask Life uses your backup, \($0)." }
        guard let who = words(stopped) else { return relay }
        let verb = stopped.count > 1 || stopped == [.agents] ? "are" : "is"
        let isMemoryFine = !stopped.contains(.memory) && shares.contains { $0.jobs == [.memory] && ($0.left ?? 0) > 0 }
        return ["\(who) \(verb) paused\(isMemoryFine ? ", not memory" : "").", relay].compactMap(\.self)
            .joined(separator: " ")
    }

    /// The account to offer when the agents' is used up: signed in, known to have room; his backup first, then the one
    /// with most left.
    public static func offer(
        _ shares: [AccountShare], in overview: AIAccountsOverview, choices: [Setting.Choice],
        spending: ModelSpending? = nil
    ) -> (id: String, name: String)? {
        guard shares.contains(where: { $0.isUsedUp && $0.jobs.contains(.agents) }) else { return nil }
        let open = all(overview, spending: spending, choices: choices).compactMap { share -> (AccountShare, Double)? in
            guard let left = share.left, left > 0.01, share.id != memoryID, share.id != overview.agents.instanceId,
                choices.contains(where: { $0.agent?.instanceId == share.id })
            else { return nil }
            return (share, BackupAI(overview).id == share.id ? 2 : left)
        }
        return open.max { $0.1 < $1.1 }.map { ($0.0.id, $0.0.name) }
    }
}

extension AIAccountsOverview {
    /// Why Ask Life and his agents run on nothing, as the computer declares it, whatever accounts he has; nil while
    /// they are on (Android's `AiOverview.offWords`).
    public var offWords: String? {
        switch askLife.setup {
        case nil: nil
        case .needed: "Not set up yet"
        case .paused: "Automatic work is off"
        case .unknown: "Off"
        }
    }
}

extension AIAccountsOverview.Agents {
    /// "Claude, Opus", or why his agents have no account yet.
    public var effectiveWords: String {
        guard hasNoAccount == true else { return effective.replacing(" · ", with: ", ") }
        return effective == "No account" ? "No account yet" : "Not chosen yet"
    }
}

extension AIAccountsOverview.AskLife {
    /// "Claude, Opus 4.7, High", or why Ask Life has no account yet.
    public var effectiveWords: String {
        guard hasNoAccount == true else { return effective.replacing(" · ", with: ", ") }
        return effective == "No account" ? "No account yet" : "Not chosen yet"
    }
}

/// Pure display projection for the unified AI models Settings page (`AgentAIPage`), testable in Kit without UI.
public struct AgentModelSummary: Equatable, Sendable {
    public struct SwitchNote: Equatable, Sendable {
        public let text: String
        public let isFailed: Bool
    }

    public let askLifeResolved: String
    public let agentsResolved: String
    public let isAskLifeCustom: Bool
    public let askLifeSwitchNote: SwitchNote?
    public let statusNotes: [String]

    public init(settings: SettingsView, mainSession: MainSessionStatus? = nil) {
        let overview = settings.aiOverview
        let agentSetting = settings.setting(SettingsMap.agentAI)
        let askSetting = settings.setting(SettingsMap.askLifeAI)
        let choices = agentSetting?.choices ?? []
        let agentSelection = agentSetting.flatMap { AISelection($0.value) }
        let askSelection = askSetting.flatMap { AISelection($0.value) }
        let isCustom = askSelection != nil
        self.isAskLifeCustom = isCustom

        let liveAskLife: String? = {
            let model = mainSession?.model?.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let model, !model.isEmpty else { return nil }
            let provider = mainSession?.providerName?.trimmingCharacters(in: .whitespacesAndNewlines)
            let effort = mainSession?.effort?.trimmingCharacters(in: .whitespacesAndNewlines)
            let parts = [
                provider?.isEmpty == false ? provider : nil,
                model,
                effort.flatMap { $0.isEmpty ? nil : "\($0.lowercased()) effort" },
            ].compactMap(\.self)
            return parts.joined(separator: ", ")
        }()

        let overviewAsk = overview.map { $0.offWords ?? $0.askLife.effectiveWords }
        self.askLifeResolved =
            liveAskLife
            ?? (overviewAsk?.isEmpty == false ? overviewAsk : nil)
            ?? askSelection?.words(in: choices)
            ?? agentSelection?.words(in: choices)
            ?? "Unknown"

        let overviewAgents = overview.map { $0.offWords ?? $0.agents.effectiveWords }
        self.agentsResolved =
            (overviewAgents?.isEmpty == false ? overviewAgents : nil)
            ?? agentSelection?.words(in: choices)
            ?? "Unknown"

        if let activeSwitch = mainSession?.pendingSwitch ?? overview?.askLife.switch {
            let reason = activeSwitch.reason.trimmingCharacters(in: .whitespacesAndNewlines)
            if activeSwitch.status == .failed {
                let text =
                    reason.isEmpty
                    ? "Could not switch to \(activeSwitch.target)."
                    : "Could not switch to \(activeSwitch.target): \(reason)"
                self.askLifeSwitchNote = SwitchNote(text: text, isFailed: true)
            } else {
                let text =
                    reason.isEmpty
                    ? "Switching to \(activeSwitch.target) on your next message."
                    : "Switching to \(activeSwitch.target) on your next message: \(reason)"
                self.askLifeSwitchNote = SwitchNote(text: text, isFailed: false)
            }
        } else {
            self.askLifeSwitchNote = nil
        }

        var notes: [String] = []
        for note in [overview?.askLife.status, overview?.agents.status].compactMap(\.self)
        where !note.isEmpty && !notes.contains(note) {
            notes.append(note)
        }
        self.statusNotes = notes
    }

    /// Concise detail for the AI usage list row.
    public var rowSummary: String {
        guard isAskLifeCustom, askLifeResolved != agentsResolved else { return agentsResolved }
        return "\(agentsResolved). Ask Life: \(askLifeResolved)"
    }
}

/// What an account keeps of what it reads, and how it is paid.
public struct AccountTerms: Sendable, Equatable {
    public let dataKept: String
    public let price: String

    /// By a memory AI's stored value, or by T3's driver of an agents' account.
    /// For OpenRouter (`openrouter` or `pi`), `openRouterRetention` decides `dataKept` from the chosen model.
    public init(_ provider: String?, openRouterRetention: OpenRouterRetention? = nil) {
        (dataKept, price) =
            switch provider {
            case "openrouter", "pi": (Self.words(for: openRouterRetention), "Pay as you go")
            case "claude", "codex", "claudeAgent": ("Set by your plan", "Included in your plan")
            default: ("Unknown", "Unknown")
            }
    }

    public var isPayAsYouGo: Bool { price == "Pay as you go" }

    private static func words(for retention: OpenRouterRetention?) -> String {
        switch retention {
        case .nothing: "Not normally stored"
        case .flagged, .noPromise: "May keep a copy"
        case .unknown, nil: "Unknown"
        }
    }
}

extension SettingsView {
    /// Active pause for memory or agents, if any.
    public func openRouterPause(for use: OpenRouterPause.Use) -> OpenRouterPause? {
        openRouterPauses?.first { $0.use == use }
    }

    /// Retention of the currently chosen OpenRouter model for memory or agents.
    public func openRouterRetention(for use: OpenRouterPause.Use) -> OpenRouterRetention {
        let catalog = openRouterModels ?? []
        switch use {
        case .memory:
            let currentId = setting(SettingsMap.openRouterModel)?.value.text
            if let currentId, !currentId.isEmpty {
                return OpenRouterPickerCatalog.memoryModels(from: catalog, currentId: currentId)
                    .first { $0.savedId == currentId }?.retention ?? .unknown
            }
            return catalog.first(where: \.isRecommended)?.retention ?? .unknown
        case .agents:
            let choices = setting(SettingsMap.agentAI)?.choices ?? []
            let piOptions = choices.compactMap(\.agent).filter { $0.instanceId == AIAccountChangeRequest.openRouter }
            let chosenId = setting(SettingsMap.agentAI).flatMap { AISelection($0.value) }?.model
            let models = OpenRouterPickerCatalog.agentModels(from: piOptions, catalog: catalog, currentId: chosenId)
            let chosen =
                chosenId.flatMap { id in models.first { $0.savedId == id } }
                ?? (chosenId == nil ? models.first : nil)
            return chosen?.retention ?? .unknown
        case .unknown:
            return .unknown
        }
    }

    /// Combined OpenRouter retention across whichever uses (`buildsMemory`, `runsAgents`) are active on OpenRouter.
    public func openRouterRetention(buildsMemory: Bool, runsAgents: Bool) -> OpenRouterRetention {
        var states: [OpenRouterRetention] = []
        if buildsMemory { states.append(openRouterRetention(for: .memory)) }
        if runsAgents { states.append(openRouterRetention(for: .agents)) }
        if states.contains(where: \.mayKeepCopy) { return .noPromise }
        if states.isEmpty || states.contains(.unknown) { return .unknown }
        return .nothing
    }
}

extension ModelSpending.Amount {
    /// "$5.80".
    public var words: String { words(digits: 2) }
    /// "$20", its cents only when it has some.
    public var short: String { words(digits: amount == amount.rounded() ? 0 : 2) }

    private func words(digits: Int) -> String {
        amount.formatted(.currency(code: currency).presentation(.narrow).precision(.fractionLength(digits)))
    }

    public static func dollars(_ amount: Double) -> Self { Self(amount: amount, currency: "USD") }
}

/// One month of Life's own use, memory and agents apart. Nil: unknown.
public struct AIMonth: Sendable, Equatable, Identifiable {
    public var id: Date { start }
    public let start: Date
    public let memory: Int?
    public let agents: Int?

    /// `spending` nil: the read failed.
    public init(start: Date, spending: ModelSpending?) {
        self.start = start
        memory = spending.flatMap { Self.tokens($0, of: ["night", "daytime"]) }
        agents = spending.flatMap { Self.tokens($0, of: ["agents"]) }
    }

    /// No row: nothing ran. A row without a count: unknown.
    private static func tokens(_ spending: ModelSpending, of kinds: Set<String>) -> Int? {
        guard let all = spending.byKind else { return nil }
        let rows = all.filter { kinds.contains($0.kind) }
        let counted = rows.compactMap(\.tokens)
        return rows.isEmpty ? 0 : counted.isEmpty ? nil : counted.reduce(0, +)
    }

    /// Oldest first, from the first month Life was used.
    public static func shown(_ months: [AIMonth]) -> [AIMonth] {
        Array(months.sorted { $0.start < $1.start }.drop { ($0.memory ?? 0) + ($0.agents ?? 0) == 0 })
    }

    /// `YYYY-MM`, as Life names a month.
    public static func key(_ start: Date, calendar: Calendar = .current) -> String {
        let parts = calendar.dateComponents([.year, .month], from: start)
        return String(format: "%04d-%02d", parts.year ?? 0, parts.month ?? 0)
    }

    /// "21 million tokens".
    public static func words(_ tokens: Int?) -> String {
        guard let tokens else { return "Unknown" }
        let (count, unit) =
            tokens >= 1_000_000
            ? (Double(tokens) / 1_000_000, " million")
            : tokens >= 1000 ? (Double(tokens) / 1000, " thousand") : (Double(tokens), "")
        return "\(count.formatted(.number.precision(.fractionLength(0...(count < 10 ? 1 : 0)))))\(unit) tokens"
    }
}

/// This month's dollars charged, day by day, as the spending limit counts them.
public struct MonthSpending: Sendable, Equatable {
    public struct Point: Sendable, Equatable {
        public let day: Int
        public let total: Double
    }

    public let points: [Point]
    public let spent: Double
    /// About what the month ends at; nil in its first days.
    public let end: Double?
    public let today: Int
    public let days: Int
    /// A charge came without its amount: the sum is the least it can be.
    public let isFloor: Bool

    public init?(_ spending: ModelSpending?, now: Date, calendar: Calendar = .current) {
        guard let spending, let month = spending.month?.amount,
            let length = calendar.range(of: .day, in: .month, for: now)?.count
        else { return nil }
        var total = 0.0
        points = (spending.days ?? []).sorted { $0.day < $1.day }.compactMap { day in
            total += day.meteredUsageCost.amount
            return Int(day.day.suffix(2)).map { Point(day: $0, total: total) }
        }
        let router = spending.openRouter?.memoryAndVoice
        (spent, today, days) = (month, calendar.component(.day, from: now), length)
        // Life's own figure covers memory and voice: what else was charged so far is added as it stands.
        end = router.flatMap { router in
            router.monthEnd.map { max(month, month - router.meteredUsageCost.amount + $0.amount) }
        }
        isFloor = router?.hasCompleteCostData == false
    }

    /// "$5.80 spent".
    public var words: String { "\(isFloor ? "At least " : "")\(ModelSpending.Amount.dollars(spent).words) spent" }
    public var endWords: String? {
        end.map { "about \(ModelSpending.Amount.dollars(max(1, $0.rounded())).short) by month end" }
    }
}

/// The quick amounts of the spending limit, his own in place of the nearest one.
public enum SpendingLimits {
    public static func amounts(with own: Double?) -> [Double] {
        var amounts: [Double] = [10, 20, 40]
        if let own, !amounts.contains(own),
            let nearest = amounts.indices.min(by: { abs(amounts[$0] - own) < abs(amounts[$1] - own) })
        {
            amounts[nearest] = own
        }
        return amounts.sorted()
    }

    /// Whether Life pays by use now, so the limit counts something: nil when what it was charged is unknown.
    public static func isCounting(providers: [String?], spending: ModelSpending?) -> Bool? {
        if providers.contains(where: { AccountTerms($0).isPayAsYouGo }) { return true }
        guard let month = spending?.month?.amount else { return nil }
        return month > 0
    }

    /// "$5.80 of $20 this month". `limit` null: none; nil: unknown.
    public static func words(spent: Double?, limit: SettingValue?) -> String {
        guard let limit else { return "Unknown" }
        let spent = spent.map { ModelSpending.Amount.dollars($0).words }
        guard let cap = limit.amount.map({ ModelSpending.Amount.dollars($0).short }) else {
            return spent.map { "\($0) this month, no limit" } ?? "No limit"
        }
        return spent.map { "\($0) of \(cap) this month" } ?? "\(cap) a month"
    }

    /// An amount as he types it, in his own number format; nil when it isn't one.
    public static func typed(_ words: String) -> Double? {
        let bare = words.replacing("$", with: "").replacing("%", with: "").trimmingCharacters(in: .whitespaces)
        do {
            let amount = try Double(bare) ?? Double(bare, format: .number)
            return amount.isFinite && amount >= 0 ? amount : nil
        } catch {
            return nil
        }
    }

    /// One tap more or less of a limit: tenths below 1 when it goes there, a quarter hour for minutes.
    public static func step(_ value: Double, up: Bool, in range: ClosedRange<Double>) -> Double {
        let isFine = range.lowerBound > 0 && range.lowerBound < 1 && (up ? value < 1 : value <= 1)
        let size = isFine ? 0.1 : range.upperBound >= 1000 ? 15 : 1
        let next = ((value + (up ? size : -size)) * 10).rounded() / 10
        return min(range.upperBound, max(range.lowerBound, next))
    }
}
