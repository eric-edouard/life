import CryptoKit
import Foundation
import Security

/// The app's few secrets, as generic passwords under `service`.
enum Keychain {
    /// "Life" only for a build signed by a team (a release): an ad-hoc or unsigned dev build gets its own service, so
    /// running one never reads the owner's items (macOS would ask him once per item, per build).
    static let service = isTeamSigned() ? "Life" : "Life (development build)"
    /// Shared iCloud Keychain service matching iOS `BackupKeys.swift` (`kSecAttrSynchronizable = true`).
    private static let syncedBackupService = "life.backup-key"

    static func isTeamSigned() -> Bool {
        var code: SecCode?
        var staticCode: SecStaticCode?
        var info: CFDictionary?
        guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
            SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode,
            SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info)
                == errSecSuccess
        else { return false }
        return (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] is String
    }

    static func read(_ name: String) -> String? {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
            kSecAttrAccount as String: name, kSecReturnData as String: true,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess, let d = item as? Data else { return nil }
        return String(decoding: d, as: UTF8.self)
    }

    /// Every secret kept for Life, by name: the helper takes what it reads from its environment.
    static func all() -> [String: String] {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
            kSecMatchLimit as String: kSecMatchLimitAll, kSecReturnAttributes as String: true,
        ]
        var items: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &items) == errSecSuccess,
            let list = items as? [[String: Any]]
        else { return [:] }
        var out: [String: String] = [:]
        for name in list.compactMap({ $0[kSecAttrAccount as String] as? String }) {
            out[name] = read(name)
        }
        return out
    }

    /// Saves a backup recovery key into iCloud Keychain (`life.backup-key`, matching iOS `BackupKeys.swift`) so
    /// another Mac or iPhone on the same Apple Account can unlock the backup without typing.
    @discardableResult
    static func saveSyncedBackupKey(_ key: String, place: String) -> Bool {
        let id = SHA256.hash(data: Data(key.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: syncedBackupService,
            kSecAttrSynchronizable as String: true,
            kSecAttrAccount as String: id,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
            kSecAttrLabel as String: "Life backup key",
            kSecAttrComment as String: place,
            kSecValueData as String: Data(key.utf8),
        ]
        let status = SecItemAdd(item as CFDictionary, nil)
        return status == errSecSuccess || status == errSecDuplicateItem
    }

    /// Reads synced Life backup keys from iCloud Keychain (newest first) for zero-typing Touch ID / password unlock.
    static func readSyncedBackupKeys() -> [String] {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: syncedBackupService,
            kSecAttrSynchronizable as String: true,
            kSecReturnData as String: true,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        var found: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &found) == errSecSuccess,
            let rows = found as? [[String: Any]]
        else { return [] }
        return
            rows
            .sorted {
                let lhs = $0[kSecAttrCreationDate as String] as? Date ?? .distantPast
                let rhs = $1[kSecAttrCreationDate as String] as? Date ?? .distantPast
                return lhs > rhs
            }
            .compactMap { row in
                (row[kSecValueData as String] as? Data).flatMap {
                    String(data: $0, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
                }
            }
            .filter { !$0.isEmpty }
    }

    /// Backfills the local `backup.key` into iCloud Keychain (`life.backup-key`) during macOS `prepareMove()`
    /// if missing, so the receiving Mac can unlock the backup via Touch ID / iCloud Keychain.
    @discardableResult
    static func backfillSyncedBackupKey(
        stateDir: URL? = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
            .first?.appendingPathComponent("Life"),
        place: String = "Life backup"
    ) -> Bool {
        guard let keyURL = stateDir?.appendingPathComponent("backup.key") else { return false }
        let raw: String
        do {
            raw = try String(contentsOf: keyURL, encoding: .utf8)
        } catch {
            return false
        }
        let key = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty else { return false }
        if readSyncedBackupKeys().contains(key) { return true }
        return saveSyncedBackupKey(key, place: place)
    }
}
