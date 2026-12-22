import Foundation
import Timeline
import Wire

/// Why a conversation's words or summary wait (`waiting.reason`).
public enum WaitingReason: String, Sendable, UnknownTolerant {
    /// The Mac can't run its model calls: signed out, or at the plan's limit.
    case macAway
    case creditsOut, transcriptionOff
    /// Heard-through stalled while the Pendant records.
    case phoneQuiet
    case unknown
}
