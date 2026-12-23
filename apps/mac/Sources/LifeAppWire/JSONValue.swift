import Foundation

/// Any JSON, kept as it came: a log line whose fields belong to the step that wrote it.
public enum JSONValue: Codable, Equatable, Sendable {
    case null, bool(Bool), number(Decimal), string(String), array([JSONValue]), object([String: JSONValue])

    public init(from decoder: any Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() {
            self = .null
            return
        }
        let readings: [() throws -> JSONValue] = [
            { .bool(try value.decode(Bool.self)) }, { .number(try value.decode(Decimal.self)) },
            { .string(try value.decode(String.self)) }, { .array(try value.decode([JSONValue].self)) },
        ]
        for reading in readings {
            do {
                self = try reading()
                return
            } catch DecodingError.typeMismatch { continue }
        }
        self = .object(try value.decode([String: JSONValue].self))
    }

    public func encode(to encoder: any Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .null: try value.encodeNil()
        case .bool(let bool): try value.encode(bool)
        case .number(let number): try value.encode(number)
        case .string(let string): try value.encode(string)
        case .array(let array): try value.encode(array)
        case .object(let object): try value.encode(object)
        }
    }

    /// One field a row, its names in order.
    public var pretty: String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        do { return String(bytes: try encoder.encode(self), encoding: .utf8) ?? "" } catch {
            HelperRead.log(error)
            return ""
        }
    }
}
