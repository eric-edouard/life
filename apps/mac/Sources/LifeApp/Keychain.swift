import Foundation
import Security

/// The app's few secrets, as generic passwords under `service`.
enum Keychain {
    /// "Life" only for a build signed by a team (a release): an ad-hoc or unsigned dev build gets its own service, so
    /// running one never reads the owner's items (macOS would ask him once per item, per build).
    static let service = isTeamSigned() ? "Life" : "Life (development build)"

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

}
