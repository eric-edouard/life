import CryptoKit
import Foundation

/// Unlock from iPhone's sealing, one implementation for both ends: the phone seals its computer's password to a key the
/// Mac's `life-unlock` made for this one try, so nothing between them (Life's server included) can read it.
public enum UnlockSeal {
    /// A longer password is refused when he saves it.
    public static let longestPassword = 255
    /// Every sealed password has this one size, so it says nothing about the password's length.
    public static let sealedBytes = keyBytes + paddedBytes + tagBytes

    private static let keyBytes = 32
    /// One byte of length, then the password, then zeros.
    private static let paddedBytes = longestPassword + 1
    private static let tagBytes = 16
    private static let suite = HPKE.Ciphersuite.Curve25519_SHA256_ChachaPoly
    private static let info = Data("app.life.unlock.v1".utf8)

    public enum Failure: Error { case tooLong, unreadable }

    public static func fits(_ password: String) -> Bool {
        !password.isEmpty && password.utf8.count <= longestPassword
    }

    public static func seal(_ password: String, to publicKey: Data) throws -> Data {
        guard fits(password) else { throw Failure.tooLong }
        var plain = Data(count: paddedBytes)
        defer { plain.resetBytes(in: 0..<plain.count) }
        plain[0] = UInt8(password.utf8.count)
        plain.replaceSubrange(1..<(1 + password.utf8.count), with: password.utf8)
        var sender = try HPKE.Sender(
            recipientKey: Curve25519.KeyAgreement.PublicKey(rawRepresentation: publicKey), ciphersuite: suite,
            info: info)
        let sealed = try sender.seal(plain)
        return sender.encapsulatedKey + sealed
    }

    /// The opened bytes are wiped before this returns; the string macOS needs can't be, and goes with the process.
    public static func open(_ sealed: Data, with key: Curve25519.KeyAgreement.PrivateKey) throws -> String {
        guard sealed.count == sealedBytes else { throw Failure.unreadable }
        var recipient = try HPKE.Recipient(
            privateKey: key, ciphersuite: suite, info: info, encapsulatedKey: Data(sealed.prefix(keyBytes)))
        var plain = try recipient.open(Data(sealed.dropFirst(keyBytes)))
        defer { plain.resetBytes(in: 0..<plain.count) }
        guard plain.count == paddedBytes,
            let password = String(bytes: plain.dropFirst().prefix(Int(plain[plain.startIndex])), encoding: .utf8)
        else { throw Failure.unreadable }
        return password
    }
}
