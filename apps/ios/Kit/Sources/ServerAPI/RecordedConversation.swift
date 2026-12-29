import Foundation

/// One visible turn of a recorded conversation (`GET /conversations/{id}`'s `turns`), with its speaker,
/// prepared audio span (`nil` when audio was not kept), and per-word read-along timings (`TimedWords`).
public struct ConversationTurn: Sendable, Decodable, Equatable, Identifiable {
    public var at: Date
    public var audio: TurnClip.Audio?
    public var jobId: UUID
    public var personId: UUID?
    public var speaker: String
    public var text: String
    public var turnIndex: Int
    public var words: [[Int64]]

    public var id: String { "\(jobId.uuidString):\(turnIndex)" }

    /// Its span of the job's audio; `nil` with no audio or an empty span.
    public var span: RecordingSpan? {
        audio.flatMap { audio in
            audio.end > audio.start ? RecordingSpan(job: audio.jobId, start: audio.start, end: audio.end) : nil
        }
    }

    private enum CodingKeys: CodingKey { case at, audio, jobId, personId, speaker, text, turnIndex, words }

    public init(
        at: Date,
        audio: TurnClip.Audio? = nil,
        jobId: UUID,
        personId: UUID? = nil,
        speaker: String,
        text: String,
        turnIndex: Int,
        words: [[Int64]] = []
    ) {
        self.at = at
        self.audio = audio
        self.jobId = jobId
        self.personId = personId
        self.speaker = speaker
        self.text = text
        self.turnIndex = turnIndex
        self.words = words
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        at = try container.decode(Date.self, forKey: .at)
        audio = try container.decodeIfPresent(TurnClip.Audio.self, forKey: .audio)
        jobId = try container.decode(UUID.self, forKey: .jobId)
        personId = try container.decodeIfPresent(UUID.self, forKey: .personId)
        speaker = try container.decode(String.self, forKey: .speaker)
        text = try container.decode(String.self, forKey: .text)
        turnIndex = try container.decode(Int.self, forKey: .turnIndex)
        words = try container.decodeIfPresent([[Int64]].self, forKey: .words) ?? []
    }
}

/// A recorded conversation as `GET /conversations/{id}` gives it: its capture range, the jobs whose turns start
/// inside it (each with its time map), and its visible turns with read-along word timings.
public struct RecordedConversation: Sendable, Decodable, Equatable {
    private static let millisPerSecond: Double = 1_000

    public var captureStartedAt: Date
    public var captureEndedAt: Date
    public var parts: [ConversationPart]
    public var turns: [ConversationTurn]

    private enum CodingKeys: CodingKey { case captureStartedAt, captureEndedAt, parts, turns }

    public init(
        captureStartedAt: Date,
        captureEndedAt: Date,
        parts: [ConversationPart],
        turns: [ConversationTurn] = []
    ) {
        self.captureStartedAt = captureStartedAt
        self.captureEndedAt = captureEndedAt
        self.parts = parts
        self.turns = turns
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        captureStartedAt = try container.decode(Date.self, forKey: .captureStartedAt)
        captureEndedAt = try container.decode(Date.self, forKey: .captureEndedAt)
        parts = try container.decode([ConversationPart].self, forKey: .parts)
        turns = try container.decodeIfPresent([ConversationTurn].self, forKey: .turns) ?? []
    }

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
