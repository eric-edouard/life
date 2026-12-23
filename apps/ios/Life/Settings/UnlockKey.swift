import CryptoKit
import Foundation
import LifeNavigation
import LifeTransport
import LifeWire
import LocalAuthentication
import MacLink

/// His phone's unlock key: a P-256 key made in this iPhone's Secure Enclave, usable only after Face ID with today's
/// enrolled faces (`.biometryCurrentSet`), never leaving the phone. The Keychain keeps only the enclave's wrapped
/// handle (`dataRepresentation`), useless on any other device. His Mac trusts its public half once, by his admin
/// prompt showing its short code (plan/2026-12-21-your-host-and-your-data.md, Part 4). Nonisolated: `sign` waits on Face
/// ID off the main actor (`LifeStore.unlockHostOutcome`).
nonisolated enum UnlockKey {
    /// The keys the Mac could want, oldest first, a line each: a new one never takes the place of one it trusts or could
    /// still agree to (`UnlockKeys`).
    private static let account = "app.life.unlock.key"

    /// The short codes of the keys kept on this phone.
    static var codes: [String] { kept().map(codeOf) }

    /// A re-enrolled face leaves a key loadable but unable to sign.
    private static func kept(context: LAContext? = nil) -> [SecureEnclave.P256.Signing.PrivateKey] {
        (Keychain.app.read(account) ?? "").split(separator: "\n").compactMap { line in
            guard let wrapped = Data(base64Encoded: String(line)) else { return nil }
            do {
                return try SecureEnclave.P256.Signing.PrivateKey(
                    dataRepresentation: wrapped, authenticationContext: context)
            } catch {
                return nil
            }
        }
    }

    private static func keep(_ keys: [SecureEnclave.P256.Signing.PrivateKey]) -> Bool {
        let lines = keys.map { $0.dataRepresentation.base64EncodedString() }
        return Keychain.app.save(lines.joined(separator: "\n"), account: account)
    }

    /// Drops the keys older than the one the Mac trusts. A write that fails leaves them, to go another time.
    static func dropSuperseded(trusted: String?) {
        let held = codes
        let stay = UnlockKeys.current(held, trusted: trusted)
        if stay.count < held.count { _ = keep(kept().filter { stay.contains(codeOf($0)) }) }
    }

    private static func codeOf(_ key: SecureEnclave.P256.Signing.PrivateKey) -> String {
        HostUnlock.shortCodeOf(publicKeyOf(key))
    }

    /// The public half his Mac trusts: the uncompressed point (`04…`, 65 bytes).
    static func publicKeyOf(_ key: SecureEnclave.P256.Signing.PrivateKey) -> Data { key.publicKey.x963Representation }

    /// His signature of the Mac's challenge by the key of `code`: Face ID asks first, then the enclave signs (DER).
    static func sign(_ message: Data, code: String) throws -> Data {
        let context = LAContext()
        context.localizedReason = "Unlock your computer"
        guard let key = kept(context: context).first(where: { codeOf($0) == code }) else {
            throw CocoaError(.fileReadNoSuchFile)
        }
        return try key.signature(for: message).derRepresentation
    }
}
