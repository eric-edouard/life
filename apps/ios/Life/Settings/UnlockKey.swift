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

    static var isAvailable: Bool { SecureEnclave.isAvailable }

    /// The key kept on this phone, if any. A re-enrolled face leaves it loadable but unable to sign: Set up makes a new one.
    static func kept() -> SecureEnclave.P256.Signing.PrivateKey? {
        guard let wrapped = Keychain.app.read(account).flatMap({ Data(base64Encoded: $0) }) else { return nil }
        do {
            return try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: wrapped)
        } catch {
            return nil
        }
    }

    /// A new key, replacing any kept one.
    static func make() throws -> SecureEnclave.P256.Signing.PrivateKey {
        var error: Unmanaged<CFError>?
        guard
            let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], &error)
        else { throw error.map { $0.takeRetainedValue() as Error } ?? CocoaError(.featureUnsupported) }
        let key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
        guard Keychain.app.save(key.dataRepresentation.base64EncodedString(), account: account) else {
            throw CocoaError(.fileWriteUnknown)
        }
        return key
    }

    /// The public half his Mac trusts: the uncompressed point (`04…`, 65 bytes).
    static func publicKeyOf(_ key: SecureEnclave.P256.Signing.PrivateKey) -> Data { key.publicKey.x963Representation }

    /// His signature of the Mac's challenge: Face ID asks first, then the enclave signs (DER).
    static func sign(_ message: Data) throws -> Data {
        let context = LAContext()
        context.localizedReason = "Unlock your computer"
        guard let wrapped = Keychain.app.read(account).flatMap({ Data(base64Encoded: $0) }) else {
            throw CocoaError(.fileReadNoSuchFile)
        }
        let key = try SecureEnclave.P256.Signing.PrivateKey(
            dataRepresentation: wrapped, authenticationContext: context)
        return try key.signature(for: message).derRepresentation
    }
}

extension UnlockState {
    /// Where this iPhone stands with the computer `view` was read from.
    static func now(_ view: SettingsView?) -> UnlockState {
        of(
            view, myCode: UnlockKey.kept().map { HostUnlock.shortCodeOf(UnlockKey.publicKeyOf($0)) },
            hasFaceID: UnlockKey.isAvailable)
    }
}
