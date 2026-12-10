import Foundation
import LifeWire
import Wire

/// The transport decodes network data away from feature actors. Stores receive values and transport failures.
@concurrent nonisolated func decodeWire<Value: Decodable & Sendable>(_ text: String, as _: Value.Type = Value.self)
    async throws -> Value
{
    do { return try JSONDecoder.wire.decode(Value.self, from: Data(text.utf8)) } catch { throw MCPError.unreadable }
}
