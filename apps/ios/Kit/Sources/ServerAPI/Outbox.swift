import Wire
import Foundation
import Library
import SourceStore
import Timeline

/// The owner's edits on their way to the server (contract "Edits"). Each is kept in `library.sqlite` as what the owner
/// did (`OwnerIntent`), in the order made, with a client uuid, and becomes its request only when it is sent
/// (`OwnerIntent.request`). Screens show the waiting ones at once with a "waiting to sync" mark (`PendingEdits`), and a
/// refused one with the server's message until the owner lets it go.
public enum Outbox {
    /// Sends each waiting edit in order until the server answers. A 2xx takes it out; a refusal (`ServerClient.refuses`) keeps it with
    /// the server's message, for the owner, and the next goes on. Anything else (offline, a 5xx, the token refused, too
    /// many requests) stops here, so nothing overtakes an edit made before it; the next run starts again there.
    /// Returns whether an edit was settled, accepted or refused.
    @discardableResult
    public static func replay(_ library: LibraryStore, client: ServerClient) async throws -> Bool {
        var settled = false
        for entry in try await library.outbox() where entry.refused == nil {
            do {
                let (method, path, body) = try entry.intent.request(id: entry.id)
                var request = try client.request(path, method: method)
                if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
                _ = try await client.send(request, body: body)
                try await library.settle(entry.id, refused: nil)
            } catch ServerClient.ClientError.server(let status, _, let message) where ServerClient.refuses(status) {
                try await library.settle(entry.id, refused: message)
            }
            settled = true
        }
        return settled
    }
}

/// Something the owner did that the server must apply: a quiet range of this phone. (His settings go through Life's
/// `change_setting`.)
public enum OwnerIntent: Sendable, Equatable, Codable {
    /// A stretch this app played a recording out loud, padded: never transcription. Its id is the edit's.
    case playbackQuiet(from: Date, to: Date)
    /// A stretch the owner dictated to this phone, padded, in capture time: the phone drops the Pendant's audio of it
    /// (#802), and the server's copy brings it back to a reinstalled phone through the feed. Its id is the edit's.
    case dictationQuiet(from: Date, to: Date)

    /// The request it becomes. `id` is the edit's uuid (a playback range's id).
    func request(id: UUID) throws -> (method: String, path: String, body: Data?) {
        let source =
            switch self {
            case .playbackQuiet: "playback"
            case .dictationQuiet: "dictation"
            }
        let (from, to) =
            switch self {
            case .playbackQuiet(let from, let to), .dictationQuiet(let from, let to): (from, to)
            }
        let body = QuietBody(id: lower(id), startedAt: from, endedAt: to, source: source)
        return ("POST", "quiet-ranges", try ServerClient.encode(body))
    }
    private struct QuietBody: Encodable {
        var id: String
        var startedAt: Date
        var endedAt: Date
        var source: String
    }
}

private func lower(_ id: UUID) -> String { id.uuidString.lowercased() }

/// One edit in the outbox.
public struct OutboxEntry: Sendable, Equatable {
    public var id: UUID
    public var intent: OwnerIntent
    /// When the owner made it: the edit's `editedAt`.
    public var createdAt: Date
    /// The server's message when it refused this edit (`ServerClient.refuses`); `nil` while it waits.
    public var refused: String?

    public init(id: UUID = UUID(), intent: OwnerIntent, createdAt: Date = .now, refused: String? = nil) {
        self.id = id
        self.intent = intent
        self.createdAt = createdAt
        self.refused = refused
    }
}

/// The outbox, in `library.sqlite`: durable, in the order the edits were made.
extension LibraryStore {
    /// A dictation's stretch at its end (#802), stored and queued for the server in one write, so a reinstalled phone
    /// gets it back from the feed whatever happens after.
    public func closeDictation(_ range: Range<CaptureInstant>, at now: Date = .now) throws {
        defer {
            do { try refreshLocalQuietMirror() } catch { report(error) }
        }
        try db.transaction {
            try writeQuiet(.dictation, range)
            try enqueue(.dictationQuiet(from: range.lowerBound.date, to: range.upperBound.date), at: now)
        }
    }

    /// Closes the dictations a crash left open, clamping any future provisional cap to `now` so a restart mid-dictation
    /// never mutes "Hey Life" or uploads into the future. Run at launch, before any dictation of this process opens.
    public func closeInterruptedDictations(at now: Date = .now) throws {
        let ceiling = CaptureInstant(now)
        for range in try openDictations() {
            let end = min(range.upperBound, ceiling)
            if range.lowerBound < end {
                try closeDictation(range.lowerBound..<end, at: now)
            } else {
                try deleteOpenDictation(startingAt: range.lowerBound)
            }
        }
    }

    /// Queues an edit under `id`. The same id twice is one edit.
    public func enqueue(_ intent: OwnerIntent, id: UUID = UUID(), at now: Date = .now) throws {
        try db.run(
            "INSERT OR IGNORE INTO outbox (id, intent, created_ms) VALUES (?1, ?2, ?3)",
            [.text(id.uuidString), .blob(try JSONEncoder().encode(intent)), .int(CaptureInstant(now).millis)])
    }

    /// Every queued edit in order, refused ones included until the owner dismisses them. One this app can't read is
    /// reported once (`UndecodableRow`) and deleted, on purpose: builds only move forward, so it is a kind of edit an
    /// older build queued and this one no longer makes, which nothing could ever send.
    public func outbox() throws -> [OutboxEntry] {
        var unreadable: [String] = []
        let entries = try db.query("SELECT id, intent, created_ms, refused FROM outbox ORDER BY seq") {
            row -> OutboxEntry? in
            do {
                return OutboxEntry(
                    id: UUID(uuidString: row.text(0)) ?? UUID(),
                    intent: try JSONDecoder.json().decode(OwnerIntent.self, from: row.blob(1)),
                    createdAt: CaptureInstant(millis: row.int(2)).date, refused: row.isNull(3) ? nil : row.text(3))
            } catch {
                report(UndecodableRow(kind: "outbox", key: row.text(0), error: error))
                unreadable.append(row.text(0))
                return nil
            }
        }.compactMap(\.self)
        for id in unreadable {
            try db.run("DELETE FROM outbox WHERE id = ?1", [.text(id)])
        }
        return entries
    }

    /// The server answered: accepted (`refused` nil) leaves the outbox; refused stays, with the server's message.
    public func settle(_ id: UUID, refused: String?) throws {
        if let refused {
            try db.run("UPDATE outbox SET refused = ?2 WHERE id = ?1", [.text(id.uuidString), .text(refused)])
        } else {
            try dismiss(id)
        }
    }

    /// The owner saw a refused edit, or took back one still waiting: it goes. Returns whether it was there.
    @discardableResult
    public func dismiss(_ id: UUID) throws -> Bool {
        try db.run("DELETE FROM outbox WHERE id = ?1", [.text(id.uuidString)]) > 0
    }

    /// The outbox as screens show it.
    public func pendingEdits() throws -> PendingEdits { PendingEdits(try outbox()) }
}

/// The owner's edits the server hasn't accepted yet, waiting, or refused with the server's message.
public struct PendingEdits: Sendable, Equatable {
    /// Every edit, refused ones included, in the order made.
    public let entries: [OutboxEntry]

    public init(_ outbox: [OutboxEntry]) { entries = outbox }

    /// Waiting, oldest first.
    public var waiting: [OutboxEntry] { entries.filter { $0.refused == nil } }
    /// Refused by the server, with its message, until the owner dismisses them.
    public var refused: [OutboxEntry] { entries.filter { $0.refused != nil } }
}
