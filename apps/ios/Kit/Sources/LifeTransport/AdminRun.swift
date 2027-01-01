import Wire

/// "Run once" on an admin command card (Vault plan, section 4): `POST /admin/run` with the card, the version his phone
/// showed and his computer's password, over the Mac link alone. The computer has macOS check the password, then runs
/// that one command and keeps nothing; how it ended reaches him on the card.
public enum AdminRun {
    /// Never logged, never kept: it lives only for the one request.
    public struct Form: Encodable, Sendable {
        public let ref: String
        public let cardVersion: String
        public let password: String

        public init(ref: String, cardVersion: String, password: String) {
            (self.ref, self.cardVersion, self.password) = (ref, cardVersion, password)
        }
    }

    /// What macOS made of the password: started, never asked for it, or refused it. The card stays open for the last two.
    public enum Outcome: String, UnknownTolerant, Sendable {
        case accepted, notAsked, refused
        case unknown
    }

    public struct Answer: Decodable, Sendable, Equatable {
        public let outcome: Outcome

        public init(outcome: Outcome) { self.outcome = outcome }
    }
}

public struct EncryptionAnswer: Decodable, Sendable {
    public let outcome: String
    public let freedBytes: Int64?
}
