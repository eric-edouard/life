import CryptoKit
import Foundation

/// The last good answer of each read, as the tool's JSON text, one file per key: a cold start with no Mac in reach
/// still has something to show (as stale). Out of backups, like the library's derived files; a file it cannot read is
/// as if there were none.
public struct ReadCache: Sendable {
    private let directory: URL
    private let encryptionKey: SymmetricKey?

    public init(directory: URL) {
        self.directory = directory
        encryptionKey = nil
    }

    /// Messaging page one, encrypted under a pairing-specific key derived from the install's Keychain secret.
    public init(directory: URL, secret: Data, pairing: LifeEndpoint) {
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
        var folder = directory
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var excluded = URLResourceValues()
        excluded.isExcludedFromBackup = true
        try? folder.setResourceValues(excluded)
        let plain = Data(text.utf8)
        let data: Data
        if let encryptionKey {
            guard let sealed = try? AES.GCM.seal(plain, using: encryptionKey).combined else { return }
            data = sealed
        } else {
            data = plain
        }
        #if os(iOS)
            let options: Data.WritingOptions = encryptionKey == nil ? [.atomic] : [.atomic, .completeFileProtection]
        #else
            let options: Data.WritingOptions = [.atomic]
        #endif
        do { try data.write(to: file(key), options: options) } catch { return }
        var stored = file(key)
        try? stored.setResourceValues(excluded)
        try? FileManager.default.setAttributes([.modificationDate: asked], ofItemAtPath: file(key).path)
    }

    /// The text kept and when its read was asked.
    public func load(_ key: String) -> (text: String, at: Date)? {
        let url = file(key)
        guard let data = try? Data(contentsOf: url),
            let at = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        else { return nil }
        let plain: Data
        if let encryptionKey {
            guard let box = try? AES.GCM.SealedBox(combined: data),
                let opened = try? AES.GCM.open(box, using: encryptionKey)
            else { return nil }
            plain = opened
        } else {
            plain = data
        }
        return (String(decoding: plain, as: UTF8.self), at)
    }

    /// When the oldest read kept was asked, `except` one key (a file that is not a read); nil when none is kept.
    public func oldest(except key: String) -> Date? {
        let files =
            (try? FileManager.default.contentsOfDirectory(
                at: directory, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        return files.filter { $0.lastPathComponent != file(key).lastPathComponent }.compactMap {
            try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        }.min()
    }

    public func clear() { try? FileManager.default.removeItem(at: directory) }
}
