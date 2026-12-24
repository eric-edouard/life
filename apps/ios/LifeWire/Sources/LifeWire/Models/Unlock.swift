/// `POST /unlock/start`'s answer: the key this one try is sealed to, or why the computer can't be unlocked now.
public struct UnlockStartAnswer: Decodable, Sendable, Equatable {
    public let status: String
    public let key: String?
    public let why: String?

    public init(status: String, key: String? = nil, why: String? = nil) {
        (self.status, self.key, self.why) = (status, key, why)
    }
}

/// `POST /unlock/finish`'s answer: how the try ended, and whether the field was seen empty.
public struct UnlockFinishAnswer: Decodable, Sendable, Equatable {
    public let outcome: String
    public let why: String?
    public let cleared: Bool?

    public init(outcome: String, why: String? = nil, cleared: Bool? = nil) {
        (self.outcome, self.why, self.cleared) = (outcome, why, cleared)
    }
}
