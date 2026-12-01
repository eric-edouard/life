import Foundation

/// The design catalog's A2UI v1.0 components (`docs/glossary.md`, "design catalog"): what the phone draws, as data.
/// `life-catalog.json` is the single canonical schema for allowed components, semantic tokens (`role`, `gap`, `tone`),
/// and actions, shared across the server validator, Kit, and `LifeA2UICatalog`.

/// The actions a component's data offers: fixed here, so a catalog can name one but never invent one.
public enum CatalogAction: String, Sendable {
    case openMaps = "open_maps"
    case answer
    case openRef = "open_ref"
    case copyText = "copy_text"
}

/// A parameter of a component: `text`, and whether its data must hold it.
public struct CatalogParam: Decodable, Equatable, Sendable {
    public let required: Bool
    public let type: String
}

/// Canonical A2UI v1.0 catalog metadata and component JSON Schemas loaded once from `life-catalog.json`.
public struct LifeCatalogSpec: Decodable, Sendable {
    public let catalogId: String
    public let blocks: Int
    public let actions: [String]
    public let components: [String: CatalogJSON]

    public static let current: LifeCatalogSpec = {
        guard let url = Bundle.module.url(forResource: "life-catalog", withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let spec = try? JSONDecoder().decode(LifeCatalogSpec.self, from: data)
        else { preconditionFailure("life-catalog.json is not in this build") }
        return spec
    }()

    public var allowedComponents: Set<String> { Set(components.keys) }

    /// Serialized JSON Schema string for a custom/extended component in `life-catalog.json`, nil for `"basic": true`.
    public func schemaJSON(for name: String) -> String? {
        guard case .object(let def) = components[name], def["basic"] == nil,
            let encoded = try? JSONSerialization.data(
                withJSONObject: CatalogJSON.object(def).foundationValue, options: [.sortedKeys])
        else { return nil }
        return String(decoding: encoded, as: UTF8.self)
    }
}

/// Lossless JSON value for storing A2UI v1.0 component templates in `CatalogEntry` without a second custom AST.
public enum CatalogJSON: Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([CatalogJSON])
    case object([String: CatalogJSON])

    var foundationValue: Any {
        switch self {
        case .null: NSNull()
        case .bool(let v): v
        case .number(let v): v
        case .string(let v): v
        case .array(let items): items.map(\.foundationValue)
        case .object(let map): map.mapValues(\.foundationValue)
        }
    }
}

extension CatalogJSON: Decodable {
    public init(from decoder: Decoder) throws {
        let single = try decoder.singleValueContainer()
        if single.decodeNil() {
            self = .null
        } else if let value = try? single.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? single.decode(Double.self) {
            self = .number(value)
        } else if let value = try? single.decode(String.self) {
            self = .string(value)
        } else if let value = try? single.decode([CatalogJSON].self) {
            self = .array(value)
        } else if let value = try? single.decode([String: CatalogJSON].self) {
            self = .object(value)
        } else {
            throw DecodingError.dataCorruptedError(in: single, debugDescription: "Unsupported JSON value")
        }
    }
}

/// One component of the catalog: its docs for an LLM, its example, and its A2UI v1.0 component list rooted at `root`.
public struct CatalogEntry: Decodable, Equatable, Sendable {
    public let description: String
    public let example: [String: String]
    public let params: [String: CatalogParam]
    public let a2ui: [CatalogJSON]

    /// Whether this build can draw every component in `a2ui` (canonical `life-catalog.json` allowlist, root present, known actions).
    public var isSupported: Bool {
        guard !a2ui.isEmpty else { return false }
        let allowed = LifeCatalogSpec.current.allowedComponents
        var hasRoot = false
        for item in a2ui {
            guard case .object(let map) = item,
                case .string(let id) = map["id"], !id.isEmpty,
                case .string(let component) = map["component"],
                allowed.contains(component)
            else { return false }
            if id == "root" { hasRoot = true }
            if case .object(let action) = map["action"] {
                guard case .object(let event) = action["event"],
                    case .string(let name) = event["name"],
                    CatalogAction(rawValue: name) != nil
                else { return false }
            }
        }
        return hasRoot
    }

    /// Every `/param` path bound anywhere in `a2ui`, in order.
    public var bindings: [String] {
        var bound: [String] = []
        func walk(_ value: CatalogJSON) {
            switch value {
            case .object(let map):
                if map.count == 1, case .string(let path) = map["@path"], path.hasPrefix("/") {
                    bound.append(String(path.dropFirst()))
                } else {
                    for key in map.keys.sorted() {
                        if let child = map[key] { walk(child) }
                    }
                }
            case .array(let items):
                items.forEach(walk)
            default:
                break
            }
        }
        a2ui.forEach(walk)
        return bound
    }

    /// Whether `a2ui` binds only declared params and binds every declared param.
    public var isBound: Bool { Set(bindings) == Set(params.keys) }

    /// Encodes a complete A2UI v1.0 `createSurface` envelope binding `data` into `dataModel`.
    public func envelopeJSON(surfaceID: String, catalogID: String, data: [String: String]) -> String {
        let envelope: [String: Any] = [
            "version": "1.0",
            "createSurface": [
                "surfaceId": surfaceID,
                "catalogId": catalogID,
                "components": a2ui.map(\.foundationValue),
                "dataModel": data,
            ],
        ]
        guard let encoded = try? JSONSerialization.data(withJSONObject: envelope, options: [.sortedKeys]) else {
            return "{}"
        }
        return String(decoding: encoded, as: UTF8.self)
    }
}
