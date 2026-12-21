import Foundation
import Wire

/// One missed wake turn reported by the paired Life host over the last 30 days (lane 2 contract).
public struct MissedWakeTurn: Sendable, Codable, Equatable {
    public let jobId: String
    public let turnIndex: Int
    public let at: Date?

    private enum CodingKeys: String, CodingKey {
        case jobId, turnIndex, at
    }

    public init(jobId: String, turnIndex: Int, at: Date? = nil) {
        self.jobId = jobId
        self.turnIndex = turnIndex
        self.at = at
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        jobId = try container.decode(String.self, forKey: .jobId)
        turnIndex = try container.decode(Int.self, forKey: .turnIndex)
        at = try? container.decodeIfPresent(Date.self, forKey: .at)
    }
}

/// Decodes missed wake turns from either a bare array or an object `{ "turns": [...] }`.
/// Missing fields on older hosts decode cleanly to an empty list, hiding the new flow.
public enum MissedWakeTurnsReply {
    private struct Wrapped: Decodable {
        let turns: [MissedWakeTurn]?
    }

    public static func decode(_ data: Data) throws -> [MissedWakeTurn] {
        let decoder = JSONDecoder.wire
        if let list = try? decoder.decode([MissedWakeTurn].self, from: data) {
            return list
        }
        return try decoder.decode(Wrapped.self, from: data).turns ?? []
    }
}

/// Reads deduplicated missed wake turns over 30 days from the paired Life host (lane 2 dependency).
public protocol MissedWakeTurnsSource: Sendable {
    func readMissedWakeTurns() async throws -> [MissedWakeTurn]
}

/// Fake or empty missed wake turns source for tests, previews, and hosts before lane 2 lands.
public struct StaticMissedWakeTurns: MissedWakeTurnsSource {
    public let turns: [MissedWakeTurn]

    public init(_ turns: [MissedWakeTurn] = []) {
        self.turns = turns
    }

    public func readMissedWakeTurns() async throws -> [MissedWakeTurn] {
        turns
    }
}

/// One candidate clip returned by `POST /owner-voice/candidates` (max 8).
public struct OwnerVoiceCandidate: Sendable, Codable, Equatable, Identifiable {
    public static let maxCount = 8
    public static let minimumToOffer = 3

    public let jobId: String
    public let turnIndex: Int
    public let start: Double
    public let end: Double
    public let day: String
    /// Optional transcript text and word timings when provided by a future server version.
    public let text: String?
    public let words: [[Int64]]?

    public var id: String { "\(jobId)#\(turnIndex)" }
    public var jobUUID: UUID? { UUID(uuidString: jobId) }
    public var duration: Double { max(0, end - start) }

    public init(
        jobId: String, turnIndex: Int, start: Double, end: Double, day: String,
        text: String? = nil, words: [[Int64]]? = nil
    ) {
        self.jobId = jobId
        self.turnIndex = turnIndex
        self.start = start
        self.end = end
        self.day = day
        self.text = text
        self.words = words
    }
}

/// Decodes candidate clips from a bare array or an object `{ "candidates": [...] }` / `{ "clips": [...] }`,
/// capped at `OwnerVoiceCandidate.maxCount`. Older hosts missing the field decode to `[]`.
public enum OwnerVoiceCandidatesReply {
    private struct Wrapped: Decodable {
        let candidates: [OwnerVoiceCandidate]?
        let clips: [OwnerVoiceCandidate]?
    }

    public static func decode(_ data: Data) throws -> [OwnerVoiceCandidate] {
        let decoder = JSONDecoder.wire
        if let list = try? decoder.decode([OwnerVoiceCandidate].self, from: data) {
            return Array(list.prefix(OwnerVoiceCandidate.maxCount))
        }
        let wrapped = try decoder.decode(Wrapped.self, from: data)
        let list = wrapped.candidates ?? wrapped.clips ?? []
        return Array(list.prefix(OwnerVoiceCandidate.maxCount))
    }
}

/// Result of `POST /owner-voice/confirm`.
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

    /// Plain, dash-free, apology-free explanation of why a clip was refused.
    public var plainReason: String {
        Self.plainWords(for: reason)
    }

    public static func plainWords(for reason: String?) -> String {
        guard let raw = reason?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return "Couldn’t use this clip as a voice sample."
        }
        switch raw.lowercased() {
        case "too_recent", "recent", "held", "still_held", "no_final_outcome", "pending_outcome":
            return "This request is too recent to confirm yet. Wait a couple of minutes and try again."
        case "too_short", "short":
            return "This clip is too short to use as a voice sample."
        case "overlap", "overlapping", "mixed", "mixed_speech", "not_single_speaker", "multiple_speakers":
            return "More than one voice was speaking in this clip."
        case "media", "quiet", "quiet_range", "playback":
            return "This clip includes playback or background audio and can’t be used."
        case "no_audio", "audio_unavailable", "audio_unplayable", "missing_audio", "not_found":
            return "The audio for this clip isn’t available on your computer."
        case "model_mismatch", "wrong_model", "stale_model", "unavailable", "no_model":
            return "Your computer’s voice model changed. Try a newer clip."
        case "already_answered", "duplicate":
            return "This clip was already answered."
        default:
            guard raw.contains(" ") else {
                return "Couldn’t use this clip as a voice sample."
            }
            return
                raw
                .replacingOccurrences(of: "—", with: ", ")
                .replacingOccurrences(of: "–", with: " to ")
        }
    }
}

/// Pure state machine for the clip confirmation sheet ("Is this you?").
public struct OwnerVoiceClipSession: Sendable, Equatable {
    public enum Phase: Sendable, Equatable {
        case clip
        case confirming
        case refused(String)
        case finished
    }

    public let clips: [OwnerVoiceCandidate]
    public private(set) var index: Int
    public private(set) var confirmedCount: Int
    public private(set) var totalExemplars: Int
    public private(set) var phase: Phase

    public init(
        clips: [OwnerVoiceCandidate],
        initialExemplars: Int,
        phase: Phase? = nil,
        index: Int = 0,
        confirmedCount: Int = 0
    ) {
        self.clips = Array(clips.prefix(OwnerVoiceCandidate.maxCount))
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

    public var hasMoreClips: Bool {
        index + 1 < clips.count
    }

    public var progressLabel: String? {
        guard !clips.isEmpty, clips.indices.contains(index) else { return nil }
        return "Clip \(index + 1) of \(clips.count)"
    }

    /// True when fewer than 3 clips were confirmed during this session.
    public var isStillLearning: Bool {
        confirmedCount < OwnerVoiceStatus.readyExemplars
    }

    public var endHeadline: String {
        let noun = totalExemplars == 1 ? "sample" : "samples"
        return "Life now has \(totalExemplars) \(noun) of your voice."
    }

    public var endDetail: String? {
        isStillLearning ? "Life is still learning your voice. Confirm a request when it asks." : nil
    }

    @discardableResult
    public mutating func beginConfirm() -> OwnerVoiceCandidate? {
        guard phase == .clip, let clip = currentClip else { return nil }
        phase = .confirming
        return clip
    }

    public mutating func finishConfirm(_ reply: OwnerVoiceConfirmation) {
        guard phase == .confirming else { return }
        switch reply.state {
        case .added:
            confirmedCount += 1
            totalExemplars = reply.exemplars ?? (totalExemplars + 1)
            advance()
        case .refused, .unknown:
            phase = .refused(reply.plainReason)
        }
    }

    public mutating func failConfirm(_ message: String) {
        guard phase == .confirming else { return }
        phase = .refused(message)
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

    public mutating func advanceAfterRefusal() {
        guard case .refused = phase else { return }
        advance()
    }

    private mutating func advance() {
        index += 1
        phase = clips.indices.contains(index) ? .clip : .finished
    }
}
