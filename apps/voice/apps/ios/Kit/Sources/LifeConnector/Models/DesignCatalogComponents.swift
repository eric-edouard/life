import Foundation

/// The design catalog's components (`docs/glossary.md`, "design catalog"): what the phone draws, as data. The building
/// blocks are fixed Swift (`Lifelog/DesignSystem/Blocks/`); a tree only arranges them and picks from each block's closed
/// options (`records/design-catalog.ts`, one schema for both sides).

/// The actions a component's data offers: fixed here, so a catalog can name one but never invent one.
public enum CatalogAction: String, Sendable {
    case openMaps = "open_maps"
    case answer
    case openRef = "open_ref"
}

/// A type step of the scale (four styles, two weights: each an existing step, no size of its own).
public enum CatalogStyle: String, Sendable {
    case title, body, secondary, caption
}

public enum CatalogWeight: String, Sendable {
    case regular, strong
}

/// A spacing step of `Metrics.Spacing`.
public enum CatalogGap: String, Sendable {
    case xs, s, m, l, xl
}

/// One node of a component's tree. An unknown block, mark or option reads `.unknown`, and the component holding it is
/// drawn from the built-in copy instead: one bad edit never blanks a screen.
public indirect enum CatalogNode: Equatable, Sendable {
    case card(children: [CatalogNode], tap: CatalogAction?)
    case text(text: String, style: CatalogStyle, weight: CatalogWeight)
    case icon(mark: String, isRound: Bool)
    case listItem(title: String, subtitle: String?, icon: Icon?, trailing: Trailing?, children: [CatalogNode])
    case row(children: [CatalogNode], gap: CatalogGap)
    case stack(children: [CatalogNode], gap: CatalogGap)
    /// The locked one: the recipient, the exact text and the Send control together, native (`DraftBlock` and `AskCard`'s
    /// answers). No catalog component holds one yet, and this build draws none: see `isSupported`.
    case draft
    case unknown

    public struct Icon: Equatable, Sendable {
        public let mark: String
        public let isRound: Bool
    }

    public struct Trailing: Equatable, Sendable {
        public let text: String?
        public let symbol: String?
    }

    /// Whether this build can draw the node (and so the component holding it). A `draft` is never drawn from a tree: the
    /// exact words he approves and the control that sends them stay one native view, so a component holding one falls back
    /// to the built-in copy rather than hiding or restyling his words.
    public var isSupported: Bool {
        switch self {
        case .unknown, .draft: false
        case .card(let children, _): children.allSatisfy(\.isSupported)
        case .text, .icon: true
        case .listItem(_, _, _, _, let children): children.allSatisfy(\.isSupported)
        case .row(let children, _), .stack(let children, _): children.allSatisfy(\.isSupported)
        }
    }
}

extension CatalogNode: Decodable {
    private enum CodingKeys: String, CodingKey {
        case block, children, gap, icon, round, style, subtitle, symbol, tap, text, title, trailing, weight
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        func children() throws -> [CatalogNode] {
            try c.decodeIfPresent([CatalogNode].self, forKey: .children) ?? []
        }
        func gap() throws -> CatalogGap {
            CatalogGap(rawValue: try c.decodeIfPresent(String.self, forKey: .gap) ?? "m") ?? .m
        }
        // A closed option: a value this build does not know makes the whole node undrawable.
        func oneOf<T: RawRepresentable>(_ key: CodingKeys, _ fallback: T) throws -> T where T.RawValue == String {
            guard let text = try c.decodeIfPresent(String.self, forKey: key) else { return fallback }
            guard let value = T(rawValue: text) else { throw MCPError.failed("unknown option") }
            return value
        }
        switch try c.decodeIfPresent(String.self, forKey: .block) {
        case "card":
            let children = try children()
            guard let name = try c.decodeIfPresent(String.self, forKey: .tap) else {
                self = .card(children: children, tap: nil)
                break
            }
            guard let action = CatalogAction(rawValue: name) else {
                self = .unknown
                break
            }
            self = .card(children: children, tap: action)
        case "text":
            self = .text(
                text: try c.decode(String.self, forKey: .text),
                style: try oneOf(.style, .body),
                weight: try oneOf(.weight, .regular))
        case "icon":
            self = .icon(
                mark: try c.decode(String.self, forKey: .symbol),
                isRound: try c.decodeIfPresent(Bool.self, forKey: .round) ?? false)
        case "list_item":
            let trailing = try c.decodeIfPresent(Trailing.self, forKey: .trailing)
            self = .listItem(
                title: try c.decode(String.self, forKey: .title),
                subtitle: try c.decodeIfPresent(String.self, forKey: .subtitle),
                icon: try c.decodeIfPresent(Icon.self, forKey: .icon),
                trailing: trailing, children: try children())
        case "row": self = .row(children: try children(), gap: try gap())
        case "stack": self = .stack(children: try children(), gap: try gap())
        case "draft": self = .draft
        default: self = .unknown
        }
    }
}

extension CatalogNode.Icon: Decodable {
    private enum Keys: String, CodingKey {
        case round, symbol
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        (mark, isRound) = (
            try c.decode(String.self, forKey: .symbol),
            try c.decodeIfPresent(Bool.self, forKey: .round) ?? false
        )
    }
}

extension CatalogNode.Trailing: Decodable {
    private enum Keys: String, CodingKey {
        case symbol, text
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let (text, symbol) = (
            try c.decodeIfPresent(String.self, forKey: .text), try c.decodeIfPresent(String.self, forKey: .symbol)
        )
        guard (text == nil) != (symbol == nil) else { throw MCPError.failed("a trailing thing is a text or a mark") }
        (self.text, self.symbol) = (text, symbol)
    }
}

/// A parameter of a component: `text`, and whether its data must hold it.
public struct CatalogParam: Decodable, Equatable, Sendable {
    public let required: Bool
    public let type: String
}

/// One component of the catalog: its docs for an LLM, its example, and the tree it draws.
public struct CatalogEntry: Decodable, Equatable, Sendable {
    public let description: String
    public let example: [String: String]
    public let params: [String: CatalogParam]
    public let tree: CatalogNode

    /// Whether this build can draw every node of the tree.
    public var isSupported: Bool { tree.isSupported }

    /// Every param the tree binds, in order.
    public var bindings: [String] {
        var bound: [String] = []
        func walk(_ node: CatalogNode) {
            switch node {
            case .text(let text, _, _), .listItem(let text, _, _, _, _):
                if text.hasPrefix("$") { bound.append(String(text.dropFirst())) }
            case .card(let children, _), .row(let children, _), .stack(let children, _):
                children.forEach(walk)
            default: break
            }
            if case .listItem(_, let subtitle, _, _, let children) = node {
                if let subtitle, subtitle.hasPrefix("$") { bound.append(String(subtitle.dropFirst())) }
                children.forEach(walk)
            }
        }
        walk(tree)
        return bound
    }

    /// Whether the tree only binds params it declares, and declares none it never binds: a slot with no value is a
    /// component this build cannot draw.
    public var isBound: Bool {
        let bound = Set(bindings)
        return bound.isSubset(of: Set(params.keys)) && Set(params.keys).isSubset(of: bound)
    }
}
