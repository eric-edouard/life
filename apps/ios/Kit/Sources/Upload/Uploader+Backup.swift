import BackgroundWork
import AudioPipeline
import Foundation
import ServerAPI
import SourceStore
import Timeline
import Wire

/// The raw backup (docs/formats.md "Backup"): what the bucket needs so the archive survives losing the phone. The app
/// runs one round at a time in a lane of its own, beside the driver's runs, on Wi-Fi or power only: an item can take
/// minutes, and fragments never wait for it. Its network waits leave the actor free, so a run goes on meanwhile. In order:
/// today's snapshot, then sealed packs oldest first. After a failed snapshot, packs get the next round.
///
/// ponytail: a pack's hash and the day's `VACUUM INTO` run on the actor (a fraction of a second, once a day), and in the
/// background the backup and fragments each rest as long as they rendered, so together they can near a core; move the
/// hashing off the actor, or share one rest, if a run's `upload` step or a CPU kill shows it.
///
/// It reads the source store's files; the one write is `letGo` (`Uploader+Release.swift`), of raw audio the owner doesn't
/// keep whole, which no pack takes. Nothing feeds `PageSink.ackableIndex`, and the open pack waits until the store rolls to the next. Raw packs hold dictation audio:
/// they go only to `PUT /backup/packs`, never into a fragment. Each pack ends as a row of `backup` in `upload.sqlite`:
/// `sent`, `held` (the server had it, after a reinstall) or `skipped: <why>` (refused), never tried again. A pack that
/// can't be read now is tried again next round; one whose size changed since it was sent is sent again under its new
/// hash.
extension Uploader {
    /// What the backup still has to send.
    public struct BackupStatus: Sendable, Equatable {
        public var packs: Int
        /// The newest day's snapshot the server holds (sent now, or already held), nil before the first.
        public var snapshot: Snapshot?

        public struct Snapshot: Sendable, Equatable {
            public var bytes: Int64
            public var recordedAt: Date

            public init(bytes: Int64, recordedAt: Date) {
                self.bytes = bytes
                self.recordedAt = recordedAt
            }
        }

        public init(packs: Int, snapshot: Snapshot? = nil) {
            self.packs = packs
            self.snapshot = snapshot
        }
    }

    public func backupStatus() async throws -> BackupStatus {
        let newest = try db.query(
            "SELECT bytes, at_ms FROM backup WHERE kind = 'snapshot' AND outcome IN ('sent', 'held') ORDER BY at_ms DESC LIMIT 1"
        ) { BackupStatus.Snapshot(bytes: $0.int(0), recordedAt: CaptureInstant(millis: $0.int(1)).date) }
        return BackupStatus(
            packs: try unsentPacks { _, _ in true }.filter { !withheldPacks.contains($0.id) }.count,
            snapshot: newest.first)
    }

    /// One round of the backup. Returns the items skipped in it, for the event log.
    @discardableResult
    public func backUp() async throws -> [String] {
        guard canRunHeavyWork(), !backupInFlight else { return [] }
        backupInFlight = true
        var meter = BackgroundBudgetMeter(.backup)
        defer {
            backupInFlight = false
            event("background.budget", meter.fields)
        }
        let today = Date.now.formatted(.iso8601.year().month().day())
        var packs = try unsentPacks { _, _ in true }
        var hashes: [String: Set<String>] = [:]
        var keptLess: [ClosedRange<CaptureInstant>] = []
        var snapshot = try db.query(
            "SELECT 1 FROM backup WHERE kind = 'snapshot' AND name = ?1 AND outcome IN ('sent','held')",
            [.text(today)]
        ) { $0.int(0) }.isEmpty
        let backupDevice = try await backupSource()
        if snapshot || !packs.isEmpty {
            // A pack that opens from here on seals after the look below, so what it seals waits for the next round.
            let open = try packIDs().last ?? 0
            let held = try await client.backup(source: backupDevice)
            hashes = Dictionary(grouping: held.packs, by: \.name).mapValues { Set($0.map(\.sha256)) }
            keptLess = held.keptLess.map(Self.stretches) ?? []
            try await letGo(keptLess)
            packs = try unsentPacks { name, hash in hashes[name]?.contains(hash) == true }
                .filter { keptLess.isEmpty || ($0.id < open && !withheldPacks.contains($0.id)) }
            if let latest = held.latestSnapshot, latest.date == today {
                try record("snapshot", today, bytes: latest.bytes, sha256: latest.sha256, "held")
                snapshot = false
            }
        }
        var skipped: [String] = []
        let packsFirst = givePacksNextRound && !packs.isEmpty
        givePacksNextRound = false
        if snapshot && !packsFirst {
            guard canRunHeavyWork(), meter.admit() else { return skipped }
            givePacksNextRound = true
            guard
                try await attempt(
                    "snapshot", today, &skipped,
                    { try await sendSnapshot(today, source: backupDevice, keptLess: keptLess) })
            else {
                return skipped
            }
            givePacksNextRound = !skipped.isEmpty
        }
        for pack in packs {
            guard canRunHeavyWork(), meter.admit(bytes: pack.bytes) else { return skipped }
            guard
                try await attempt(
                    "pack", pack.name, &skipped,
                    { try await sendPack(pack, source: backupDevice, held: hashes[pack.name] ?? []) })
            else { return skipped }
        }
        return skipped
    }

    private func backupSource() async throws -> String {
        if let activeDeviceID { return activeDeviceID }
        if let backupDeviceID { return backupDeviceID }
        return try await source.devices().max() ?? deviceID
    }

    // MARK: Items

    /// A sealed pack: by the store's rule, any but the newest, which is still being appended to.
    struct SealedPack: Equatable {
        var id: Int64
        var url: URL
        var bytes: Int64
        var name: String { "\(id)" }
    }

    private var packsFolder: URL { source.directory.appending(path: "packs", directoryHint: .isDirectory) }

    /// Every pack here, the open one last.
    private func packIDs() throws -> [Int64] {
        try FileManager.default.contentsOfDirectory(atPath: packsFolder.path).compactMap { name in
            name.hasSuffix(".pack") ? Int64(name.dropLast(5)) : nil
        }.sorted()
    }

    /// Sealed packs not sent at their current size, oldest first.
    private func unsentPacks(verified: (String, String) -> Bool) throws -> [SealedPack] {
        let ids = try packIDs().dropLast()
        // When the server was queried, reopen receipts for objects it no longer holds.
        let done = try db.query("SELECT name, bytes, sha256 FROM backup WHERE kind = 'pack'") { row in
            (row.text(0), row.int(1), row.text(2))
        }
        var sent: [String: Int64] = [:]
        for (name, bytes, hash) in done {
            if bytes == 0 || verified(name, hash) {
                sent[name] = bytes
            } else {
                // An interrupted repair must still be due after today's snapshot is recorded.
                try db.run("DELETE FROM backup WHERE kind = 'pack' AND name = ?1", [.text(name)])
            }
        }
        return try ids.compactMap { id in
            let url = packsFolder.appending(path: "\(id).pack")
            let bytes = Int64(try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0)
            return [0, bytes].contains(sent["\(id)"]) ? nil : SealedPack(id: id, url: url, bytes: bytes)
        }
    }

    private func sendPack(_ pack: SealedPack, source backupDevice: String, held: Set<String>) async throws {
        // Mapped, not read, then sent from the file: 64 MB stays on disk.
        let (sha, bytes) = try await paced {
            let body = try Data(contentsOf: pack.url, options: .alwaysMapped)
            return (sha256Hex(body), Int64(body.count))
        }
        if held.contains(sha) {
            try record("pack", pack.name, bytes: bytes, sha256: sha, "held")
            return
        }
        try await client.putPack(source: backupDevice, name: pack.name, file: pack.url, sha256: sha)
        try record("pack", pack.name, bytes: bytes, sha256: sha, "sent")
    }

    /// `VACUUM INTO` from a connection of its own: a read of the receipts as they are, which capture keeps writing
    /// meanwhile (`Export.Backup` does the same).
    private func sendSnapshot(
        _ date: String, source backupDevice: String, keptLess: [ClosedRange<CaptureInstant>]
    ) async throws {
        let file = prepared.appending(path: "source-\(date).sqlite")
        try? FileManager.default.removeItem(at: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let (sha, bytes) = try await paced {
            try SQLite(path: source.directory.appending(path: "source.sqlite").path, readOnly: true)
                .execute("VACUUM INTO '\(file.path.replacing("'", with: "''"))'")
            if !keptLess.isEmpty {
                let copy = try SQLite(path: file.path)
                for stretch in keptLess.map(Self.evidenceStretch) {
                    try SourceStore.clearEvidence(in: copy, recordedIn: stretch)
                }
            }
            let body = try Data(contentsOf: file, options: .alwaysMapped)
            return (sha256Hex(body), Int64(body.count))
        }
        try await client.putSourceDB(source: backupDevice, file: file, sha256: sha)
        try record("snapshot", date, bytes: bytes, sha256: sha, "sent")
    }

    // MARK: Pacing and outcomes

    /// In the background, CPU work is followed by a rest as long as it took (as for fragments: iOS kills a background
    /// app that holds the CPU).
    private func paced<T>(_ work: () async throws -> T) async throws -> T {
        let start = ContinuousClock.now
        let result = try await work()
        if inBackground() { try await rest(start.duration(to: .now)) }
        return result
    }

    /// Runs one item. Returns `false` to stop the round: the server is down or busy, or the token refused (all but
    /// `ServerClient.refuses`), it goes next round.
    /// Only a permanently refused pack is recorded as skipped. Snapshot and local file errors stay due.
    private func attempt(
        _ kind: String, _ name: String, _ skipped: inout [String], _ send: () async throws -> Void
    ) async throws -> Bool {
        do {
            try await send()
        } catch let error as ServerClient.ClientError {
            guard case .server(let status, _, _) = error, ServerClient.refuses(status) else {
                return false
            }
            if kind == "pack" { try record(kind, name, bytes: 0, sha256: nil, "skipped: \(error)") }
            skipped.append("\(kind) \(name): \(error)")
        } catch let error as URLError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            skipped.append("\(kind) \(name): \(error)")
        }
        return true
    }

    private func record(_ kind: String, _ name: String, bytes: Int64, sha256: String?, _ outcome: String) throws {
        try db.run(
            "INSERT OR REPLACE INTO backup VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            [
                .text(kind), .text(name), .int(bytes), sha256.map { .text($0) } ?? .null, .text(outcome),
                .int(Int64(Date.now.timeIntervalSince1970 * 1000)),
            ])
    }
}
