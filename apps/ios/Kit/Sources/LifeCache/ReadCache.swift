import LifeTransport
import CryptoKit
import Foundation
import Synchronization

/// The last good answer of each read, as the tool's JSON text, one file per key: a cold start with no Mac in reach
/// still has something to show (as stale). Out of backups, like the library's derived files; a file it cannot read is
/// as if there were none.
public struct ReadCache: Sendable {
    public typealias FileManagerProvider = @Sendable () -> FileManager
    /// Distinguishes a missing cache entry from a protected-while-locked file or an unreadable/wrong-key entry during
    /// one-time cache migration so locked files defer completion without dropping offline data.
    package enum MigrationLoad: Sendable, Equatable {
        case loaded(text: String, at: Date)
        case missing
        case unavailable
        case unreadable
    }

    public static let maxFiles: Int = 64
    public static let maxBytes: Int64 = 16 * 1024 * 1024

    private final class ClearFence: Sendable {
        let state = Mutex<UInt64>(0)
    }

    /// Snapshot of a cache's clear epoch captured on the caller's actor before hopping off-main.
    public struct WriteGate: Sendable {
        private let cache: ReadCache
        private let epoch: UInt64

        fileprivate init(cache: ReadCache, epoch: UInt64) {
            self.cache = cache
            self.epoch = epoch
        }

        /// Writes and prunes off the caller's actor only if `clear()` has not run since this gate was captured.
        @concurrent nonisolated public func store(_ text: String, key: String, asked: Date = Date()) async {
            cache.storeIfCurrent(text, key: key, asked: asked, epoch: epoch)
        }
    }

    private let files: FileManagerProvider
    private let directory: URL
    private let encryptionKey: SymmetricKey?
    private let fence = ClearFence()

    public init(directory: URL, files: @escaping FileManagerProvider = { .default }) {
        self.files = files
        self.directory = directory
        encryptionKey = nil
    }

    /// Messaging page one, encrypted under a pairing-specific key derived from the install's Keychain secret.
    public init(
        directory: URL, secret: Data, pairing: LifeEndpoint, files: @escaping FileManagerProvider = { .default }
    ) {
        self.files = files
        self.directory = directory
        encryptionKey = HKDF<SHA256>.deriveKey(
            inputKeyMaterial: SymmetricKey(data: secret), salt: Data(pairing.clientID.utf8),
            info: Data(("life-chat-list-cache-v1\0" + pairing.origin.absoluteString).utf8), outputByteCount: 32)
    }

    private func file(_ key: String) -> URL {
        // A key is a read's name, plus a matter's id: never a path.
        directory.appending(path: key.replacing(/[^A-Za-z0-9_.-]/, with: "_") + ".json")
    }

    /// Keeps `text` as read at `asked`, when its read was asked: the date a cold start shows it as.
    public func store(_ text: String, key: String, asked: Date = Date()) {
        guard let data = encoded(text, key: key) else { return }
        fence.state.withLock { _ in
            if writeEncoded(data, key: key, asked: asked) { prune() }
        }
    }

    /// Captures the current clear epoch synchronously so an off-main write cannot land after `clear()`.
    public func writeGate() -> WriteGate {
        WriteGate(cache: self, epoch: fence.state.withLock { $0 })
    }

    private func storeIfCurrent(_ text: String, key: String, asked: Date, epoch: UInt64) {
        guard fence.state.withLock({ $0 == epoch }) else { return }
        guard let data = encoded(text, key: key) else { return }
        fence.state.withLock { current in
            guard current == epoch else { return }
            if writeEncoded(data, key: key, asked: asked) { prune() }
        }
    }

    // A cached settings answer must neither retain AI attempts nor validate a stripped answer as current.
    private func offlineData(_ data: Data, key: String) -> Data? {
        guard key == "read_settings" else { return data }
        do {
            guard var settings = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
            guard var overview = settings["aiOverview"] as? [String: Any],
                overview.removeValue(forKey: "privacy") != nil
            else { return data }
            settings["aiOverview"] = overview
            settings["version"] = nil
            return try JSONSerialization.data(withJSONObject: settings)
        } catch { return nil }
    }

    private func encoded(_ text: String, key: String) -> Data? {
        guard let plain = offlineData(Data(text.utf8), key: key) else { return nil }
        guard let encryptionKey else { return plain }
        do {
            return try AES.GCM.seal(plain, using: encryptionKey).combined
        } catch {
            return nil
        }
    }

    private func writeEncoded(_ data: Data, key: String, asked: Date) -> Bool {
        var folder: URL = directory
        do { try files().createDirectory(at: folder, withIntermediateDirectories: true) } catch { return false }
        var excluded: URLResourceValues = .init()
        excluded.isExcludedFromBackup = true
        do { try folder.setResourceValues(excluded) } catch { return false }
        #if os(iOS)
            let options: Data.WritingOptions = encryptionKey == nil ? [.atomic] : [.atomic, .completeFileProtection]
        #else
            let options: Data.WritingOptions = [.atomic]
        #endif
        var stored: URL = file(key)
        do {
            try data.write(to: stored, options: options)
            try stored.setResourceValues(excluded)
            try files().setAttributes([.modificationDate: asked], ofItemAtPath: stored.path)
            return true
        } catch { return false }
    }

    /// The text kept and when its read was asked.
    public func load(_ key: String) -> (text: String, at: Date)? {
        guard case let .loaded(text, timestamp) = loadForMigration(key) else { return nil }
        return (text, timestamp)
    }

    /// Reads a cached entry without exposing plaintext on disk or dropping locked files.
    package func loadForMigration(_ key: String) -> MigrationLoad {
        let url: URL = file(key)
        let data: Data
        let timestamp: Date
        do {
            data = try Data(contentsOf: url)
            guard let date = try url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
            else { return .unavailable }
            timestamp = date
        } catch CocoaError.fileReadNoSuchFile { return .missing } catch { return .unavailable }
        let plain: Data
        do {
            if let encryptionKey {
                plain = try AES.GCM.open(AES.GCM.SealedBox(combined: data), using: encryptionKey)
            } else {
                plain = data
            }
        } catch { return .unreadable }
        guard let offline = offlineData(plain, key: key), let text = String(data: offline, encoding: .utf8) else {
            return .unreadable
        }
        return .loaded(text: text, at: timestamp)
    }

    private func prune() {
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
        let urls: [URL] =
            (try? files().contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys))) ?? []
        // The thread bundle also holds unsent asks and phone changes, not merely reloadable history.
        let durable: Set<String> = .init(
            ["queued_answers", "thread", "dismissed_thread_appearances"].map { file($0).lastPathComponent })
        let entries = urls.filter { !durable.contains($0.lastPathComponent) }.compactMap {
            url -> (URL, Int64, Date)? in
            guard let values = try? url.resourceValues(forKeys: keys) else { return nil }
            return (url, Int64(values.fileSize ?? 0), values.contentModificationDate ?? .distantPast)
        }.sorted { $0.2 < $1.2 }
        var count: Int = entries.count
        var bytes: Int64 = entries.reduce(Int64(0)) { $0 + $1.1 }
        for entry in entries where count > Self.maxFiles || bytes > Self.maxBytes {
            do { try files().removeItem(at: entry.0) } catch { continue }
            count -= 1
            bytes -= entry.1
        }
    }

    public func clear() {
        fence.state.withLock { current in
            current &+= 1
            try? files().removeItem(at: directory)
        }
    }
}
