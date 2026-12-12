public struct ModelCostByKind: Decodable, Sendable, Equatable {
    private enum CodingKeys: String, CodingKey {
        case kind = "kind", meteredUsageCost = "billed"
        case estimatedListPriceCost = "equivalent", tokens = "tokens"
    }

    public let kind: SpendKind
    public let meteredUsageCost, estimatedListPriceCost: SpendAmount?
    public let tokens: Int?
}
