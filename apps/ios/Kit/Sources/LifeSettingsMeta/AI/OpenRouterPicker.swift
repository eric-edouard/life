import Foundation
import LifeWire

/// One OpenRouter model ready for the picker, whether for memory (`openRouterModels`) or agents (T3's `pi` choices).
public struct OpenRouterPickerModel: Sendable, Equatable, Identifiable {
    public let id: String
    /// What gets written to the setting: catalog id for memory, T3's own `modelId` for agents.
    public let savedId: String
    /// The id in `openRouterModels`, sent as `acceptsRetention` when accepting a marked model.
    public let catalogId: String
    public let name: String
    public let maker: String
    public let tier: String
    public let priceMultiple: Double?
    public let inputPerM: Double?
    public let outputPerM: Double?
    public let contextLength: Int?
    public let hostCount: Int?
    public let hosts: [String]
    public let isRecommended: Bool
    public let retention: OpenRouterRetention
    public let isAccepted: Bool

    /// Non-nil only when tapping "Use <model>" must send `acceptsRetention`.
    public var acceptsRetentionId: String? { retention.mayKeepCopy ? catalogId : nil }

    public init(
        savedId: String, catalogId: String, name: String, maker: String, tier: String,
        priceMultiple: Double? = nil, inputPerM: Double? = nil, outputPerM: Double? = nil,
        contextLength: Int? = nil, hostCount: Int? = nil, hosts: [String] = [],
        isRecommended: Bool = false, retention: OpenRouterRetention = .unknown, isAccepted: Bool = false
    ) {
        self.id = savedId
        self.savedId = savedId
        self.catalogId = catalogId
        self.name = name
        self.maker = maker
        self.tier = tier
        self.priceMultiple = priceMultiple
        self.inputPerM = inputPerM
        self.outputPerM = outputPerM
        self.contextLength = contextLength
        self.hostCount = hostCount
        self.hosts = hosts
        self.isRecommended = isRecommended
        self.retention = retention
        self.isAccepted = isAccepted
    }

    public init(catalog: OpenRouterCatalogModel) {
        self.init(
            savedId: catalog.id,
            catalogId: catalog.id,
            name: catalog.name,
            maker: catalog.maker,
            tier: catalog.tier,
            priceMultiple: catalog.priceMultiple,
            inputPerM: catalog.inputPerM,
            outputPerM: catalog.outputPerM,
            contextLength: catalog.contextLength,
            hostCount: catalog.hostCount,
            hosts: catalog.hosts,
            isRecommended: catalog.isRecommended,
            retention: catalog.retention,
            isAccepted: catalog.isAccepted
        )
    }

    public init(agentOption: Setting.AgentOption, catalog: OpenRouterCatalogModel?) {
        let resolvedRetention =
            agentOption.retention != .unknown ? agentOption.retention : (catalog?.retention ?? .unknown)
        self.init(
            savedId: agentOption.modelId,
            catalogId: agentOption.openRouterModel ?? catalog?.id ?? agentOption.modelId,
            name: catalog?.name ?? agentOption.modelName,
            maker: catalog?.maker ?? "",
            tier: catalog?.tier ?? "unrated",
            priceMultiple: catalog?.priceMultiple,
            inputPerM: catalog?.inputPerM,
            outputPerM: catalog?.outputPerM,
            contextLength: catalog?.contextLength,
            hostCount: catalog?.hostCount,
            hosts: catalog?.hosts ?? [],
            isRecommended: catalog?.isRecommended ?? false,
            retention: resolvedRetention,
            isAccepted: agentOption.isAccepted || (catalog?.isAccepted ?? false)
        )
    }

    /// A saved model missing from the live list: keeps its own name with `.unknown` ("Couldn't check"), never Flash.
    public static func missing(id: String, name: String) -> Self {
        Self(savedId: id, catalogId: id, name: name, maker: "", tier: "unrated", retention: .unknown)
    }
}

/// Pure rules for OpenRouter model listing, grouping, gentle alternative selection, and copy.
public enum OpenRouterPickerCatalog {
    public static func memoryModels(
        from catalog: [OpenRouterCatalogModel], currentId: String?
    ) -> [OpenRouterPickerModel] {
        var list = catalog.map(OpenRouterPickerModel.init(catalog:))
        if let currentId, !currentId.isEmpty, !list.contains(where: { $0.savedId == currentId }) {
            list.append(.missing(id: currentId, name: currentId))
        }
        return list
    }

    /// Offers only models present in `options` (T3's `pi` choices), joined with `catalog` metadata when available.
    /// Never invents slugs. A saved `currentId` missing from `options` stays shown by its own name with `.unknown`.
    public static func agentModels(
        from options: [Setting.AgentOption], catalog: [OpenRouterCatalogModel], currentId: String?
    ) -> [OpenRouterPickerModel] {
        let byId = Dictionary(uniqueKeysWithValues: catalog.map { ($0.id, $0) })
        var list = options.map { option -> OpenRouterPickerModel in
            let catalogMatch =
                option.openRouterModel.flatMap { byId[$0] }
                ?? byId[option.modelId]
                ?? byId[strippedPrefix(option.modelId)]
            return OpenRouterPickerModel(agentOption: option, catalog: catalogMatch)
        }
        if let currentId, !currentId.isEmpty, !list.contains(where: { $0.savedId == currentId }) {
            let fallbackName = byId[currentId]?.name ?? byId[strippedPrefix(currentId)]?.name ?? currentId
            list.append(.missing(id: currentId, name: fallbackName))
        }
        return list
    }

    /// Models that report no routine storage come first in each group, preserving existing relative order within each bucket.
    public static func orderedForGroup(_ models: [OpenRouterPickerModel]) -> [OpenRouterPickerModel] {
        models.enumerated().sorted { lhs, rhs in
            let lRank = retentionRank(lhs.element.retention)
            let rRank = retentionRank(rhs.element.retention)
            return lRank != rRank ? lRank < rRank : lhs.offset < rhs.offset
        }.map(\.element)
    }

    private static func retentionRank(_ retention: OpenRouterRetention) -> Int {
        switch retention {
        case .nothing: 0
        case .flagged: 1
        case .noPromise: 2
        case .unknown: 3
        }
    }

    /// One gentle suggestion for a marked model: same tier, reports no routine storage; same maker first, then nearest price.
    public static func alternative(
        for model: OpenRouterPickerModel, in models: [OpenRouterPickerModel]
    ) -> OpenRouterPickerModel? {
        guard model.retention.mayKeepCopy else { return nil }
        let candidates = models.enumerated().filter { _, candidate in
            candidate.id != model.id && candidate.retention == .nothing && candidate.tier == model.tier
        }
        return candidates.min { lhs, rhs in
            let lSameMaker =
                !model.maker.isEmpty && lhs.element.maker.caseInsensitiveCompare(model.maker) == .orderedSame
            let rSameMaker =
                !model.maker.isEmpty && rhs.element.maker.caseInsensitiveCompare(model.maker) == .orderedSame
            if lSameMaker != rSameMaker { return lSameMaker }

            let lDist = priceDistance(from: model.priceMultiple, to: lhs.element.priceMultiple)
            let rDist = priceDistance(from: model.priceMultiple, to: rhs.element.priceMultiple)
            if lDist != rDist { return lDist < rDist }

            return lhs.offset < rhs.offset
        }?.element
    }

    private static func priceDistance(from target: Double?, to candidate: Double?) -> Double {
        switch (target, candidate) {
        case (let t?, let c?): abs(c - t)
        case (nil, let c?): c
        default: .greatestFiniteMagnitude
        }
    }

    public static func defaultHeading(_ retention: OpenRouterRetention) -> String {
        retention == .nothing ? "Recommended" : "Default"
    }

    public static func priceLine(_ model: OpenRouterPickerModel) -> String? {
        if model.isRecommended { return "Best value" }
        guard let mult = model.priceMultiple else { return nil }
        if mult < 0.95 { return "Cheaper than default" }
        if mult <= 1.05 { return "Same price as default" }
        if mult >= 10 { return "About \(Int(mult.rounded()))× the price" }
        return String(format: "About %.1f× the price", mult)
    }

    /// The model page has no list around it: the price names what it is compared with.
    public static func detailPriceLine(_ model: OpenRouterPickerModel) -> String? {
        priceLine(model)?.replacing("the price", with: "DeepSeek V4.1 Flash")
    }

    public static func retentionCopy(for retention: OpenRouterRetention) -> (title: String, body: String) {
        switch retention {
        case .nothing:
            (
                "Not normally stored",
                "Prompts and replies aren’t normally stored after processing. Content flagged as possible child sexual abuse material may be kept for review, reporting or legal obligations."
            )
        case .flagged:
            ("May keep a copy", "The company running it may keep any message to check for abuse.")
        case .noPromise:
            ("May keep a copy", "The company running it can hold on to what Life sends.")
        case .unknown:
            ("Couldn’t check", "Life couldn’t check whether this model keeps a copy right now.")
        }
    }

    /// Plain-English VoiceOver sentence for the retention picture; nil when `.unknown` (no picture claim).
    public static func pictureSpoken(for retention: OpenRouterRetention) -> String? {
        switch retention {
        case .nothing:
            "Example: while it works it sees lines like Dinner with Nadia on Friday and Rent is due; after it answers, your words aren’t normally stored."
        case .flagged, .noPromise:
            "Example: while it works it sees lines like Dinner with Nadia on Friday and Rent is due; after it answers, a copy of your words may stay."
        case .unknown:
            nil
        }
    }

    public static func pauseMessage(for pause: OpenRouterPause) -> String {
        switch pause.reason {
        case .retention:
            "\(pause.name) may now keep a copy. Life stopped using it."
        case .unchecked, .unknown:
            "Life couldn’t check whether \(pause.name) keeps a copy, and is trying again."
        }
    }

    private static func strippedPrefix(_ id: String) -> String {
        id.hasPrefix("openrouter/") ? String(id.dropFirst("openrouter/".count)) : id
    }
}
