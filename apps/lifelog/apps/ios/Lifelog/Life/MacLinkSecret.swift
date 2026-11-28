import Foundation

/// The one secret this app's processes derive their Mac link keys from (`MacLinkDialer.configure`): 32 bytes, base64 in
/// the app's Keychain group, made once. The write is add-only, so a first-launch race leaves one secret: every process
/// reads back the one that landed, and the app and the notifications keep their keys across launches.
nonisolated enum MacLinkSecret {
    private static let account = "mac-link-secret"

    static let shared: Data = {
        if let stored = Keychain.read(account).flatMap({ Data(base64Encoded: $0) }), stored.count == 32 {
            return stored
        }
        var generator = SystemRandomNumberGenerator()
        let made = Data((0..<32).map { _ in UInt8.random(in: .min ... .max, using: &generator) })
        guard Keychain.add(made.base64EncodedString(), account: account) else {
            return Keychain.read(account).flatMap { Data(base64Encoded: $0) } ?? made
        }
        return made
    }()
}
