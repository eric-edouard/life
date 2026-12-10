import Foundation
import SourceStore
import Timeline
import Wire

public enum LibraryCacheError: Error, Equatable {
    /// A feed page without its cursor: nothing of it is applied.
    case malformedFeed
}

/// A cached row a read couldn't decode: it is left out of what the read returns, and reported
/// (`LibraryStore.init(report:)`), so one bad row never empties a screen.
public struct UndecodableRow: Error, CustomStringConvertible {
    public var kind: String
    public var key: String
    public var error: any Error

    public var description: String { "\(kind) \(key): \(error)" }

    package init(kind: String, key: String, error: any Error) {
        self.kind = kind
        self.key = key
        self.error = error
    }
}

/// The server's feed (`GET /changes`, contract "The feed") kept in `library.sqlite`: screens read the server's
/// conversations, words, chapters and the rest from here, offline too. Each row is kept as the server sent it, under
/// its key; a row the feed emits again replaces it, so applying a page twice changes nothing. A row the feed lists in
/// `removed` goes. A page and its cursor are applied in one transaction.
///
/// A turn or chapter belongs to the conversation the feed says (`conversationId`): the server sends it again
/// after every regroup that moves it, so nothing is placed by time here.
extension LibraryStore {
    /// The feed's arrays and the fields that key their rows. (`assignments` are the server's: turns carry their
    /// speaker.)
    static let feedKeys: [String: [String]] = [
        "conversations": ["id"], "turns": ["jobId", "turnIndex"], "chapters": ["id"],
        "people": ["id"], "quietRanges": ["id"], "edits": ["id"],
    ]

    /// `removed[].kind` (the server's change kind) to the array its rows came in. A ref is the row's key (a turn's
    /// `jobId:turnIndex`). A removed job is the uploader's (`apply`'s `withdrawn`), not the cache's.
    static let removedKinds = [
        "turn": "turns", "chapter": "chapters", "person": "people",
        "edit": "edits", "conversation": "conversations", "quietRange": "quietRanges",
    ]

    /// Applies one feed page and returns its cursor and whether another page waits. The single values (`mac`,
    /// `switches`, `vocabulary`) are kept only from the last page of a pull (`more` false), with when
    /// it was applied (`pulledAt`): they say where the server stands once every row before them is in hand. The removed
    /// jobs that carry a first page (fragments and queued jobs the server withdrew) are the uploader's: they go to
    /// `withdrawn` before the page's cursor is saved, so a kill in between fetches the page again and rewinds again.
    @discardableResult
    public func apply(
        feed data: Data, at now: Date = .now,
        withdrawn: @Sendable ([(sourceId: String, firstPage: UInt64)]) async throws -> Void
    ) async throws -> (cursor: String, more: Bool) {
        guard let page = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw LibraryCacheError.malformedFeed
        }
        let removed = page["removed"] as? [[String: Any]] ?? []
        try await withdrawn(
            removed.compactMap { row in
                guard row["kind"] as? String == "job", let source = row["sourceId"] as? String,
                    let first = row["firstPage"] as? UInt64
                else { return nil }
                return (sourceId: source, firstPage: first)
            })
        guard let cursor = page["cursor"] as? String else { throw LibraryCacheError.malformedFeed }
        let more = page["more"] as? Bool ?? false
        struct Row {
            var kind, key: String
            var conversation: String?
            var start, end: CaptureInstant?
            var json: Data
        }
        var rows: [Row] = []
        for (kind, fields) in Self.feedKeys {
            for row in page[kind] as? [[String: Any]] ?? [] {
                let key = fields.map { "\(row[$0] ?? NSNull())" }.joined(separator: "|")
                let instant = { (names: [String]) in
                    names.lazy.compactMap { row[$0] as? String }.first.flatMap {
                        Date(wire: $0).map(CaptureInstant.init)
                    }
                }
                rows.append(
                    Row(
                        kind: kind, key: key,
                        conversation: row["conversationId"] as? String ?? (kind == "conversations" ? key : nil),
                        start: instant(["startAt", "startedAt"]), end: instant(["endAt", "endedAt"]),
                        json: try JSONSerialization.data(withJSONObject: row, options: .sortedKeys)))
            }
        }
        let dropped = removed.compactMap { row -> (String, String)? in
            guard let kind = (row["kind"] as? String).flatMap({ Self.removedKinds[$0] }),
                let ref = row["ref"] as? String
            else { return nil }
            return (kind, kind == "turns" ? ref.replacing(":", with: "|") : ref)
        }
        var singles: Data?
        if !more {
            var state = try feedState().flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
            for key in ["mac", "held", "switches", "vocabulary"] where page[key] != nil {
                state[key] = page[key]
            }
            state["pulledAt"] = now.formatted(.wire)
            singles = try JSONSerialization.data(withJSONObject: state, options: .sortedKeys)
        }
        try db.transaction {
            for (kind, key) in dropped {
                try db.run("DELETE FROM feed_rows WHERE kind = ?1 AND key = ?2", [.text(kind), .text(key)])
            }
            for row in rows {
                try db.run(
                    "INSERT OR REPLACE INTO feed_rows (kind, key, conversation, start_ms, json, end_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    [
                        .text(row.kind), .text(row.key), row.conversation.map { .text($0) } ?? .null,
                        row.start.map { .int($0.millis) } ?? .null, .blob(row.json),
                        row.end.map { .int($0.millis) } ?? .null,
                    ])
            }
            if let singles {
                try db.run("INSERT OR REPLACE INTO feed_state VALUES (0, ?1, ?2)", [.text(cursor), .blob(singles)])
            } else {
                try db.run(
                    "INSERT INTO feed_state VALUES (0, ?1, '{}') ON CONFLICT (id) DO UPDATE SET cursor = excluded.cursor",
                    [.text(cursor)])
            }
        }
        return (cursor, more)
    }

    /// The cursor of the last page applied; `nil` before the first.
    public func feedCursor() throws -> String? {
        try db.query("SELECT cursor FROM feed_state") { $0.text(0) }.first
    }

    /// The `mac`, `switches` and `vocabulary` of the last complete pull, as one JSON object, with `pulledAt`.
    public func feedState() throws -> Data? {
        try db.query("SELECT json FROM feed_state") { $0.blob(0) }.first
    }

    /// Whether a pull ever reached the feed's end. Until one does, a restored phone may lack quiet ranges the server
    /// holds for it (#802).
    public func hasPulledWholeFeed() throws -> Bool {
        let state = try feedState().flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        return state?["pulledAt"] != nil
    }

    /// Clears all server-owned feed state (rows, cursor, readiness, and pending server edits) when
    /// switching to a different paired Voice server, while keeping local phone-owned data (phone quiet ranges, location
    /// history marked unsent for the new server, and imported recordings).
    public func resetServerState() throws {
        try db.transaction {
            try db.run("DELETE FROM feed_rows")
            try db.run("DELETE FROM feed_state")
            try db.run("DELETE FROM outbox")
            try db.run("UPDATE observations SET sent = 0")
            try db.run("UPDATE visits SET sent = 0")
        }
    }

    // MARK: Reads

    /// Live conversations the library lists (`listed`), newest first, starting
    /// strictly before `before`.
    public func conversations(before: CaptureInstant?, limit: Int) throws -> [CachedConversation] {
        try cached(
            """
            SELECT kind, key, json FROM feed_rows WHERE kind = 'conversations' AND start_ms < ?1 AND \(Self.listed())
            ORDER BY start_ms DESC LIMIT ?2
            """, [.int(before?.millis ?? .max), .int(Int64(limit))])
    }

    /// Live conversations waiting for something, by the feed's reason (`waiting.reason`).
    public func waiting() throws -> [WaitingReason: Int] {
        Dictionary(
            try db.query(
                """
                SELECT json_extract(CAST(json AS TEXT), '$.waiting.reason') AS reason, COUNT(*) FROM feed_rows
                WHERE kind = 'conversations' AND reason IS NOT NULL AND \(Self.listed())
                GROUP BY reason
                """
            ) { (WaitingReason(rawValue: $0.text(0)) ?? .unknown, Int($0.int(1))) }, uniquingKeysWith: +)
    }

    // MARK: Private

    /// Live and listed: not retired; wordless audio and dictation to the Mac are not conversations.
    private static func listed(_ json: String = "json") -> String {
        """
        json_extract(CAST(\(json) AS TEXT), '$.retired') IS NULL
        AND json_extract(CAST(\(json) AS TEXT), '$.kind') NOT IN ('silent', 'dictation')
        """
    }

    /// Rows decoded as `T`, from a query selecting `kind, key, json`. A row that doesn't decode is left out and
    /// reported.
    private func cached<T: Decodable>(_ sql: String, _ values: [SQLValue] = []) throws -> [T] {
        try db.query(sql, values) { row -> T? in
            do {
                return try JSONDecoder.wire.decode(T.self, from: row.blob(2))
            } catch {
                report(UndecodableRow(kind: row.text(0), key: row.text(1), error: error))
                return nil
            }
        }.compactMap(\.self)
    }
}
