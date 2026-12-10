import Foundation
import Synchronization

/// The one secret this app's processes derive their Mac link keys from (`MacLinkDialer.configure`): 32 bytes, base64 in
/// the app's Keychain group, made once. The write is add-only, so a first-launch race leaves one secret: every process
/// reads back the one that landed, and the app and the notifications keep their keys across launches.
public enum MacLinkSecret {
    /// Never renamed: a phone's secret is stored under it.
    static let account = "mac-link-secret"

    /// The secret once read or made: a read that found none is tried again, as the Keychain is locked before the first
    /// unlock.
    private static let cached = Mutex<Data?>(nil)

    /// The stored secret, made on its first read; nil while none can be read (a Keychain locked before the first
    /// unlock), so a dial waits for one instead of dialing as another phone.
    public static func read() -> Data? {
        cached.withLock { cached in
            if let cached { return cached }
            if let kept = stored() {
                cached = kept
                return kept
            }
            let made = Data((0..<32).map { _ in UInt8.random(in: .min ... .max) })
            // Add-only: a lost race to write keeps the winner's secret, which is the one every process reads.
            let kept = Keychain.app.add(made.base64EncodedString(), account: account) ? made : stored()
            cached = kept
            return kept
        }
    }

    /// What the Keychain holds, when it holds a whole secret.
    private static func stored() -> Data? {
        guard let text = Keychain.app.read(account), let bytes = Data(base64Encoded: text), bytes.count == 32 else {
            return nil
        }
        return bytes
    }
}
