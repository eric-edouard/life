public struct DailyModelCost: Decodable, Sendable, Equatable {
    private enum CodingKeys: String, CodingKey {
        case day = "day", meteredUsageCost = "billed"
    }

    /// `2026-11-01`, his local day.
    public let day: String
    public let meteredUsageCost: SpendAmount
}
