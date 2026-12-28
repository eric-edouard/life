import Foundation

/// The raw backup (contract "Other uploads"): sealed packs, a daily `source.sqlite` snapshot and the audio of
/// jobs transcribed before the bucket kept it. All stored, never processed.
extension ServerClient {
    /// What the server holds of a source's raw backup (openapi `BackupHeld`).
    public struct BackupHeld: Sendable, Decodable, Equatable {
        public struct File: Sendable, Decodable, Equatable {
            public var name: String
            public var sha256: String
            public var bytes: Int64
        }

        public struct Snapshot: Sendable, Decodable, Equatable {
            /// The UTC date, `yyyy-MM-dd`.
            public var date: String
            public var sha256: String
            public var bytes: Int64
        }

        public var packs: [File]
        public var latestSnapshot: Snapshot?
        /// The stretches of time (epoch ms, open while the second is nil) whose recordings the owner doesn't keep whole:
        /// their raw audio never goes into the backup, and leaves the phone. `nil` while he keeps everything.
        public var keptLess: [[Int64?]]?
    }

    public func backup(source: String) async throws -> BackupHeld {
        try decode(BackupHeld.self, try await send(try request("backup/\(source)")))
    }

    /// A sealed pack, by its name without extension, sent from its file. Idempotent: one already held is not stored
    /// again.
    public func putPack(source: String, name: String, file: URL, sha256: String) async throws {
        try await sendRaw(try request("backup/packs/\(source)/\(name)", method: "PUT"), file: file, sha256: sha256)
    }

    /// A `VACUUM INTO` snapshot of `source.sqlite`; the server keeps one per UTC date.
    public func putSourceDB(source: String, file: URL, sha256: String) async throws {
        try await sendRaw(try request("backup/source-db/\(source)", method: "PUT"), file: file, sha256: sha256)
    }

    /// The capture stretches (epoch ms `[from, to]`) whose audio the server holds of a recording imported from the
    /// old app, by its old id (`GET /imported-recordings/{oldId}/audio`); none when it holds none.
    public func importedRecordingAudio(_ recordingID: String) async throws -> [[Int64]] {
        struct Held: Decodable {
            struct Job: Decodable { var segments: [[Int64]] }
            var jobs: [Job]
        }
        guard
            let id = recordingID.addingPercentEncoding(
                withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._")))
        else {
            throw URLError(.badURL)
        }
        let held = try decode(Held.self, try await send(try request("imported-recordings/\(id)/audio")))
        return held.jobs.flatMap(\.segments)
    }

    /// A job's audio as the server keeps it (Ogg Opus), for a voice card's clip to play.
    public func jobAudio(_ job: UUID) async throws -> Data {
        try await send(try request("transcripts/\(lower(job))/audio"))
    }

    /// The body is read from `file` as it goes, never held in memory.
    private func sendRaw(_ request: URLRequest, file: URL, sha256: String?) async throws {
        guard isCurrent() else { throw CancellationError() }
        var request = request
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        if let sha256 { request.setValue(sha256, forHTTPHeaderField: "X-Content-Sha256") }
        try await reporting {
            let (data, response) = try await authorized(request) { try await session.upload(for: $0, fromFile: file) }
            guard isCurrent() else { throw CancellationError() }
            _ = try Self.check(data, response)
        }
    }
}
