/// What this iPhone remembers about its key for one computer, never the password itself (that is in the Keychain).
public struct UnlockMemory: Codable, Equatable, Sendable {
    /// Why the password has to be typed again.
    public enum Again: String, Codable, Sendable { case wrong, faceChanged = "face-changed" }

    public var hasPassword = false
    /// Saved and never yet unlocked with: a typo is still possible.
    public var isUntried = false
    public var again: Again?
    /// The red card: his password may still be typed on the computer.
    public var isLeftTyped = false

    public init() {
        // Nothing kept yet.
    }

    public mutating func saved() {
        (hasPassword, isUntried, again) = (true, true, nil)
    }

    /// The password is gone from the Keychain.
    public mutating func forgot(_ why: Again?) {
        (hasPassword, isUntried, again) = (false, false, why)
    }

    public mutating func took(_ result: UnlockResult) {
        if result.clearsLeftTyped { isLeftTyped = false }
        if result.shows == .trouble(.leftTyped) { isLeftTyped = true }
        if result.shows == .unlocked { isUntried = false }
        if result.forgets { forgot(result.shows == .trouble(.wrong) ? .wrong : nil) }
    }

    /// The kept passwords that are not for the computer paired now: another computer's, or one he unpaired (pure).
    public static func stale(_ kept: [String], current: String?) -> [String] {
        kept.filter { $0 != current }
    }
}
