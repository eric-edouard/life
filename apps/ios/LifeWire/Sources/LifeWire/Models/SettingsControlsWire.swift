import Foundation

/// Request for `remove_messaging_network`.
public struct NetworkRemoveRequest: Encodable, Sendable, Equatable {
    public let network: String
    public let confirmed: Bool

    public init(network: String, confirmed: Bool = true) {
        self.network = network
        self.confirmed = confirmed
    }
}

/// Reply from `remove_messaging_network`.
public struct NetworkRemoveReply: Decodable, Sendable, Equatable {
    public let network: String
    public let label: String
    public let removed: Bool
    public let logoutWarning: String?

    public init(network: String, label: String, removed: Bool, logoutWarning: String? = nil) {
        self.network = network
        self.label = label
        self.removed = removed
        self.logoutWarning = logoutWarning
    }
}

/// Request for `estimate_history`.
public struct HistoryEstimateRequest: Encodable, Sendable, Equatable {
    public let from: String

    public init(from: String) {
        self.from = from
    }
}

/// Reply from `estimate_history`.
public struct HistoryEstimate: Decodable, Sendable, Equatable {
    public let from: String
    public let hours: Double
    public let tokens: Int
    public let usd: Double?
    public let engine: String
    public let engineLabel: String
    public let isBilled: Bool
    public let earliest: String?
    public let countingSources: [String]
    public let readySources: Int

    public init(
        from: String, hours: Double, tokens: Int, usd: Double? = nil, engine: String, engineLabel: String,
        isBilled: Bool, earliest: String? = nil, countingSources: [String] = [], readySources: Int = 0
    ) {
        self.from = from
        self.hours = hours
        self.tokens = tokens
        self.usd = usd
        self.engine = engine
        self.engineLabel = engineLabel
        self.isBilled = isBilled
        self.earliest = earliest
        self.countingSources = countingSources
        self.readySources = readySources
    }

    /// Formatted duration parts matching `ui-proposals.html` (never "0 hours" when tokens > 0).
    public var durationDisplay: (prefix: String, figure: String) {
        if hours < 1 { return ("Takes under", "1 hour") }
        let rounded = max(1, Int(hours.rounded()))
        return ("Takes about", rounded == 1 ? "1 hour" : "\(rounded) hours")
    }

    /// Formatted cost figure matching `ui-proposals.html` (never "$0" or "$0.00" when tokens > 0).
    public var costDisplay: (prefix: String, figure: String, note: String) {
        guard isBilled, let usd else {
            return ("Costs", "No extra", "In your \(engineLabel) plan")
        }
        let figure: String =
            if usd < 0.01 { "< $0.01" } else if usd >= 10 { "$\(Int(usd.rounded()))" } else {
                String(format: "$%.2f", usd)
            }
        return ("Costs about", figure, "On \(engineLabel)")
    }
}
