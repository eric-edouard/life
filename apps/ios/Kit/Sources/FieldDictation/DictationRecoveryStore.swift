import Foundation

/// Crash-safe on-disk recovery store for dictation recordings: raw 16 kHz mono Int16 PCM is written progressively
/// during capture beside atomic property-list metadata, and is deleted ONLY after transcribed words confirm insertion
/// into the destination draft, the user explicitly cancels/discards, or it waited past `keptFor`.
public struct DictationRecoveryStore: Sendable {
    public struct PendingRecording: Codable, Equatable, Sendable {
        public let id: UUID
        public let mode: String
        public let target: String
        public let pairingScope: String?
        public let createdAt: Date

        public init(id: UUID, mode: String, target: String, pairingScope: String?, createdAt: Date) {
            (self.id, self.mode, self.target, self.pairingScope, self.createdAt) =
                (id, mode, target, pairingScope, createdAt)
        }
    }

    public static let shared: DictationRecoveryStore = {
        let fileManager = FileManager()
        let base: URL =
            fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory
        return DictationRecoveryStore(
            directory: base.appending(path: "lifelog/dictation-recovery", directoryHint: .isDirectory))
    }()

    public let directory: URL

    public init(directory: URL) {
        self.directory = directory
    }

    /// Creates the recovery directory (excluded from iCloud backup), writes atomic metadata, and returns the `.pcm`
    /// journal URL for progressive capture.
    public func begin(
        mode: PhoneDictationMode, target: String, pairingScope: String?, createdAt: Date, id: UUID = UUID()
    ) throws -> (recording: PendingRecording, pcmURL: URL) {
        let fileManager = FileManager()
        try ensureDirectory(using: fileManager)
        let entry = PendingRecording(
            id: id, mode: mode.rawValue, target: target, pairingScope: pairingScope, createdAt: createdAt)
        let meta: Data = try PropertyListEncoder().encode(entry)
        try meta.write(to: metaURL(for: id), options: .atomic)
        let pcm: URL = pcmURL(for: id)
        if !fileManager.fileExists(atPath: pcm.path) {
            fileManager.createFile(atPath: pcm.path, contents: nil)
        }
        return (entry, pcm)
    }

    /// How long an unlanded recording waits to be tried again. Past it, it is deleted: one in a mode, pairing or chat
    /// he left is never offered again, and each holds up to ~19 MB of his voice.
    public static let keptFor: TimeInterval = 7 * 86_400

    /// All unlanded recordings with non-empty PCM audio on disk, newest first. Deletes those older than `keptFor`.
    public func pending(forTarget target: String? = nil, now: Date = .now) -> [PendingRecording] {
        let fileManager = FileManager()
        let files: [URL]
        do {
            files = try fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        } catch {
            return []
        }
        let entries: [PendingRecording] = files.compactMap { url in
            guard url.pathExtension == "plist",
                let entry: PendingRecording = readMeta(at: url)
            else { return nil }
            if now.timeIntervalSince(entry.createdAt) > Self.keptFor {
                delete(id: entry.id)
                return nil
            }
            if let target, entry.target != target { return nil }
            let pcm: URL = pcmURL(for: entry.id)
            return fileSize(at: pcm) > 0 ? entry : nil
        }
        return entries.sorted { lhs, rhs in lhs.createdAt > rhs.createdAt }
    }

    /// Most recent unlanded recording with audio for `target` whose stored `mode` and `pairingScope` match the
    /// caller's current destination. Never returns a recording from another chat, mode, or paired computer.
    public func latestPending(
        forTarget target: String, matchingMode mode: PhoneDictationMode? = nil, pairingScope: String? = nil
    ) -> PendingRecording? {
        pending(forTarget: target).first { entry in
            if let mode, entry.mode != mode.rawValue { return false }
            if let mode, mode != .appleOnDevice, entry.pairingScope != pairingScope { return false }
            return true
        }
    }

    /// Loads raw 16 kHz mono Int16 PCM bytes for a pending recording.
    public func loadPCM(id: UUID) throws -> Data {
        try Data(contentsOf: pcmURL(for: id))
    }

    /// Deletes both the `.pcm` journal and `.plist` metadata for `id`. Call ONLY after confirmed draft insertion,
    /// expiry or explicit user discard.
    public func delete(id: UUID) {
        let fileManager = FileManager()
        do { try fileManager.removeItem(at: pcmURL(for: id)) } catch { /* ignore missing file */  }
        do { try fileManager.removeItem(at: metaURL(for: id)) } catch { /* ignore missing file */  }
    }

    /// Deletes pending recovery recordings matching the exact destination (`target`, `mode`, and `pairingScope`) so an
    /// explicit discard or fresh dictation clears stale ghosts for this destination without touching unrelated modes
    /// or paired computers.
    public func deleteAll(
        forTarget target: String, matchingMode mode: PhoneDictationMode? = nil, pairingScope: String? = nil
    ) {
        for entry in pending(forTarget: target) {
            if let mode, entry.mode != mode.rawValue { continue }
            if let mode, mode != .appleOnDevice, entry.pairingScope != pairingScope { continue }
            delete(id: entry.id)
        }
    }

    private func pcmURL(for id: UUID) -> URL {
        directory.appending(path: "\(id.uuidString).pcm")
    }

    private func metaURL(for id: UUID) -> URL {
        directory.appending(path: "\(id.uuidString).plist")
    }

    private func readMeta(at url: URL) -> PendingRecording? {
        do {
            let data: Data = try Data(contentsOf: url)
            return try PropertyListDecoder().decode(PendingRecording.self, from: data)
        } catch {
            return nil
        }
    }

    private func fileSize(at url: URL) -> Int {
        do {
            let values: URLResourceValues = try url.resourceValues(forKeys: [.fileSizeKey])
            return values.fileSize ?? 0
        } catch {
            return 0
        }
    }

    private func ensureDirectory(using fileManager: FileManager) throws {
        if !fileManager.fileExists(atPath: directory.path) {
            try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        }
        var url: URL = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        do { try url.setResourceValues(values) } catch { /* ignore backup exclusion error */  }
    }
}
