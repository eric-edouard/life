import CryptoKit
import Foundation

/// Signed release metadata independently authenticating Mac upgrade metadata (never trusting unsigned XML tags alone).
public struct SignedReleaseMetadata: Codable, Equatable, Sendable {
    public let platform: String
    public let recoveryProtocol: Int
    public let rollbackShape: String
    public let sha256: String
    public let size: UInt64
    public let targetPhoneProtocolRange: String?
    public let targetProtocolRange: String?
    public let version: String

    public init(
        platform: String = "mac",
        recoveryProtocol: Int,
        rollbackShape: String,
        sha256: String,
        size: UInt64,
        targetPhoneProtocolRange: String? = nil,
        targetProtocolRange: String? = nil,
        version: String
    ) {
        self.platform = platform
        self.recoveryProtocol = recoveryProtocol
        self.rollbackShape = rollbackShape
        self.sha256 = sha256
        self.size = size
        self.targetPhoneProtocolRange = targetPhoneProtocolRange
        self.targetProtocolRange = targetProtocolRange
        self.version = version
    }

    /// Verifies an Ed25519 signature over canonical sorted-key JSON bytes against a raw 32-byte base64 public key.
    public func verify(signatureBase64: String, publicKeyBase64: String) -> Bool {
        guard platform == "mac", recoveryProtocol >= 1, size > 0,
            rollbackShape.lowercased().wholeMatch(of: /[0-9a-f]{64}/) != nil,
            sha256.lowercased().wholeMatch(of: /[0-9a-f]{64}/) != nil,
            let sig = Data(base64Encoded: signatureBase64),
            let keyBytes = Data(base64Encoded: publicKeyBase64)
        else { return false }
        let normalized = Self(
            platform: platform,
            recoveryProtocol: recoveryProtocol,
            rollbackShape: rollbackShape.lowercased(),
            sha256: sha256.lowercased(),
            size: size,
            targetPhoneProtocolRange: targetPhoneProtocolRange,
            targetProtocolRange: targetProtocolRange,
            version: version
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        do {
            let key = try Curve25519.Signing.PublicKey(rawRepresentation: keyBytes)
            let payload = try encoder.encode(normalized)
            return key.isValidSignature(sig, for: payload)
        } catch {
            HelperRead.log(error)
            return false
        }
    }
}
