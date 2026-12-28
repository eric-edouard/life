import Foundation
import Wire

/// Request body sent to `POST /owner-voice/confirm` and `life voice owner-confirm`.
public struct OwnerVoiceConfirmRequest: Sendable, Codable, Equatable {
    public let jobId: String
    public let turnIndex: Int
    public let start: Double
    public let end: Double

    public init(jobId: String, turnIndex: Int, start: Double, end: Double) {
        self.jobId = jobId
        self.turnIndex = turnIndex
        self.start = start
        self.end = end
    }
}

/// Result of `POST /owner-voice/confirm` and `life voice owner-confirm` (`added`, or `refused` and why).
public struct OwnerVoiceConfirmation: Sendable, Decodable, Equatable {
    public enum State: String, Sendable, UnknownTolerant {
        case added, refused, unknown
    }

    public let state: State
    public let reason: String?

    public init(state: State, reason: String? = nil) {
        self.state = state
        self.reason = reason
    }
}
