import Foundation
import Security

/// One Keychain service's generic-password items: readable after first unlock so background work can use them, this
/// device only, never logged. `DeviceToken`, `LifeToken` and `MacLinkSecret` each keep one item in the app's (`app`).
public struct Keychain: Sendable {
    public let service: String
    private let accessGroup: String?

    /// The service named from an app's id (its bundle id, then ".server"). Never rename it: a phone paired under the old
    /// name would read nothing.
    public init(appID: String, accessGroup: String? = nil) {
        service = "\(appID).server"
        self.accessGroup = accessGroup
    }

    /// The app's, named from its id (`LifeBundleID`, project.yml) in every target, so an extension that lists the app's
    /// Keychain group reads the same items.
    public static let app: Keychain = {
        guard let id = Bundle.main.object(forInfoDictionaryKey: "LifeBundleID") as? String else {
            preconditionFailure("LifeBundleID missing from this target's Info.plist (project.yml)")
        }
        return Keychain(appID: id)
    }()

    private func query(_ account: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        query[kSecAttrAccessGroup as String] = accessGroup
        return query
    }

    public func read(_ account: String) -> String? {
        guard case .found(let value) = lookUp(account) else { return nil }
        return value
    }

    /// What a read found. `unreadable` (locked before the first unlock, or any other error) never means there is none.
    public enum Lookup: Equatable, Sendable {
        case found(String)
        case missing, unreadable
    }

    public func lookUp(_ account: String) -> Lookup {
        var item: CFTypeRef?
        let search = query(account).merging([
            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
        ]) {
            $1
        }
        let status = SecItemCopyMatching(search as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else {
            return status == errSecItemNotFound ? .missing : .unreadable
        }
        return .found(String(decoding: data, as: UTF8.self))
    }

    /// Replaces the item in one write (never a delete then an add, which a crash between would leave empty), or adds it.
    @discardableResult
    public func save(_ value: String, account: String) -> Bool {
        let updated = SecItemUpdate(query(account) as CFDictionary, fields(value) as CFDictionary)
        guard updated == errSecItemNotFound else { return updated == errSecSuccess }
        return add(value, account: account)
    }

    /// Adds the item only where none is stored (a first-launch race adds one secret: the loser reads the winner's).
    @discardableResult
    public func add(_ value: String, account: String) -> Bool {
        SecItemAdd(query(account).merging(fields(value)) { $1 } as CFDictionary, nil) == errSecSuccess
    }

    /// What an item holds, and under which protection it may be read (background work reads after the first unlock).
    private func fields(_ value: String) -> [String: Any] {
        [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
    }

    public func delete(_ account: String) { SecItemDelete(query(account) as CFDictionary) }
}
