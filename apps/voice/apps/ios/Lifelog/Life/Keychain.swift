import Foundation
import Security

/// One generic-password item of this app's Keychain service (the app's bundle id, then ".server"): readable after first
/// unlock so background work can use it, this device only, never logged. `DeviceToken` and `LifeToken` each keep one.
/// The service is named from the app's id (`LifelogBundleID`, project.yml) in every target, so an extension that lists
/// the app's Keychain group reads the same items.
nonisolated enum Keychain {
    private static let service: String = {
        guard let id = Bundle.main.object(forInfoDictionaryKey: "LifelogBundleID") as? String else {
            preconditionFailure("LifelogBundleID missing from this target's Info.plist (project.yml)")
        }
        return "\(id).server"
    }()

    private static func query(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    static func read(_ account: String) -> String? {
        var item: CFTypeRef?
        let search = query(account).merging([
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
        ]) {
            $1
        }
        guard SecItemCopyMatching(search as CFDictionary, &item) == errSecSuccess, let data = item as? Data else {
            return nil
        }
        return String(decoding: data, as: UTF8.self)
    }

    /// Replaces the item in one write (never a delete then an add, which a crash between would leave empty), or adds it.
    @discardableResult
    static func save(_ value: String, account: String) -> Bool {
        let updated = SecItemUpdate(query(account) as CFDictionary, fields(value) as CFDictionary)
        guard updated == errSecItemNotFound else { return updated == errSecSuccess }
        return add(value, account: account)
    }

    /// Adds the item only where none is stored (a first-launch race adds one secret: the loser reads the winner's).
    @discardableResult
    static func add(_ value: String, account: String) -> Bool {
        SecItemAdd(query(account).merging(fields(value)) { $1 } as CFDictionary, nil) == errSecSuccess
    }

    /// What an item holds, and under which protection it may be read (background work reads after the first unlock).
    private static func fields(_ value: String) -> [String: Any] {
        [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
    }

    static func delete(_ account: String) { SecItemDelete(query(account) as CFDictionary) }
}
