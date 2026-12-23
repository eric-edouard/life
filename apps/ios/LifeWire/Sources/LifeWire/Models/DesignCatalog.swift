import Foundation

/// The served design catalog: the thread's basics (typography, spacing, and owner bubble tokens) as data.
public struct DesignCatalog: Decodable, Equatable, Sendable, ParsedRead, NamesParties, VersionedRead {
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

    public static let builtIn = DesignCatalog(version: nil, basics: definitions.mapValues(\.`default`))

    public let version: String?
    public let basics: [String: String]
    public var parties: [Party] { [] }

    init(version: String?, basics: [String: String]) { (self.version, self.basics) = (version, basics) }

    private enum CodingKeys: String, CodingKey {
        case basics, version
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decodeIfPresent(String.self, forKey: .version)
        basics = try c.decode([String: String].self, forKey: .basics)
    }

    public static func parsed(_ text: String) throws -> Self {
        guard let catalog = try? JSONDecoder().decode(Self.self, from: Data(text.utf8)) else {
            throw MCPError.failed("Life’s design catalog is not what this app reads.")
        }
        guard let version = catalog.version, !version.isEmpty,
            catalog.basics.count == definitions.count,
            definitions.allSatisfy({ name, definition in
                catalog.basics[name].map(definition.allows) == true
            })
        else {
            throw MCPError.failed("Life’s design catalog is not supported by this build.")
        }
        return catalog
    }

    /// The same look with `values` over it: his changes on their way, drawn at once.
    public func changing(_ values: [String: String]) -> DesignCatalog {
        DesignCatalog(version: version, basics: basics.merging(values) { _, new in new })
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
}
