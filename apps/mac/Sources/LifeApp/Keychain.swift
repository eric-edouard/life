import Foundation
import Security

/// The app's few secrets, as generic passwords under `service`.
enum Keychain {
    /// "Life" only for a build signed by a team (a release): an ad-hoc or unsigned dev build gets its own service, so
    /// running one never reads the owner's items (macOS would ask him once per item, per build).
    static let service = isTeamSigned() ? "Life" : "Life (development build)"
    /// The service name matches iOS `BackupKeys.swift` (`kSecAttrSynchronizable = true`).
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

    /// The key of Life's encrypted folder, by its volume. A service of its own: every helper gets what is under `service`.
    private static let storageService = service + " storage"

    static func storageKey(of volume: String) -> String? { read(volume, service: storageService) }

    /// Kept on this Mac alone, and read back before it counts.
    static func saveStorageKey(_ key: String, of volume: String) -> Bool {
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: storageService,
            kSecAttrAccount as String: volume,
        ]
        SecItemDelete(item as CFDictionary)
        let added = item.merging([
            kSecValueData as String: Data(key.utf8), kSecAttrLabel as String: "Life's encrypted files",
        ]) { _, new in new }
        return SecItemAdd(added as CFDictionary, nil) == errSecSuccess && storageKey(of: volume) == key
    }

    static func forgetStorageKey(of volume: String) {
        SecItemDelete(
            [
                kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: storageService,
                kSecAttrAccount as String: volume,
            ] as CFDictionary)
    }

    static func read(_ name: String, service: String = service) -> String? {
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

    /// Requests the newest accessible synced keys first, without an explicit user-presence check.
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
}
