import CryptoKit
import Foundation

/// Unlock from iPhone's three calls, his phone's app only (`POST /unlock/key`, `/unlock/challenge`, `/unlock/grant`,
/// `unlock-routes.ts`). Never in `read_settings`; what the Mac holds is `read_settings`' `hostUnlock`.
public enum HostUnlock {
    /// His phone's public key, sent so the Mac's admin prompt can show its short code.
    public struct Key: Encodable, Sendable {
        /// The uncompressed P-256 point, hex (65 bytes, `04…`).
        public let publicKey: String
        public init(publicKey: String) { self.publicKey = publicKey }
    }

    /// The code the Mac shows in its prompt for this key (`dddd-dd`).
    public struct KeyKept: Decodable, Sendable, Equatable {
        public let code: String
        public init(code: String) { self.code = code }
    }

    /// What his phone signs: this Mac's host id (16 bytes) and a fresh nonce (32 bytes), both hex.
    public struct Challenge: Decodable, Sendable, Equatable {
        public let host: String
        public let nonce: String
        public init(host: String, nonce: String) { (self.host, self.nonce) = (host, nonce) }
    }

    /// His signature of the challenge, DER, hex.
    public struct Grant: Encodable, Sendable {
        public let signature: String
        public init(signature: String) { self.signature = signature }
    }

    public struct Done: Decodable, Sendable, Equatable {
        public let unlocked: Bool
        public init(unlocked: Bool) { self.unlocked = unlocked }
    }

    /// Lowercase hex of a key or signature.
    public static func hexOf(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    /// The short code his Mac's admin prompt shows for a public key (`shortCodeOf`, `host/platform/unlock-mac.ts`).
    public static func shortCodeOf(_ publicKey: Data) -> String {
        let d = Array(SHA256.hash(data: publicKey))
        let n = (UInt32(d[0]) << 24 | UInt32(d[1]) << 16 | UInt32(d[2]) << 8 | UInt32(d[3])) % 1_000_000
        let digits = String(format: "%06u", n)
        return "\(digits.prefix(4))-\(digits.suffix(2))"
    }

    /// The exact bytes the Mac's plug-in verifies: `"life-unlock/2" || host || nonce` (`apps/mac/unlock/plugin.m`).
    public static func messageOf(_ challenge: Challenge) -> Data? {
        guard let host = Data(hex: challenge.host), host.count == 16,
            let nonce = Data(hex: challenge.nonce), nonce.count == 32
        else { return nil }
        return Data("life-unlock/2".utf8) + host + nonce
    }
}

fileprivate extension Data {
    /// Lowercase hex, or nil on an odd length or a non-hex character.
    init?(hex: String) {
        guard hex.count.isMultiple(of: 2) else { return nil }
        var out = Data(capacity: hex.count / 2)
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            guard let byte = UInt8(hex[index..<next], radix: 16) else { return nil }
            out.append(byte)
            index = next
        }
        self = out
    }

}

/// How his unlock from this iPhone ended: his computer unlocked, he cancelled Face ID (nothing to say), or it failed
/// with why (`LifeStore.unlockHostOutcome`). A card's Unlock answers only on `unlocked`.
public enum HostUnlockOutcome: Sendable, Equatable {
    case unlocked
    case cancelled
    case failed(String)
}
