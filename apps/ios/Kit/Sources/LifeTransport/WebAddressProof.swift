import Wire
import CryptoKit
import Foundation

/// Life's `POST /web-address/proof`: the phone proves this install with App Attest, so its Mac gets its web address.
/// An empty body asks what to prove (`Challenge`) or answers `done`; the proof's answer is `done`, `waiting` or `refused`.
public enum WebAddressProof {
    /// What the Mac asks the phone to attest: the web relay's challenge, the Mac's id and its ACME account.
    public struct Challenge: Codable, Sendable, Equatable {
        public let challenge: String
        public let macId: String
        public let accountUri: String

        public init(challenge: String, macId: String, accountUri: String) {
            (self.challenge, self.macId, self.accountUri) = (challenge, macId, accountUri)
        }

        /// App Attest's `clientDataHash`: sha256(challenge's bytes ‖ macId ‖ accountUri), the text as UTF-8, as the
        /// relay checks it (`clientDataHashOf`, apps/web-relay/app-attest.ts). Nil when the challenge isn't base64.
        public var clientDataHash: Data? {
            guard let bytes = Data(base64Encoded: challenge) else { return nil }
            return Data(SHA256.hash(data: bytes + Data(macId.utf8) + Data(accountUri.utf8)))
        }
    }

    /// The attestation sent back, base64 as Apple gives the key id.
    public struct Proof: Encodable, Sendable {
        public let attestation: String
        public let keyId: String
        public let challenge: String

        public init(attestation: Data, keyId: String, challenge: String) {
            (self.attestation, self.keyId, self.challenge) = (attestation.base64EncodedString(), keyId, challenge)
        }
    }

    /// The Mac's answer: the address is there (nothing more to prove), a challenge to prove, or anything else (try
    /// again at the next open).
    public enum Answer: Sendable, Equatable {
        case done
        case prove(Challenge)
        case later

        public init(_ data: Data) {
            struct Done: Decodable { let done: String }
            if (try? JSONDecoder.json().decode(Done.self, from: data)) != nil {
                self = .done
            } else if let challenge = try? JSONDecoder.json().decode(Challenge.self, from: data) {
                self = .prove(challenge)
            } else {
                self = .later
            }
        }
    }
}
