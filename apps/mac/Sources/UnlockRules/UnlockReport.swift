/// What `life-unlock` says of one try, in fixed words only: never a value, a length or a count of characters. Life's
/// server reads it (`host/platform/unlock-session.ts`) and keeps it as the record of the try.
public struct UnlockReport: Encodable, Equatable, Sendable {
    public enum Outcome: String, Encodable, Sendable {
        case unlocked, wrong, unknown, refused
        /// The password may still be typed there.
        case notCleared = "not-cleared"
    }

    public enum Why: String, Encodable, Sendable {
        case noAccessibility = "no-accessibility"
        case noPostAccess = "no-post-access"
        case otherUser = "other-user"
        case notLocked = "not-locked"
        case fieldDisabled = "field-disabled"
        case noField = "no-field"
        case ended
        case fillRefused = "fill-refused"
        case notTyped = "not-typed"
        case fieldChanged = "field-changed"
        case timeLimit = "time-limit"
        /// With `not-cleared`: macOS also counted a failed try.
        case wrong
    }

    /// How far the try got.
    public enum Stage: String, Encodable, Sendable { case checked, shown, filled, submitted }

    /// What it took to show the field.
    public enum Reveal: String, Encodable, Sendable { case activity, shift }

    public var outcome: Outcome
    public var why: Why?
    public var stage: Stage
    public var revealed: Reveal?
    /// Secure fields in the lock window when the field was found.
    public var secureFields: Int?
    /// Nil: nothing was written there.
    public var cleared: Bool?

    public init(
        outcome: Outcome, why: Why? = nil, stage: Stage, revealed: Reveal? = nil, secureFields: Int? = nil,
        cleared: Bool? = nil
    ) {
        self.outcome = outcome
        self.why = why
        self.stage = stage
        self.revealed = revealed
        self.secureFields = secureFields
        self.cleared = cleared
    }
}
