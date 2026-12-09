import Foundation

/// The editable shape Life derives from a setting's validator. Values still go through change_setting.
public indirect enum SettingEditor: Decodable, Hashable, Sendable {
    public struct Field: Decodable, Hashable, Sendable {
        public let key: String
        public let label: String
        public let required: Bool
        public let editor: SettingEditor
    }
    case text, number, boolean
    case choice([String])
    case object([Field])
    case map(keys: [String]?, item: SettingEditor)
    case list(SettingEditor)
    case union([SettingEditor])
    case unknown

    private enum Keys: String, CodingKey { case kind, fields, items, keys, choices, variants }
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        switch try c.decode(String.self, forKey: .kind) {
        case "text": self = .text
        case "number": self = .number
        case "boolean": self = .boolean
        case "choice": self = .choice(try c.decode([String].self, forKey: .choices))
        case "object": self = .object(try c.decode([Field].self, forKey: .fields))
        case "map":
            self = .map(
                keys: try c.decodeIfPresent([String].self, forKey: .keys), item: try c.decode(Self.self, forKey: .items)
            )
        case "list": self = .list(try c.decode(Self.self, forKey: .items))
        case "union": self = .union(try c.decode([Self].self, forKey: .variants))
        default: self = .unknown
        }
    }

    public var emptyValue: SettingValue {
        switch self {
        case .object(let fields):
            .record(Dictionary(uniqueKeysWithValues: fields.filter(\.required).map { ($0.key, $0.editor.emptyValue) }))
        case .map: .record([:])
        case .list: .list([])
        case .boolean: .bool(false)
        case .number: .number(0)
        case .choice(let choices): .string(choices.first ?? "")
        case .union(let variants): variants.first?.emptyValue ?? .null
        case .text, .unknown: .string("")
        }
    }

    public var isLiteralChoice: Bool {
        if case .choice(let choices) = self { choices.count == 1 } else { false }
    }

    public var variantLabel: String {
        if case .object(let fields) = self,
            let field = fields.first(where: { $0.editor.isLiteralChoice }),
            case .choice(let choices) = field.editor
        {
            return choices[0].capitalized
        }
        return Setting.words(emptyValue) ?? ""
    }

    public func acceptsVariant(_ value: SettingValue) -> Bool {
        guard case .object(let fields) = self, case .record(let parts) = value else { return false }
        return fields.allSatisfy { field in
            if case .choice(let choices) = field.editor, let text = parts[field.key]?.text {
                return choices.contains(text)
            }
            return true
        }
    }
}
