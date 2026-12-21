import Foundation
import Wire

/// Validated, single-speaker recovery clip returned by `POST /owner-voice/candidates`
/// (supports both `{ text, start, end }` word objects from clean-clips and legacy `[[Int64]]` timed words).
public struct OwnerVoiceRecoveryClip: Sendable, Equatable, Decodable {
    public struct TimedWord: Sendable, Equatable, Decodable {
        public let text: String
        public let start: Double
        public let end: Double

        public init(text: String, start: Double, end: Double) {
            (self.text, self.start, self.end) = (text, start, end)
        }
    }

    public let jobId: String
    public let turnIndex: Int
    public let start: Double
    public let end: Double
    public let day: String?
    /// Readable transcript for `ReadAlong` (never empty for a playable clip).
    public let text: String
    /// Contract `TimedWords` (`[startMs, endMs, utf16Length]` relative to `start`), ready for `ReadAlong`.
    public let timedWords: [[Int64]]

    public var jobUUID: UUID? { UUID(uuidString: jobId) }

    /// A recovery clip is playable only when it has a valid audio span and non-empty words for `ReadAlong`
    /// (never a bare play button).
    public var isPlayable: Bool {
        jobUUID != nil && end > start && !text.isEmpty
    }

    public init(
        jobId: String,
        turnIndex: Int,
        start: Double,
        end: Double,
        day: String? = nil,
        text: String,
        timedWords: [[Int64]]
    ) {
        self.jobId = jobId
        self.turnIndex = turnIndex
        self.start = start
        self.end = end
        self.day = day
        self.text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        self.timedWords = timedWords
    }

    private enum CodingKeys: String, CodingKey {
        case jobId, turnIndex, start, end, day, text, words
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        jobId = try c.decode(String.self, forKey: .jobId)
        turnIndex = try c.decode(Int.self, forKey: .turnIndex)
        start = try c.decode(Double.self, forKey: .start)
        end = try c.decode(Double.self, forKey: .end)
        day = try c.decodeIfPresent(String.self, forKey: .day)
        let rawText = try c.decodeIfPresent(String.self, forKey: .text)?
            .trimmingCharacters(in: .whitespacesAndNewlines)

        if let wordObjects = try? c.decodeIfPresent([TimedWord].self, forKey: .words), !wordObjects.isEmpty {
            let built = Self.buildTimedWords(from: wordObjects, clipStart: start, clipEnd: end)
            text = (rawText?.isEmpty == false ? rawText : nil) ?? built.text
            timedWords = built.text == text ? built.timedWords : []
        } else if let legacyWords = try? c.decodeIfPresent([[Int64]].self, forKey: .words), !legacyWords.isEmpty {
            text = rawText ?? ""
            timedWords = legacyWords
        } else {
            text = rawText ?? ""
            timedWords = []
        }
    }

    /// Converts `{ text, start, end }` words (either clip-relative or job-relative seconds) into `Wire`'s
    /// `TimedWords` tuples `[startMs, endMs, utf16Length]` relative to `clipStart`.
    public static func buildTimedWords(
        from words: [TimedWord],
        clipStart: Double,
        clipEnd: Double
    ) -> (text: String, timedWords: [[Int64]]) {
        let cleaned = words.compactMap { word -> TimedWord? in
            let trimmed = word.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return nil }
            return TimedWord(text: trimmed, start: word.start, end: word.end)
        }
        guard !cleaned.isEmpty else { return ("", []) }

        let isJobRelative =
            clipStart > 0
            && cleaned.allSatisfy { $0.start >= clipStart - 0.05 && $0.end <= clipEnd + 0.5 }
        let origin = isJobRelative ? clipStart : 0

        var joined = ""
        var tuples: [[Int64]] = []
        tuples.reserveCapacity(cleaned.count)

        for (index, word) in cleaned.enumerated() {
            let piece = index == 0 ? word.text : " " + word.text
            joined += piece
            let startMs = max(0, Int64(((word.start - origin) * 1000).rounded()))
            let endMs = max(startMs, Int64(((word.end - origin) * 1000).rounded()))
            tuples.append([startMs, endMs, Int64(piece.utf16.count)])
        }
        return (joined, tuples)
    }

    /// Merges words and timings from `GET /turns/clip` when an older candidate response omitted them.
    public func withFallbackTranscript(_ clip: TurnClip) -> OwnerVoiceRecoveryClip {
        guard text.isEmpty else { return self }
        let fallbackText = clip.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !fallbackText.isEmpty else { return self }
        let spanStart = clip.span?.start ?? start
        let spanEnd = clip.span?.end ?? end
        return OwnerVoiceRecoveryClip(
            jobId: jobId,
            turnIndex: turnIndex,
            start: spanStart,
            end: spanEnd,
            day: day,
            text: fallbackText,
            timedWords: clip.words
        )
    }
}

/// Pure visibility rules, state transitions, retry policy, and plain copy for inline owner-voice recovery
/// ("That was me" on voice-refused thread entries and Pendant "Maybe you" rows).
public enum OwnerVoiceRecovery {
    /// Refusal line shown on voice-refused spoken entries (`Palette.fg` in both light and dark modes).
    public static let refusalMessage =
        "Life couldn’t recognize your voice, so your request didn’t run. Say “Hey Life” and ask again."

    /// Action button label shared across voice-refused entries and Pendant "Maybe you" rows.
    public static let actionLabel = "That was me"

    /// Prompt shown above the `ReadAlong` player when confirming a clip.
    public static let confirmPrompt = "Is this your voice? This helps Life recognize you next time."

    /// Primary confirmation button label beneath the player.
    public static let confirmButtonLabel = "Me"

    /// Exact success line shown after `POST /owner-voice/confirm` returns `added` (no repeat instruction).
    public static let addedMessage = "Life knows your voice better."

    /// Inline "That was me" on Pendant rows applies strictly to owner guesses ("Maybe you"), never other people
    /// or already-confirmed turns.
    public static func canConfirm(speaker: LatestTurns.Speaker) -> Bool {
        speaker.state == .guess && speaker.isOwner
    }

    /// A turn ref is eligible to query candidates only when its job id is a valid UUID and its turn index is non-negative.
    public static func canConfirmTurn(jobId: String, turnIndex: Int) -> Bool {
        turnIndex >= 0 && UUID(uuidString: jobId) != nil
    }

    /// "That was me" on a thread entry is eligible to query candidates only on a failed, unanswered spoken entry
    /// carrying a valid voice-refusal turn ref on a paired host.
    public static func canConfirmSpokenRefusal(
        isFailed: Bool,
        hasAnswer: Bool,
        jobId: String?,
        turnIndex: Int?,
        isHostSupported: Bool
    ) -> Bool {
        guard isFailed, !hasAnswer, isHostSupported, let jobId, let turnIndex else { return false }
        return canConfirmTurn(jobId: jobId, turnIndex: turnIndex)
    }

    /// Selects the single matching playable candidate for `(jobId, turnIndex)` from a candidates reply.
    /// Returns `nil` when the turn was not accepted as a candidate or lacks playable audio + words.
    public static func matchingCandidate(
        in candidates: [OwnerVoiceRecoveryClip],
        jobId: String,
        turnIndex: Int
    ) -> OwnerVoiceRecoveryClip? {
        candidates.first {
            $0.jobId.caseInsensitiveCompare(jobId) == .orderedSame
                && $0.turnIndex == turnIndex
                && $0.isPlayable
        }
    }

    /// Inline state machine for confirming one validated candidate turn.
    /// No error or refusal copy is ever surfaced to the user: invalid candidates and confirm failures hide quietly.
    public enum ConfirmState: Sendable, Equatable {
        /// Not shown (checking, no valid candidate, older host, or quietly hidden after a failed/refused confirm).
        case hidden
        /// Valid candidate ready: shows the single "That was me" pill.
        case ready(OwnerVoiceRecoveryClip)
        /// Playing the clip with `ReadAlong` read-along words, waiting for Me or Cancel.
        case listening(OwnerVoiceRecoveryClip)
        /// Calling `POST /owner-voice/confirm`.
        case confirming(OwnerVoiceRecoveryClip)
        /// Confirmed as owner voice: shows only the success line.
        case added

        public var resultMessage: String? {
            if case .added = self { return OwnerVoiceRecovery.addedMessage }
            return nil
        }
    }

    /// Maps a `POST /owner-voice/confirm` reply: `.added` shows the success line; any refusal hides quietly.
    public static func state(for reply: OwnerVoiceConfirmation) -> ConfirmState {
        switch reply.state {
        case .added: .added
        case .refused, .unknown: .hidden
        }
    }

    /// Any confirm transport/server error hides the action quietly rather than showing an unactionable error.
    public static func state(for _: any Error) -> ConfirmState {
        .hidden
    }

    /// Runs confirmation and retries once automatically on a transient failure; if it still fails or is refused,
    /// hides quietly (never surfaces an error state).
    @preconcurrency
    public static func confirmWithSingleRetry(
        _ attempt: @Sendable () async throws -> OwnerVoiceConfirmation
    ) async -> ConfirmState {
        for index in 0..<2 {
            do {
                let reply = try await attempt()
                if reply.state == .added { return .added }
                return .hidden
            } catch is CancellationError {
                return .hidden
            } catch let error as ServerClient.ClientError where error.refusesVoiceSetup {
                return .hidden
            } catch {
                if index == 1 { return .hidden }
            }
        }
        return .hidden
    }
}

extension ServerClient {
    /// Checks whether one turn `(jobId, turnIndex)` is a valid, playable recovery candidate via
    /// `POST /owner-voice/candidates`. Returns `nil` when not accepted, on older hosts, or when no words are available
    /// so the UI never shows an unconfirmable action or a bare play button.
    public func ownerVoiceRecoveryCandidate(jobId: String, turnIndex: Int) async -> OwnerVoiceRecoveryClip? {
        guard OwnerVoiceRecovery.canConfirmTurn(jobId: jobId, turnIndex: turnIndex),
            let jobUUID = UUID(uuidString: jobId)
        else { return nil }
        struct Body: Encodable, Sendable {
            let turns: [OwnerVoiceTurnInput]
        }
        struct Wrapped: Decodable {
            let candidates: [OwnerVoiceRecoveryClip]?
        }
        do {
            var request = try request("owner-voice/candidates", method: "POST")
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.timeoutInterval = 30
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let data = try await send(
                request,
                body: try Self.encode(Body(turns: [OwnerVoiceTurnInput(jobId: jobId, turnIndex: turnIndex)]))
            )
            let raw = try JSONDecoder.wire.decode(Wrapped.self, from: data).candidates ?? []
            guard
                let match = raw.first(where: {
                    $0.jobId.caseInsensitiveCompare(jobId) == .orderedSame && $0.turnIndex == turnIndex
                })
            else { return nil }
            if match.isPlayable { return match }
            // Compatibility with hosts before clean-clips embeds words directly in candidates:
            // enrich from `GET /turns/clip` so ReadAlong always has words; still hide if none exist.
            guard let fallbackClip = try? await turnClip(job: jobUUID, turn: turnIndex) else { return nil }
            let enriched = match.withFallbackTranscript(fallbackClip)
            return enriched.isPlayable ? enriched : nil
        } catch {
            return nil
        }
    }

    /// Confirms one trimmed candidate span via `POST /owner-voice/confirm` with `{ jobId, turnIndex, start, end }`.
    public func confirmOwnerVoiceSpan(
        jobId: String,
        turnIndex: Int,
        start: Double,
        end: Double
    ) async throws -> OwnerVoiceConfirmation {
        try Task.checkCancellation()
        struct Body: Encodable, Sendable {
            let jobId: String
            let turnIndex: Int
            let start: Double
            let end: Double
        }
        var request = try request("owner-voice/confirm", method: "POST")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 30
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let data = try await send(
            request,
            body: try Self.encode(Body(jobId: jobId, turnIndex: turnIndex, start: start, end: end))
        )
        return try decode(OwnerVoiceConfirmation.self, data)
    }
}
