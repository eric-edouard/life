import Foundation
import LocalAuthentication
import Security

enum VaultFailure: Error { case unavailable, stale }

protocol VaultKey: Sendable {
    func enroll() throws
    func seal(_ data: Data) throws -> Data
    func open(_ data: Data, reason: String) throws -> Data
    func forget() throws
}

struct EnclaveVaultKey: VaultKey {
    let scope: String
    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: Data(("life.vault." + scope).utf8),
            kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecUseDataProtectionKeychain as String: true,
        ]
    }

    func enroll() throws {
        let context = LAContext()
        context.interactionNotAllowed = true
        var check = query
        check[kSecUseAuthenticationContext as String] = context
        let status = SecItemCopyMatching(check as CFDictionary, nil)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound,
            let control = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, [.privateKeyUsage, .userPresence], nil)
        else { throw VaultFailure.unavailable }
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
            kSecUseDataProtectionKeychain as String: true,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: Data(("life.vault." + scope).utf8),
                kSecAttrAccessControl as String: control,
            ] as [String: Any],
        ]
        guard SecKeyCreateRandomKey(attributes as CFDictionary, nil) != nil else { throw VaultFailure.unavailable }
    }

    private func key(_ context: LAContext) throws -> SecKey {
        var request = query
        request[kSecUseAuthenticationContext as String] = context
        request[kSecReturnRef as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &item) == errSecSuccess, let item,
            CFGetTypeID(item) == SecKeyGetTypeID()
        else { throw VaultFailure.unavailable }
        return unsafeDowncast(item, to: SecKey.self)
    }

    func seal(_ data: Data) throws -> Data {
        let context = LAContext()
        context.interactionNotAllowed = true
        defer { context.invalidate() }
        guard let recipient = SecKeyCopyPublicKey(try key(context)),
            let sealed = SecKeyCreateEncryptedData(
                recipient, .eciesEncryptionCofactorX963SHA256AESGCM, data as CFData, nil)
        else { throw VaultFailure.unavailable }
        return sealed as Data
    }

    func open(_ data: Data, reason: String) throws -> Data {
        let context = LAContext()
        context.localizedReason = reason
        defer { context.invalidate() }
        guard
            let clear = SecKeyCreateDecryptedData(
                try key(context), .eciesEncryptionCofactorX963SHA256AESGCM, data as CFData, nil)
        else { throw VaultFailure.unavailable }
        return clear as Data
    }

    func forget() throws {
        let result = SecItemDelete(query as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw VaultFailure.unavailable }
    }
}
