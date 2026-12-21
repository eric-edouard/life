import Foundation
import Wire

/// Minimal turn reference sent to `POST /owner-voice/candidates` (`{ jobId, turnIndex }`).
public struct OwnerVoiceTurnInput: Sendable, Codable, Equatable {
    public let jobId: String
    public let turnIndex: Int

    public init(jobId: String, turnIndex: Int) {
        self.jobId = jobId
        self.turnIndex = turnIndex
    }
}

/// Decodes `missedWakeTurns` from the host's `read_hey_life_readiness` JSON payload.
/// Missing fields on older hosts decode cleanly to an empty list, hiding the new flow.
public enum OwnerVoiceReadinessTurns {
    private struct Payload: Decodable {
        let missedWakeTurns: [OwnerVoiceTurnInput]?
    }

    public static func decode(_ data: Data) throws -> [OwnerVoiceTurnInput] {
        try JSONDecoder.wire.decode(Payload.self, from: data).missedWakeTurns ?? []
    }
}

/// Supplies deduplicated 30-day missed wake turns from the paired Life host's `read_hey_life_readiness` tool.
public protocol MissedWakeTurnsSource: Sendable {
    func readMissedWakeTurns() async throws -> [OwnerVoiceTurnInput]
}

/// Fake or empty missed wake turns source for tests and previews.
public struct StaticMissedWakeTurns: MissedWakeTurnsSource {
    public let turns: [OwnerVoiceTurnInput]

    public init(_ turns: [OwnerVoiceTurnInput] = []) {
        self.turns = turns
    }

    public func readMissedWakeTurns() async throws -> [OwnerVoiceTurnInput] {
        turns
    }
}

/// Loads candidate clips using missed wake turns from the paired Life host.
/// If the readiness read fails (unsupported older host or malformed payload), returns `[]` without calling
/// `POST /owner-voice/candidates`. A successful empty read still calls the server so recent "Maybe you" turns qualify.
@preconcurrency
public func loadOwnerVoiceCandidates(
    missedWakes: any MissedWakeTurnsSource,
    fetchCandidates: @Sendable ([OwnerVoiceTurnInput]) async throws -> [OwnerVoiceCandidate]
) async -> [OwnerVoiceCandidate] {
    let turns: [OwnerVoiceTurnInput]
    do {
        turns = try await missedWakes.readMissedWakeTurns()
    } catch {
        return []
    }
    guard !Task.isCancelled else { return [] }
    do {
        return try await fetchCandidates(turns)
    } catch {
        return []
    }
}

/// One pre-validated clean single-speaker clip returned by `POST /owner-voice/candidates` (`{ candidates: [...] }`, max 8).
public struct OwnerVoiceCandidate: Sendable, Codable, Equatable, Identifiable {
    public struct Word: Sendable, Codable, Equatable {
        public let text: String
        public let start: Double
        public let end: Double

        public init(text: String, start: Double, end: Double) {
            self.text = text
            self.start = start
            self.end = end
        }
    }

    public static let maxCount = 8
    public static let maxRequestTurns = 500
    public static let minimumToOffer = 3

    public let jobId: String
    public let turnIndex: Int
    public let start: Double
    public let end: Double
    public let day: String
    /// Timed words within the trimmed single-speaker run (`[{ text, start, end }]`).
    public let words: [Word]

    private enum CodingKeys: String, CodingKey {
        case jobId, turnIndex, start, end, day, words
    }

    public var id: String { "\(jobId)#\(turnIndex)" }
    public var jobUUID: UUID? { UUID(uuidString: jobId) }
    public var duration: Double { max(0, end - start) }

    /// Non-empty trimmed words for read-along playback.
    private var cleanWords: [Word] {
        words.compactMap { word in
            let trimmed = word.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return nil }
            return Word(text: trimmed, start: word.start, end: word.end)
        }
    }

    /// True only when the clip has playable audio range and timed words to read along.
    public var isPlayableWithWords: Bool {
        end > start && !cleanWords.isEmpty
    }

    /// Joined passage text and `TimedWords` tuples (`[startMs, endMs, utf16Length]`) for `ReadAlongSource`.
    /// Returns `nil` when the candidate has no words (clips without words are never shown).
    public var readAlong: (text: String, timedWords: [[Int64]])? {
        let items = cleanWords
        guard end > start, !items.isEmpty else { return nil }

        // Support both job-relative timestamps (matching `candidate.start`/`end`) and clip-relative timestamps.
        let isClipRelative =
            start > 0
            && (items.first?.start ?? 0) < start - 0.1
            && items.allSatisfy { $0.end <= duration + 0.25 }
        let base = isClipRelative ? 0.0 : start

        var joined = ""
        var tuples: [[Int64]] = []
        tuples.reserveCapacity(items.count)

        for (offset, word) in items.enumerated() {
            let piece = offset == 0 ? word.text : " " + word.text
            joined += piece
            let startMs = max(Int64(0), Int64(((word.start - base) * 1000).rounded()))
            let endMs = max(startMs, Int64(((word.end - base) * 1000).rounded()))
            tuples.append([startMs, endMs, Int64(piece.utf16.count)])
        }
        return (text: joined, timedWords: tuples)
    }

    public init(
        jobId: String, turnIndex: Int, start: Double, end: Double, day: String,
        words: [Word] = []
    ) {
        self.jobId = jobId
        self.turnIndex = turnIndex
        self.start = start
        self.end = end
        self.day = day
        self.words = words
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        jobId = try container.decode(String.self, forKey: .jobId)
        turnIndex = try container.decode(Int.self, forKey: .turnIndex)
        start = try container.decode(Double.self, forKey: .start)
        end = try container.decode(Double.self, forKey: .end)
        day = try container.decode(String.self, forKey: .day)
        words = try container.decodeIfPresent([Word].self, forKey: .words) ?? []
    }
}

/// Decodes `POST /owner-voice/candidates` response `{ "candidates": [...] }`, keeping only clips with words
/// and capping at `OwnerVoiceCandidate.maxCount`. Older hosts omitting `candidates` or `words` decode to `[]`.
public enum OwnerVoiceCandidatesReply {
    private struct Wrapped: Decodable {
        let candidates: [OwnerVoiceCandidate]?
    }

    public static func decode(_ data: Data) throws -> [OwnerVoiceCandidate] {
        let list = try JSONDecoder.wire.decode(Wrapped.self, from: data).candidates ?? []
        return Array(list.filter(\.isPlayableWithWords).prefix(OwnerVoiceCandidate.maxCount))
    }
}

/// Result of `POST /owner-voice/confirm` (`reason` is kept for logs and tests; never surfaced as a UI error state).
public struct OwnerVoiceConfirmation: Sendable, Decodable, Equatable {
    public enum State: String, Sendable, UnknownTolerant {
        case added, refused, unknown
    }

    public let state: State
    public let reason: String?
    public let exemplars: Int?

    public init(state: State, reason: String? = nil, exemplars: Int? = nil) {
        self.state = state
        self.reason = reason
        self.exemplars = exemplars
    }
}

/// Pure state machine for the clip confirmation sheet ("Is this you?").
/// No error states: refused or failed confirmations skip silently to the next clip without counting.
public struct OwnerVoiceClipSession: Sendable, Equatable {
    public enum Phase: Sendable, Equatable {
        case clip
        case confirming
        case finishing
        case finished
    }

    public let clips: [OwnerVoiceCandidate]
    public private(set) var index: Int
    public private(set) var confirmedCount: Int
    /// Server-verified exemplar count; `nil` while confirmations are unverified or when the final read fails.
    public private(set) var totalExemplars: Int?
    public private(set) var phase: Phase

    public init(
        clips: [OwnerVoiceCandidate],
        initialExemplars: Int,
        phase: Phase? = nil,
        index: Int = 0,
        confirmedCount: Int = 0
    ) {
        self.clips = Array(clips.filter(\.isPlayableWithWords).prefix(OwnerVoiceCandidate.maxCount))
        self.index = index
        self.confirmedCount = confirmedCount
        self.totalExemplars = max(0, initialExemplars)
        if let phase {
            self.phase = phase
        } else {
            self.phase = self.clips.indices.contains(index) ? .clip : .finished
        }
    }

    public var currentClip: OwnerVoiceCandidate? {
        clips.indices.contains(index) ? clips[index] : nil
    }

    public var progressLabel: String? {
        guard !clips.isEmpty, clips.indices.contains(index) else { return nil }
        return "Clip \(index + 1) of \(clips.count)"
    }

    /// One source of truth for end screens: true only when the server-verified exemplar total meets the ready threshold.
    public var isReady: Bool {
        guard let totalExemplars else { return false }
        return totalExemplars >= OwnerVoiceStatus.readyExemplars
    }

    /// True whenever the verified total is still below 3 (or unavailable).
    public var isStillLearning: Bool { !isReady }

    public var endHeadline: String {
        isReady ? "Life knows your voice better." : "Life is still learning your voice."
    }

    public var endDetail: String {
        isReady
            ? "Try saying “Hey Life” and asking a question."
            : "When Life asks if a recording is yours, let it know."
    }

    @discardableResult
    public mutating func beginConfirm() -> OwnerVoiceCandidate? {
        guard phase == .clip, let clip = currentClip else { return nil }
        phase = .confirming
        return clip
    }

    /// Counts `.added` confirmations and skips `.refused`/`.unknown` silently to the next clip.
    public mutating func finishConfirm(_ reply: OwnerVoiceConfirmation) {
        guard phase == .confirming else { return }
        if reply.state == .added {
            confirmedCount += 1
            // Never show or publish a provisional per-clip count: clear until `GET /owner-voice` returns the grouped total.
            totalExemplars = reply.exemplars.map { max(0, $0) }
        }
        advance()
    }

    /// Skips silently to the next clip without counting when a confirmation request fails.
    public mutating func skipAfterFailure() {
        guard phase == .confirming else { return }
        advance()
    }

    /// Applies the authoritative `GET /owner-voice` exemplar count before showing the end screen.
    /// On read failure (`nil` or missing `exemplars`), leaves `totalExemplars` as `nil` so no provisional total is shown.
    public mutating func applyFinalStatus(_ status: OwnerVoiceStatus?) {
        guard phase == .finishing else { return }
        totalExemplars = status?.exemplars.map { max(0, $0) }
        phase = .finished
    }

    /// Hides the clip and writes nothing to the server.
    public mutating func markNotMe() {
        guard phase == .clip else { return }
        advance()
    }

    /// Skips the clip and writes nothing to the server.
    public mutating func skip() {
        guard phase == .clip else { return }
        advance()
    }

    private mutating func advance() {
        index += 1
        if clips.indices.contains(index) {
            phase = .clip
        } else {
            phase = confirmedCount > 0 ? .finishing : .finished
        }
    }
}
