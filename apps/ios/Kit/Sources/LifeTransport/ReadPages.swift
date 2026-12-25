import Foundation
import LifeWire

/// Canonical paging arguments. `cursor` is the server's opaque `next`, never parsed or manufactured here.
struct ReadPageRequest: Encodable, Sendable {
    var ifNot: String?
    var limit: Int?
    var cursor: String?
    var history: Bool?
    var includeHidden: Bool?
}

extension MCPLifeAPI {
    /// Compose all pages of a collection the existing caller reads whole; unchanged costs no model decode or rebuild.
    func readPages(
        _ tool: String, field: String, ifNot: String?, history: Bool? = nil, includeHidden: Bool? = nil
    ) async throws -> String {
        var cursor: String?
        var seen: Set<String> = []
        var combined: [String: Any]?
        repeat {
            let text = try await client.call(
                tool,
                ReadPageRequest(
                    ifNot: cursor == nil ? ifNot : nil, limit: 100, cursor: cursor, history: history,
                    includeHidden: includeHidden))
            guard var page = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else {
                throw MCPError.unreadable
            }
            if page["unchanged"] as? Bool == true { return text }
            if let held = combined {
                page[field] = (held[field] as? [Any] ?? []) + (page[field] as? [Any] ?? [])
            }
            combined = page
            cursor = page["next"] as? String
            if let cursor, !seen.insert(cursor).inserted { throw MCPError.unreadable }
        } while cursor != nil
        guard var combined else { throw MCPError.unreadable }
        combined.removeValue(forKey: "next")
        return String(decoding: try JSONSerialization.data(withJSONObject: combined), as: UTF8.self)
    }
}
