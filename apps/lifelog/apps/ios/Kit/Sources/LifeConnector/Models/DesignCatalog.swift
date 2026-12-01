import Foundation

/// The served thread basics. Both the server and this decoder read the same bundled definitions.
public struct DesignCatalog: Codable, Equatable, Sendable, ParsedRead, NamesParties, VersionedRead {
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

    public static func cacheKey(clientID: String) -> String { "read_design_catalog-\(clientID)" }

    public static let builtIn = DesignCatalog(version: nil, basics: definitions.mapValues(\.`default`))

    public let version: String?
    public let basics: [String: String]
    public var parties: [Party] { [] }

    public static func parsed(_ text: String) throws -> Self {
        let catalog = try JSONDecoder().decode(Self.self, from: Data(text.utf8))
        guard let version = catalog.version, !version.isEmpty,
            catalog.basics.count == definitions.count,
            definitions.allSatisfy({ name, definition in
                catalog.basics[name].map(definition.allows) == true
            })
        else {
            throw MCPError.failed("Life's design catalog is not supported by this build.")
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
}
