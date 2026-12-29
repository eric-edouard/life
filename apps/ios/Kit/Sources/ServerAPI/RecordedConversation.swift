import Foundation

/// A recorded conversation as `GET /conversations/{id}` gives it: its capture range and the jobs whose turns start
/// inside it, each with its time map.
public struct RecordedConversation: Sendable, Decodable, Equatable {
    private static let millisPerSecond: Double = 1_000

    public var captureStartedAt: Date
    public var captureEndedAt: Date
    public var parts: [ConversationPart]

    /// What plays the conversation: per job, in order, the audio from the first moment inside its range to the last (a
    /// job's stretches outside the range are someone else's conversation); a job with none is left out.
    public var spans: [RecordingSpan] {
        let range = Self.millis(captureStartedAt)..<Self.millis(captureEndedAt)
        return parts.compactMap { part in
            part.audioMillis(inside: range).map { millis in
                RecordingSpan(
                    job: part.jobId, start: millis.lowerBound / Self.millisPerSecond,
                    end: millis.upperBound / Self.millisPerSecond)
            }
        }
    }

    private static func millis(_ date: Date) -> Int64 {
        Int64((date.timeIntervalSince1970 * millisPerSecond).rounded())
    }
}
