import Foundation
import Wire

/// Minimal turn reference sent to `POST /owner-voice/candidates` (`{ jobId, turnIndex }`).
/// Kept distinct from lane 2's `HeyLifeReadiness.MissedWakeTurn` and `ThreadWireEntry.VoiceTurnRef` in `LifeWire`
/// so rebasing on `main` after PR #4349 creates no duplicate types.
public struct OwnerVoiceTurnInput: Sendable, Codable, Equatable {
    public let jobId: String
    public let turnIndex: Int

    public init(jobId: String, turnIndex: Int) {
        self.jobId = jobId
        self.turnIndex = turnIndex
    }
}

/// Decodes `missedWakeTurns` from the host's `read_hey_life_readiness` JSON payload
/// (`{ observedAt, missedWakeTurns: [{ jobId, turnIndex, at }], wakes, provider, voiceServerReachable }`).
/// Missing fields on older hosts decode cleanly to an empty list, hiding the new flow.
public enum OwnerVoiceReadinessTurns {
    private struct Payload: Decodable {
        let missedWakeTurns: [OwnerVoiceTurnInput]?
    }

    public static func decode(_ data: Data) throws -> [OwnerVoiceTurnInput] {
        try JSONDecoder.wire.decode(Payload.self, from: data).missedWakeTurns ?? []
    }
}

/// Supplies deduplicated 30-day missed wake turns from the paired Life host's `read_hey_life_readiness` tool
/// (lane 2 PR #4349; wired to `HeyLifeReadiness.missedWakeTurns` once #4349 lands on `main`).
public protocol MissedWakeTurnsSource: Sendable {
    func readMissedWakeTurns() async throws -> [OwnerVoiceTurnInput]
}

/// Fake or empty missed wake turns source for tests, previews, and hosts before lane 2 lands.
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

/// One candidate clip returned by `POST /owner-voice/candidates` (`{ candidates: [...] }`, max 8).
public struct OwnerVoiceCandidate: Sendable, Codable, Equatable, Identifiable {
    public static let maxCount = 8
    public static let maxRequestTurns = 500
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

/// Decodes `POST /owner-voice/candidates` response `{ "candidates": [...] }` (lane 1 OpenAPI `OwnerVoiceCandidates`),
/// capped at `OwnerVoiceCandidate.maxCount`. Older hosts omitting `candidates` decode to `[]`.
public enum OwnerVoiceCandidatesReply {
    private struct Wrapped: Decodable {
        let candidates: [OwnerVoiceCandidate]?
    }

    public static func decode(_ data: Data) throws -> [OwnerVoiceCandidate] {
        let list = try JSONDecoder.wire.decode(Wrapped.self, from: data).candidates ?? []
        return Array(list.prefix(OwnerVoiceCandidate.maxCount))
    }
}

/// Result of `POST /owner-voice/confirm` (lane 1 OpenAPI `OwnerVoiceConfirm`).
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
        case "too_recent":
            return "This request is too recent to confirm yet. Wait a couple of minutes and try again."
        case "too_short":
            return "This clip is too short to use as a voice sample."
        case "overlap":
            return "More than one voice was speaking in this clip."
        case "media":
            return "This clip includes playback or background audio and can’t be used."
        case "quiet":
            return "This clip was recorded during quiet playback and can’t be used."
        case "no_audio":
            return "The audio for this clip isn’t available on your computer."
        case "answered":
            return "This clip was already answered."
        case "someone_else":
            return "Life thinks this was someone else."
        case "model_unavailable":
            return "Local speech recognition isn’t ready on your computer."
        case "identity_unavailable":
            return "Voice recognition isn’t available on your computer right now. Try again in a moment."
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

    /// True when fewer than 3 clips were confirmed during this session, or when the final server count is unavailable.
    public var isStillLearning: Bool {
        guard totalExemplars != nil else { return true }
        return confirmedCount < OwnerVoiceStatus.readyExemplars
    }

    public var endHeadline: String {
        guard let totalExemplars else { return "Life saved your answers." }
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
            // Never show or publish a provisional per-clip count: clear until `GET /owner-voice` returns the grouped total.
            totalExemplars = reply.exemplars.map { max(0, $0) }
            advance()
        case .refused, .unknown:
            phase = .refused(reply.plainReason)
        }
    }

    public mutating func failConfirm(_ message: String) {
        guard phase == .confirming else { return }
        phase = .refused(message)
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

    public mutating func advanceAfterRefusal() {
        guard case .refused = phase else { return }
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
