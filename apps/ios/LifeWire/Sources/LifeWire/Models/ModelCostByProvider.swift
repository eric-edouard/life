public struct ModelCostByProvider: Decodable, Sendable, Equatable {
    private enum CodingKeys: String, CodingKey {
        case provider = "provider", meteredUsageCost = "billed"
        case estimatedListPriceCost = "equivalent", tokens = "tokens"
        case hasCompleteCostData = "reported"
    }

    public let provider: SpendProvider
    public let meteredUsageCost, estimatedListPriceCost: SpendAmount?
    public let tokens: Int?
    public let hasCompleteCostData: Bool
}
