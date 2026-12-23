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
    private static let account = "app.life.unlock.key"
    /// The key sent last. The one above stays beside it, since the Mac trusts that one until he agrees there.
    private static let newAccount = "app.life.unlock.key.new"

    static var isAvailable: Bool { SecureEnclave.isAvailable }

    /// The short codes of the keys kept on this phone.
    static var codes: [String] { [account, newAccount].compactMap { kept($0) }.map(codeOf) }

    /// A re-enrolled face leaves a key loadable but unable to sign: Set up again makes a new one.
    private static func kept(
        _ account: String, context: LAContext? = nil
    ) -> SecureEnclave.P256.Signing.PrivateKey? {
        guard let wrapped = Keychain.app.read(account).flatMap({ Data(base64Encoded: $0) }) else { return nil }
        do {
            return try SecureEnclave.P256.Signing.PrivateKey(
                dataRepresentation: wrapped, authenticationContext: context)
        } catch {
            return nil
        }
    }

    /// A new key, not kept yet (`keep`).
    static func make() throws -> SecureEnclave.P256.Signing.PrivateKey {
        var error: Unmanaged<CFError>?
        guard
            let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], &error)
        else { throw error.map { $0.takeRetainedValue() as Error } ?? CocoaError(.featureUnsupported) }
        return try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
    }

    /// Keeps the key the Mac just took. The one it trusts now (`trusted`, its code) stays, whichever place it is in.
    static func keep(_ key: SecureEnclave.P256.Signing.PrivateKey, trusted: String?) throws {
        if let last = kept(newAccount), codeOf(last) == trusted { try save(last, account) }
        try save(key, newAccount)
    }

    private static func save(_ key: SecureEnclave.P256.Signing.PrivateKey, _ account: String) throws {
        guard Keychain.app.save(key.dataRepresentation.base64EncodedString(), account: account) else {
            throw CocoaError(.fileWriteUnknown)
        }
    }

    private static func codeOf(_ key: SecureEnclave.P256.Signing.PrivateKey) -> String {
        HostUnlock.shortCodeOf(publicKeyOf(key))
    }

    /// The public half his Mac trusts: the uncompressed point (`04…`, 65 bytes).
    static func publicKeyOf(_ key: SecureEnclave.P256.Signing.PrivateKey) -> Data { key.publicKey.x963Representation }

    /// His signature of the Mac's challenge, by the key it trusts (`trusted`, its code): Face ID asks first, then the
    /// enclave signs (DER).
    static func sign(_ message: Data, trusted: String?) throws -> Data {
        let context = LAContext()
        context.localizedReason = "Unlock your computer"
        let keys = [account, newAccount].compactMap { kept($0, context: context) }
        guard let key = keys.first(where: { codeOf($0) == trusted }) ?? keys.first else {
            throw CocoaError(.fileReadNoSuchFile)
        }
        return try key.signature(for: message).derRepresentation
    }
}

extension UnlockState {
    /// Where this iPhone stands with the computer `view` was read from.
    static func now(_ view: SettingsView?) -> UnlockState {
        of(view, myCodes: UnlockKey.codes, hasFaceID: UnlockKey.isAvailable)
    }
}
