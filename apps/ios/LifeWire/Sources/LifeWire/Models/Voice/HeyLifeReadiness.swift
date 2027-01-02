import Foundation

/// Local Hey Life readiness and 30-day missed wake turns (`read_hey_life_readiness`): counts, IDs and times only.
public struct HeyLifeReadiness: Codable, Sendable, Equatable, ParsedRead {
    public struct MissedWakeTurn: Codable, Sendable, Equatable {
        public let jobId: String
        public let turnIndex: Int
        public let at: Date

        public init(jobId: String, turnIndex: Int, at: Date) {
            (self.jobId, self.turnIndex, self.at) = (jobId, turnIndex, at)
        }
    }

    public struct Provider: Codable, Sendable, Equatable {
        public let lastAnswerAt: Date?
        public let lastFailureAt: Date?

        public init(lastAnswerAt: Date? = nil, lastFailureAt: Date? = nil) {
            (self.lastAnswerAt, self.lastFailureAt) = (lastAnswerAt, lastFailureAt)
        }
    }

    public struct Wakes: Codable, Sendable, Equatable {
        public let verified: Int
        public let refusedForVoice: Int
        public let windowDays: Int

        public init(verified: Int, refusedForVoice: Int, windowDays: Int = 7) {
            (self.verified, self.refusedForVoice, self.windowDays) = (verified, refusedForVoice, windowDays)
        }
    }

    public let observedAt: Date
    public let missedWakeTurns: [MissedWakeTurn]
    public let wakes: Wakes
    public let provider: Provider
    public let voiceServerReachable: Bool

    public init(
        observedAt: Date,
        missedWakeTurns: [MissedWakeTurn],
        wakes: Wakes,
        provider: Provider,
        voiceServerReachable: Bool
    ) {
        self.observedAt = observedAt
        self.missedWakeTurns = missedWakeTurns
        self.wakes = wakes
        self.provider = provider
        self.voiceServerReachable = voiceServerReachable
    }
}
