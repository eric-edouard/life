import Foundation
import Wire

public enum SpendProvider: String, UnknownTolerant, Sendable {
    case openrouter, allmodels, elevenlabs, claude, codex, describer, apple, speech, apify
    case webSearch = "web_search"
    case unknown = "unknown"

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

    // Stored totals have no per-kind flag. Qualify only kinds this provider can bill.
    internal func canCharge(_ kind: SpendKind) -> Bool {
        switch self {
        case .webSearch: kind == .webSearch
        case .apify: kind == .apify
        case .elevenlabs, .speech: kind == .voice
        case .claude, .codex: false
        case .unknown: true
        default: kind == .night || kind == .daytime || (self == .openrouter && kind == .agents)
        }
    }

    internal var isOnThisMac: Bool { self == .describer || self == .apple || self == .speech }
}

public enum SpendKind: String, UnknownTolerant, Sendable {
    case night, daytime, agents
    case webSearch = "web_search"
    case apify, voice
    case unknown = "unknown"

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

    internal var isForMatters: Bool { self == .webSearch || self == .apify }
}

public struct SpendAmount: Decodable, Sendable, Equatable {
    public let amount: Double
}

public struct TokenSpending: Decodable, Sendable, Equatable {
    private enum CodingKeys: String, CodingKey {
        case tokens = "tokens", meteredUsageCost = "billed"
        case estimatedListPriceCost = "equivalent", hasCompleteCostData = "reported"
    }

    public let tokens: Int
    public let meteredUsageCost: SpendAmount?
    public let estimatedListPriceCost: SpendAmount
    public let hasCompleteCostData: Bool

    internal var hasUsage: Bool { tokens > 0 || (meteredUsageCost?.amount ?? 0) > 0 || !hasCompleteCostData }

    internal var costDescription: String {
        let complete: Bool = hasCompleteCostData
        let charge: String? = meteredUsageCost.map { SpendWords.knownCost($0.amount, complete: complete) + " metered" }
        if let charge, estimatedListPriceCost.amount == 0 { return charge }
        let plan: String = SpendWords.listPrice(estimatedListPriceCost.amount, complete: complete, showNotBilled: true)
        return charge.map { $0 + ", " + plan } ?? plan
    }

    internal func words(on plan: String? = nil) -> String {
        SpendWords.tokens(tokens) + (plan.map { " on \($0)" } ?? "") + ", " + costDescription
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
        guard let spending, spending.spent.hasUsage else { return nil }
        let since: String? = spending.since.map { start in
            ", since " + start.formatted(Date.FormatStyle(locale: locale, timeZone: timeZone).day().month(.abbreviated))
        }
        return "This session\(since ?? ""): " + spending.spent.words(on: spending.provider.name)
    }
}

extension Matter {
    /// Usage since the matter opened, including partially priced work.
    public var spendingLine: String? {
        guard let spending, spending.hasUsage else { return nil }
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
        let millions: String = (Double(count) / 1_000_000).formatted(
            .number.precision(.fractionLength(1)).locale(Locale(identifier: "en_US")))
        return millions + " M tokens"
    }

    internal static func listPrice(_ amount: Double, complete: Bool, showNotBilled: Bool = false) -> String {
        if !complete, amount == 0 { return "Cost unavailable" }
        if !complete { return knownCost(amount, complete: false) + " at list price, incomplete cost data" }
        let price: String = amount < 1 ? dollars(amount) : "$\(Int(amount.rounded()))"
        return "≈ \(price) at list price" + (showNotBilled ? ", not billed" : "")
    }
}

public struct SpendLine: Sendable, Equatable, Identifiable {
    public let title, value: String
    public var detail: String?
    public var share: Double?
    public var isZero = false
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
        public let id, name: String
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
    /// Pending Voice and Apify charges are excluded from monthly totals.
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
                    isZero: amount <= 0 && row.hasCompleteCostData)
            }
        let onMac: [ModelCostByProvider] = byProvider.filter(\.provider.isOnThisMac)
        let mac: [SpendLine] = onMac.isEmpty ? [] : [onThisMac(onMac)]
        let plans: [SpendLine] = byProvider.compactMap { row in
            guard let price = row.estimatedListPriceCost else { return nil }
            return SpendLine(
                title: row.provider.name, value: SpendWords.tokens(row.tokens ?? 0),
                detail: SpendWords.listPrice(price.amount, complete: row.hasCompleteCostData))
        }
        let incomplete = Set(byProvider.filter { !$0.hasCompleteCostData }.map(\.provider))
        var kinds: [SpendLine] = SpendKind.allCases.compactMap { kind in
            guard let row = byKind.first(where: { $0.kind == kind }) else { return nil }
            let settled: Bool = unsettled == 0 || (kind != .voice && kind != .apify)
            let complete: Bool = settled && !incomplete.contains { $0.canCharge(kind) }
            let plan: String? = row.estimatedListPriceCost.map { estimate in
                SpendWords.listPrice(
                    estimate.amount, complete: complete && incomplete.isDisjoint(with: [.claude, .codex]),
                    showNotBilled: true)
            }
            guard let cost = row.meteredUsageCost?.amount else {
                return SpendLine(
                    title: kind.name, value: SpendWords.tokens(row.tokens ?? 0),
                    detail: plan ?? (complete ? "Not billed" : "Cost unavailable"))
            }
            let note: String? = !settled ? "Voice or Apify costs pending" : kind.isForMatters ? "for your matters" : nil
            return SpendLine(
                title: kind.name, value: SpendWords.knownCost(cost, complete: complete),
                detail: row.estimatedListPriceCost?.amount == 0 ? note : plan ?? note, isZero: complete && cost == 0
            )
        }
        if unsettled > 0, !byKind.contains(where: { $0.kind == .voice || $0.kind == .apify }) {
            kinds.append(
                SpendLine(title: "Voice or Apify", value: "Cost unavailable", detail: "\(unsettled) not settled yet"))
        }
        let matters: [SpendLine] = topMatters.map { row in
            SpendLine(
                title: row.name, value: SpendWords.tokens(row.spent.tokens),
                detail: row.spent.costDescription, opens: row.id)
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
