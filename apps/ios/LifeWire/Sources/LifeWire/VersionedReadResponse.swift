import Foundation

/// A typed read keeps the original text for the cold-start cache; unchanged carries no value to decode or rebuild.
public enum VersionedReadResponse<Value: Sendable>: Sendable {
    case value(Value, raw: String)
    case unchanged(version: String, raw: String)

    @concurrent nonisolated public static func decoded(
        _ text: String, parse: @escaping @Sendable (String) throws -> Value
    ) async throws -> Self {
        if let unchanged = try? JSONDecoder().decode(UnchangedReadVersion.self, from: Data(text.utf8)),
            unchanged.unchanged
        {
            return .unchanged(version: unchanged.version, raw: text)
        }
        return .value(try parse(text), raw: text)
    }
}

private struct UnchangedReadVersion: Decodable { let unchanged: Bool; let version: String }
