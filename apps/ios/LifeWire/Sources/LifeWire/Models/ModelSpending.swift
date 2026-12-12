import Foundation
import Wire

public enum SpendProvider: String, UnknownTolerant, Sendable {
    case openrouter, allmodels, elevenlabs, claude, codex, describer, apple, speech, apify
    case webSearch = "web_search"
    case unknown

    public var name: String {
        switch self {
        case .openrouter: "OpenRouter"
        case .allmodels: "allmodels.io"
        case .elevenlabs: "ElevenLabs"
        case .claude: "Claude"
        case .codex: "Codex"
        case .describer: "Photos"
        case .apple: "the arrival reader"
        case .speech: "speech"
        case .apify: "Apify"
        case .webSearch: "Web search"
        case .unknown: "Another provider"
        }
    }

    /// Runs on his computer at $0: one row, "On your computer".
    var isOnThisMac: Bool { self == .describer || self == .apple || self == .speech }
}

public enum SpendKind: String, UnknownTolerant, Sendable {
    case night, daytime, agents
    case webSearch = "web_search"
    case apify, voice
    case unknown

    var name: String {
        switch self {
        case .night: "The night"
        case .daytime: "Daytime readers"
        case .agents: "Work on your matters"
        case .webSearch: "Web search"
        case .apify: "Apify"
        case .voice: "Voice"
        case .unknown: "Other"
        }
    }

    /// The tools his matters are worked with (his agents' searches and Apify runs): their row says what for.
    var isForMatters: Bool { self == .webSearch || self == .apify }
}

public struct SpendAmount: Decodable, Sendable, Equatable {
    public let amount: Double
}

public struct TokenSpending: Decodable, Sendable, Equatable {
    private enum CodingKeys: String, CodingKey {
        case tokens = "tokens"
        case estimatedListPriceCost = "equivalent"
        case hasCompleteCostData = "reported"
    }

    public let tokens: Int
    public let estimatedListPriceCost: SpendAmount
    public let hasCompleteCostData: Bool

    internal var listPriceDescription: String {
        SpendWords.listPrice(estimatedListPriceCost.amount, complete: hasCompleteCostData, showNotBilled: true)
    }

    internal func words(on plan: String? = nil) -> String {
        SpendWords.tokens(tokens) + (plan.map { " on \($0)" } ?? "") + ", " + listPriceDescription
    }
}

/// A registered agent's current session (`read_registered_agents`' `spending`): its tokens, on whose plan, since when.
public struct AgentSpending: Decodable, Sendable, Equatable {
    public let spent: TokenSpending
    public let provider: SpendProvider
    public let since: Date?

    private enum Key: String, CodingKey { case provider, since }

    public init(from decoder: any Decoder) throws {
        spent = try TokenSpending(from: decoder)
        let container = try decoder.container(keyedBy: Key.self)
        provider = try container.decode(SpendProvider.self, forKey: .provider)
        since = try container.decodeIfPresent(Date.self, forKey: .since)
    }
}

extension RegisteredAgent {
    /// Session usage since the last runtime switch, when available.
    public func spendingLine(locale: Locale = .current, timeZone: TimeZone = .current) -> String? {
        guard let spending, spending.spent.tokens > 0 || !spending.spent.hasCompleteCostData else { return nil }
        let since = spending.since.map {
            ", since " + $0.formatted(Date.FormatStyle(locale: locale, timeZone: timeZone).day().month(.abbreviated))
        }
        return "This session\(since ?? ""): " + spending.spent.words(on: spending.provider.name)
    }
}

extension Matter {
    /// Usage since the matter opened, including partially priced work.
    public var spendingLine: String? {
        guard let spending, spending.tokens > 0 || !spending.hasCompleteCostData else { return nil }
        return "Since it opened: " + spending.words()
    }
}

/// Shared cost and token wording for the spending, matter and agent pages.
public enum SpendWords {
    /// A known subtotal is a lower bound. Never round it up or imply a missing amount was zero.
    internal static func knownCost(_ amount: Double, complete: Bool) -> String {
        if complete { return dollars(amount) }
        if amount <= 0 { return "Cost unavailable" }
        let centsPerDollar: Double = 100
        if amount < 1 / centsPerDollar { return "More than $0" }
        return "At least " + dollars((amount * centsPerDollar).rounded(.down) / centsPerDollar)
    }

    /// Display small positive charges separately from zero.
    public static func dollars(_ amount: Double) -> String {
        if amount <= 0 { return "$0" }
        if amount < 0.005 { return "< $0.01" }
        return amount.formatted(.currency(code: "USD").locale(Locale(identifier: "en_US")))
    }

    /// Abbreviate token counts to thousands or millions.
    public static func tokens(_ count: Int) -> String {
        if count < 1000 { return "\(count) tokens" }
        if count < 100_000 { return "\(Int((Double(count) / 1000).rounded())) k tokens" }
        let millions = (Double(count) / 1_000_000).formatted(
            .number.precision(.fractionLength(1)).locale(Locale(identifier: "en_US")))
        return millions + " M tokens"
    }

    internal static func listPrice(_ amount: Double, complete: Bool, showNotBilled: Bool = false) -> String {
        let price: String = amount < 1 ? dollars(amount) : "$\(Int(amount.rounded()))"
        let estimate: String = complete ? "≈ " + price : knownCost(amount, complete: false)
        return estimate + " at list price" + (showNotBilled ? ", not billed" : "")
            + (complete ? "" : ", incomplete cost data")
    }
}

public struct SpendLine: Sendable, Equatable, Identifiable {
    public let title: String
    public let value: String
    public var detail: String?
    public var share: Double?
    public var isZero = false
    /// The matter it opens, if any.
    public var opens: String?

    public var id: String { opens ?? title }
}

public struct SpendSection: Sendable, Equatable {
    public let label: String
    public let lines: [SpendLine]
}

/// `read_model_spending`: his current month, billed and his plans' tokens apart.
public struct ModelSpending: Decodable, Sendable, Equatable, ParsedRead, NamesParties {
    public struct Top: Decodable, Sendable, Equatable {
        public let id: String
        public let name: String
        public let spent: TokenSpending

        private enum Key: String, CodingKey { case id, matter }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: Key.self)
            id = try container.decode(String.self, forKey: .id)
            name = try container.decode(String.self, forKey: .matter)
            spent = try TokenSpending(from: decoder)
        }
    }

    public let today, month: SpendAmount
    public let days: [DailyModelCost]
    public let byProvider: [ModelCostByProvider]
    public let byKind: [ModelCostByKind]
    /// Voice work not settled when its day was written, not counted: the month is a floor.
    public let unsettled: Int
    public let topMatters: [Top]
    public let observedAt: Date

    public var parties: [Party] { [] }

    public func monthName(locale: Locale = .current) -> String {
        (days.first.flatMap { Self.date($0.day) } ?? observedAt).formatted(
            Date.FormatStyle(locale: locale, timeZone: .gmt).month(.wide))
    }

    public func dayLabel(_ day: String, locale: Locale = .current) -> String {
        Self.date(day)?.formatted(Date.FormatStyle(locale: locale, timeZone: .gmt).day().month(.abbreviated)) ?? day
    }

    private static func date(_ day: String) -> Date? { try? Date(day + "T12:00:00Z", strategy: .iso8601) }

    /// Keep metered charges and estimated plan costs in separate sections.
    public var sections: [SpendSection] {
        let meteredUsageCost: [SpendLine] = byProvider.filter { $0.meteredUsageCost != nil && !$0.provider.isOnThisMac }
            .sorted { ($0.meteredUsageCost?.amount ?? 0) > ($1.meteredUsageCost?.amount ?? 0) }
            .map { row in
                let amount: Double = row.meteredUsageCost?.amount ?? 0
                return SpendLine(
                    title: row.provider.name, value: SpendWords.knownCost(amount, complete: row.hasCompleteCostData),
                    detail: row.hasCompleteCostData ? nil : "Incomplete cost data",
                    share: month.amount > 0 ? amount / month.amount : nil,
                    isZero: amount <= 0)
            }
        let onMac: [ModelCostByProvider] = byProvider.filter(\.provider.isOnThisMac)
        let mac: [SpendLine] = onMac.isEmpty ? [] : [onThisMac(onMac)]
        let plans = byProvider.compactMap { row in
            row.estimatedListPriceCost.map {
                SpendLine(
                    title: row.provider.name, value: SpendWords.tokens(row.tokens ?? 0),
                    detail: SpendWords.listPrice($0.amount, complete: row.hasCompleteCostData))
            }
        }
        let order: [SpendKind] = SpendKind.allCases
        // Voice work not settled yet shows on a Voice row even before any of it settled.
        let voice = ModelCostByKind(
            kind: .voice, meteredUsageCost: SpendAmount(amount: 0), estimatedListPriceCost: nil, tokens: nil)
        let held: [ModelCostByKind] = byKind + (unsettled > 0 && !byKind.contains { $0.kind == .voice } ? [voice] : [])
        // The agents run on his plans: a plan's unreported turn makes their list price a floor too.
        let isPlanUnreported: Bool = byProvider.contains { $0.estimatedListPriceCost != nil && !$0.hasCompleteCostData }
        let kinds: [SpendLine] = held.sorted { order.firstIndex(of: $0.kind) ?? 0 < order.firstIndex(of: $1.kind) ?? 0 }
            .map { kind in
                guard let meteredUsageCost = kind.meteredUsageCost else {
                    // An older Life sends no list price for them: their tokens alone, never "≈ $0".
                    let price: String? = kind.estimatedListPriceCost.map {
                        SpendWords.listPrice($0.amount, complete: !isPlanUnreported, showNotBilled: true)
                    }
                    return SpendLine(
                        title: kind.kind.name, value: SpendWords.tokens(kind.tokens ?? 0),
                        detail: price ?? "Not billed")
                }
                return SpendLine(
                    title: kind.kind.name,
                    value: SpendWords.knownCost(
                        meteredUsageCost.amount, complete: kind.kind != .voice || unsettled == 0),
                    detail: kind.kind == .voice && unsettled > 0
                        ? "\(unsettled) not settled yet" : kind.kind.isForMatters ? "for your matters" : nil,
                    isZero: meteredUsageCost.amount <= 0)
            }
        let matters: [SpendLine] = topMatters.map { row in
            SpendLine(
                title: row.name, value: SpendWords.tokens(row.spent.tokens),
                detail: row.spent.listPriceDescription, opens: row.id)
        }
        return [
            SpendSection(label: "Metered usage by provider", lines: meteredUsageCost + mac),
            SpendSection(label: "Plans", lines: plans),
            SpendSection(label: "By kind, this month", lines: kinds),
            SpendSection(label: "Matters Life worked on most", lines: matters),
        ].filter { !$0.lines.isEmpty }
    }

    private func onThisMac(_ rows: [ModelCostByProvider]) -> SpendLine {
        let amount: Double = rows.reduce(0) { $0 + ($1.meteredUsageCost?.amount ?? 0) }
        let names: String = rows.map(\.provider.name).joined(separator: ", ")
        return SpendLine(
            title: "On your computer",
            value: SpendWords.knownCost(amount, complete: rows.allSatisfy(\.hasCompleteCostData)),
            detail: names.prefix(1).uppercased() + names.dropFirst(), isZero: amount <= 0)
    }
}
