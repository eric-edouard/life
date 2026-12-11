import Foundation

/// The served design catalog: the thread's basics and the components the phone draws, as data. Both the server and this
/// decoder read the same bundled files, and `records/design-catalog.test.ts` decisions the components one.
public struct DesignCatalog: Decodable, Equatable, Sendable, ParsedRead, NamesParties, VersionedRead {
    /// The building blocks this build draws (`records/design-catalog.ts`, `BLOCKS_VERSION = 2`, A2UI v1.0): a catalog
    /// that needs newer ones is refused whole, and the phone keeps its last good catalog.
    public static let blocks = 2

    private struct Basic: Decodable, Sendable {
        let description: String
        let `default`: String
        let min: Double?
        let max: Double?
        let choices: [String]?
        let hexPair: Bool?

        func allows(_ value: String) -> Bool {
            if let choices {
                return choices.contains(value)
                    || (hexPair == true && value.wholeMatch(of: /#[0-9a-fA-F]{6}\/#(?:[0-9a-fA-F]{6})/) != nil)
            }
            guard value.wholeMatch(of: /[0-9]+(?:\.[0-9]+)?/) != nil,
                let number = Double(value), let min, let max
            else { return false }
            return min <= number && number <= max
        }
    }

    /// The bundled catalog: the fallback every phone ships, refreshed from the live one whenever a Swift building-block
    /// PR or a release is built.
    private struct Bundled: Decodable, Sendable {
        let blocks: Int
        let components: [String: CatalogEntry]
    }

    private static let bundled: Bundled = {
        guard let url = Bundle.module.url(forResource: "design-catalog", withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let bundled = try? JSONDecoder().decode(Bundled.self, from: data)
        else { preconditionFailure("design-catalog.json is not in this build") }
        return bundled
    }()

    private static let definitions: [String: Basic] = {
        guard let url = Bundle.module.url(forResource: "design-basics", withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let definitions = try? JSONDecoder().decode([String: Basic].self, from: data)
        else { preconditionFailure("design-basics.json is not in this build") }
        return definitions
    }()

    /// One thread basic as his Settings' Text and spacing shows it: Life's words for it, its bounds or choices.
    public struct BasicDefinition: Sendable, Hashable, Identifiable {
        /// Its part of the page: a size, weight or line spacing of text; a gap; or his own messages' bubble.
        public enum Group: Sendable, CaseIterable { case text, spacing, messages }

        public var id: String { name }
        public let name: String
        public let description: String
        public let `default`: String
        public let min: Double?
        public let max: Double?
        public let choices: [String]?

        public var group: Group {
            if name.hasPrefix("owner.") { return .messages }
            return [".size", ".weight", ".lineSpacing"].contains { name.hasSuffix($0) } ? .text : .spacing
        }
    }

    /// Every basic this build draws, by name (so a part's size, weight and spacing sit together).
    public static let basicDefinitions: [BasicDefinition] = definitions.keys.sorted().compactMap { name in
        definitions[name].map {
            BasicDefinition(
                name: name, description: $0.description, default: $0.default, min: $0.min, max: $0.max,
                choices: $0.choices)
        }
    }

    public static func cacheKey(clientID: String) -> String { "read_design_catalog-\(clientID)" }

    public static let builtIn = DesignCatalog(
        version: nil, basics: definitions.mapValues(\.`default`), blocks: blocks,
        components: bundled.components, draft: bundled.components)

    public let version: String?
    public let basics: [String: String]
    public let blocks: Int
    /// The live components: what every screen but the design page draws.
    public let components: [String: CatalogEntry]
    /// The draft components: what a design change is shown as before it is published.
    public let draft: [String: CatalogEntry]
    public var parties: [Party] { [] }

    init(
        version: String?, basics: [String: String], blocks: Int = DesignCatalog.blocks,
        components: [String: CatalogEntry] = [:], draft: [String: CatalogEntry] = [:]
    ) {
        (self.version, self.basics, self.blocks, self.components, self.draft) =
            (version, basics, blocks, components, draft)
    }

    private enum CodingKeys: String, CodingKey {
        case basics, blocks, components, draft, version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // An older reader draws what this build knows: a catalog with no components is the basics alone.
        (version, basics, blocks) = (
            try c.decodeIfPresent(String.self, forKey: .version),
            try c.decode([String: String].self, forKey: .basics),
            try c.decodeIfPresent(Int.self, forKey: .blocks) ?? DesignCatalog.blocks
        )
        components = try c.decodeIfPresent([String: CatalogEntry].self, forKey: .components) ?? [:]
        draft = try c.decodeIfPresent([String: CatalogEntry].self, forKey: .draft) ?? components
    }

    public static func parsed(_ text: String) throws -> Self {
        guard let catalog = try? JSONDecoder().decode(Self.self, from: Data(text.utf8)) else {
            throw MCPError.failed("Life’s design catalog is not what this app reads.")
        }
        guard let version = catalog.version, !version.isEmpty,
            catalog.basics.count == definitions.count,
            definitions.allSatisfy({ name, definition in
                catalog.basics[name].map(definition.allows) == true
            }),
            catalog.blocks <= Self.blocks
        else {
            throw MCPError.failed("Life’s design catalog is not supported by this build.")
        }
        return catalog
    }

    public func value(_ name: String) -> String {
        guard let value = basics[name] ?? Self.builtIn.basics[name] else {
            preconditionFailure("no design basic named \(name)")
        }
        return value
    }
    public func number(_ name: String) -> Double {
        guard let number = Double(value(name)) else { preconditionFailure("\(name) is not a number") }
        return number
    }

    /// The entry a screen draws `name` with: the served one when this build can draw it, else the bundled one. One bad
    /// edit falls back for that component alone, never the whole screen.
    public func component(_ name: String) -> CatalogEntry? {
        if let served = components[name], served.isSupported, served.isBound { return served }
        return Self.builtIn.components[name]
    }
}
