import CryptoKit
import Foundation
import Security

/// The keys of the computer's backups, in the person's own iCloud Keychain (plan/2026-12-23-phone-onboarding.md, power
/// 3): a new phone has them too, so a dead computer's backup still opens. With iCloud Keychain off they stay on this
/// iPhone. Never logged.
public struct BackupKeys: Sendable {
    public struct Kept: Equatable, Identifiable, Sendable {
        public let id: String
        /// Where its backup is: "iCloud Drive".
        public let place: String
        public let keptAt: Date?
    }

    private static let service = "life.backup-key"
    private let items: any SavedLoginItems

    public init(items: any SavedLoginItems = SystemSavedLoginItems()) { self.items = items }

    /// Keeps `key` and reads it back: true only when the Keychain holds exactly it. Kept again, it is the same item; an
    /// older backup's key is never replaced.
    public func keep(_ key: String, place: String) -> Bool {
        let id = Self.id(of: key)
        var item = Self.item(id)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        item[kSecAttrLabel as String] = "Life backup key"
        item[kSecAttrComment as String] = place
        item[kSecValueData as String] = Data(key.utf8)
        let status = items.add(item)
        return (status == errSecSuccess || status == errSecDuplicateItem) && read(id) == key
    }

    /// Every backup it holds a key of, the newest first: never the keys.
    public func list() -> [Kept] {
        var query = Self.all
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        let (status, found) = items.copyMatching(query)
        guard status == errSecSuccess, let rows = found as? [[String: Any]] else { return [] }
        return rows.compactMap { row in
            guard let id = row[kSecAttrAccount as String] as? String else { return nil }
            return Kept(
                id: id, place: row[kSecAttrComment as String] as? String ?? "Backup",
                keptAt: row[kSecAttrCreationDate as String] as? Date)
        }
        .sorted { ($0.keptAt ?? .distantPast) > ($1.keptAt ?? .distantPast) }
    }

    /// The key itself: ask who holds the phone first.
    public func read(_ id: String) -> String? {
        var query = Self.item(id)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        let (status, found) = items.copyMatching(query)
        guard status == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// Names a key without telling it (first 8 SHA-256 bytes as 16 lowercase hex chars).
    public static func id(of key: String) -> String {
        SHA256.hash(data: Data(key.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    }

    /// True only for 16 lowercase hexadecimal characters.
    public static func isValidID(_ id: String) -> Bool {
        id.utf8.count == 16 && id.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
    }

    private static var all: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrSynchronizable as String: true,
        ]
    }

    private static func item(_ id: String) -> [String: Any] {
        all.merging([kSecAttrAccount as String: id]) { $1 }
    }
}
