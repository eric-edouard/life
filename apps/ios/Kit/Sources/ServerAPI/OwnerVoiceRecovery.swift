import Foundation
import Glance
import Observation
import Wire

/// Cache key scoping a validated recovery candidate to one paired server and turn.
public struct OwnerVoiceTurnKey: Hashable, Sendable {
    public let pairing: String
    public let jobId: String
    public let turnIndex: Int

    public init(pairing: String, jobId: String, turnIndex: Int) {
        self.pairing = pairing
        self.jobId = jobId.lowercased()
        self.turnIndex = turnIndex
    }
}

/// Exact-mode response for `POST /owner-voice/candidates` with `{ turns, exact: true }` (max 50 turns per request).
/// `candidates` carries playable clips with words; `unavailable` carries explicitly rejected turns.
/// Any requested turn missing from both lists was not evaluated and must be retried later.
public struct OwnerVoiceExactCandidates: Sendable, Equatable {
    public static let maxBatchSize = 50

    public let candidates: [OwnerVoiceCandidate]
    public let unavailable: [OwnerVoiceTurnInput]

    public var isEmpty: Bool { candidates.isEmpty && unavailable.isEmpty }

    public init(
        candidates: [OwnerVoiceCandidate] = [],
        unavailable: [OwnerVoiceTurnInput] = []
    ) {
        self.candidates = candidates
        self.unavailable = unavailable
    }

    private struct WireReply: Decodable {
        let candidates: [OwnerVoiceCandidate]?
        let unavailable: [OwnerVoiceTurnInput]?
    }

    public static func decode(_ data: Data) throws -> OwnerVoiceExactCandidates {
        let wire = try JSONDecoder.wire.decode(WireReply.self, from: data)
        let playable = (wire.candidates ?? []).filter { $0.isPlayableWithWords && $0.jobUUID != nil }
        return OwnerVoiceExactCandidates(
            candidates: playable,
            unavailable: wire.unavailable ?? []
        )
    }
}

extension ServerClient {
    /// Evaluates up to 50 explicit turns via `POST /owner-voice/candidates` with `exact: true`.
    /// A missing `unavailable` field decodes as empty (no negatives).
    public func ownerVoiceExactCandidates(turns: [OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates {
        let slice = Array(turns.prefix(OwnerVoiceExactCandidates.maxBatchSize))
        let data = try await send(ownerVoiceCandidatesRequest(), body: try Self.encodeExactCandidatesBody(slice))
        return try OwnerVoiceExactCandidates.decode(data)
    }

    static func encodeExactCandidatesBody(_ turns: [OwnerVoiceTurnInput]) throws -> Data {
        struct Body: Encodable, Sendable {
            let turns: [OwnerVoiceTurnInput]
            let exact: Bool
        }
        return try encode(Body(turns: turns, exact: true))
    }
}

/// Batches `POST /owner-voice/candidates` (`exact: true`) lookups in chunks of `<= 50` turns for a screen
/// (thread refusals or Pendant "Maybe you" rows), keeps at most one request in flight, caches playable positives
/// and explicit `unavailable` negatives (with a 10-minute TTL) in a bounded LRU cache keyed by
/// `(pairing, jobId, turnIndex)`, and never caches network failures, empty responses, or unevaluated omitted turns.
@preconcurrency
@MainActor
@Observable
public final class OwnerVoiceCandidateBatcher {
    public static let defaultCapacity = 500
    public static let defaultNegativeTTL: TimeInterval = 600
    public static let defaultFailureCooldown: TimeInterval = 5

    private enum CacheEntry {
        case candidate(OwnerVoiceCandidate)
        case unavailable(at: Date)
    }

    @preconcurrency
    private struct PendingBatch {
        let pairing: String
        var turns: [OwnerVoiceTurnInput]
        let fetch: @Sendable ([OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates
    }

    private var cached: [OwnerVoiceTurnKey: CacheEntry] = [:]
    @ObservationIgnored private let capacity: Int
    @ObservationIgnored private let negativeTTL: TimeInterval
    @ObservationIgnored private let failureCooldown: TimeInterval
    @ObservationIgnored private let batchLimit: Int
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private var lruOrder: [OwnerVoiceTurnKey: UInt64] = [:]
    @ObservationIgnored private var lruClock: UInt64 = 0
    @ObservationIgnored private var inFlight: Task<Void, Never>?
    @ObservationIgnored private var inFlightPairing: String?
    @ObservationIgnored private var inFlightTurns: Set<OwnerVoiceTurnKey> = []
    @ObservationIgnored private var invalidatedInFlight: Set<OwnerVoiceTurnKey> = []
    @ObservationIgnored private var pending: PendingBatch?
    @ObservationIgnored private var lastFailureByPairing: [String: Date] = [:]
    @ObservationIgnored private var cooldownTask: Task<Void, Never>?

    @preconcurrency
    public init(
        capacity: Int = defaultCapacity,
        negativeTTL: TimeInterval = defaultNegativeTTL,
        failureCooldown: TimeInterval = defaultFailureCooldown,
        batchLimit: Int = OwnerVoiceExactCandidates.maxBatchSize,
        now: @escaping @Sendable () -> Date = { .now }
    ) {
        self.capacity = max(1, capacity)
        self.negativeTTL = max(0, negativeTTL)
        self.failureCooldown = max(0, failureCooldown)
        self.batchLimit = max(1, min(batchLimit, OwnerVoiceExactCandidates.maxBatchSize))
        self.now = now
    }

    /// Number of currently cached entries (positives + unexpired negatives); bounded by `capacity`.
    public var cachedCount: Int { cached.count }

    /// Returns the cached playable candidate for `(pairing, jobId, turnIndex)`, or `nil` if absent or not yet resolved.
    /// Touches only `@ObservationIgnored` LRU metadata so calling from SwiftUI `body` never triggers view-update writes.
    public func candidate(pairing: String, jobId: String, turnIndex: Int) -> OwnerVoiceCandidate? {
        let key = OwnerVoiceTurnKey(pairing: pairing, jobId: jobId, turnIndex: turnIndex)
        guard case .candidate(let clip) = cached[key],
            clip.isPlayableWithWords,
            clip.jobUUID != nil
        else { return nil }
        touch(key)
        return clip
    }

    /// Returns `true` only after candidate lookup has completed and confirmed no playable recovery clip exists for
    /// `(pairing, jobId, turnIndex)`. Returns `false` while uncached or still loading so interactive recovery controls
    /// are never suppressed prematurely.
    public func hasUnavailableResult(pairing: String, jobId: String, turnIndex: Int) -> Bool {
        let key = OwnerVoiceTurnKey(pairing: pairing, jobId: jobId, turnIndex: turnIndex)
        guard case .unavailable(let at) = cached[key] else { return false }
        return now().timeIntervalSince(at) < negativeTTL
    }

    /// Removes one turn from the cache (for example, right after `POST /owner-voice/confirm` completes).
    public func invalidate(pairing: String, jobId: String, turnIndex: Int) {
        let key = OwnerVoiceTurnKey(pairing: pairing, jobId: jobId, turnIndex: turnIndex)
        cached.removeValue(forKey: key)
        lruOrder.removeValue(forKey: key)
        if inFlight != nil {
            invalidatedInFlight.insert(key)
        }
    }

    /// Resolves any uncached (or negatively expired) valid turns in sequential chunks of at most `batchLimit` (50) turns.
    /// Re-entering while a call is in flight skips already-in-flight turns and coalesces newly arrived turns into one
    /// follow-up batch.
    @preconcurrency
    public func resolve(
        pairing: String,
        turns: [OwnerVoiceTurnInput],
        fetch: @escaping @Sendable ([OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates
    ) {
        let uncached = uncachedTurns(pairing: pairing, turns: turns, pruneExpired: true)
        guard !uncached.isEmpty else { return }

        if inFlight != nil {
            let queued = uncached.filter { turn in
                guard pairing == inFlightPairing else { return true }
                return !inFlightTurns.contains(
                    OwnerVoiceTurnKey(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex))
            }
            guard !queued.isEmpty else { return }
            enqueuePending(pairing: pairing, turns: queued, fetch: fetch)
            return
        }

        if let remaining = remainingCooldown(for: pairing) {
            enqueuePending(pairing: pairing, turns: uncached, fetch: fetch)
            scheduleCooldownRetry(after: remaining)
            return
        }

        cooldownTask?.cancel()
        cooldownTask = nil
        var toStart = uncached
        if let existing = pending, existing.pairing == pairing {
            toStart = Self.deduplicated(existing.turns + uncached)
            pending = nil
        }
        start(batch: PendingBatch(pairing: pairing, turns: toStart, fetch: fetch))
    }

    /// Suspends until the current in-flight batch (and any remaining chunks or coalesced follow-ups) finishes.
    public func waitForIdle() async {
        while let task = inFlight {
            await task.value
        }
    }

    @preconcurrency
    private func enqueuePending(
        pairing: String,
        turns: [OwnerVoiceTurnInput],
        fetch: @escaping @Sendable ([OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates
    ) {
        if let existing = pending, existing.pairing == pairing {
            pending = PendingBatch(
                pairing: pairing,
                turns: Self.deduplicated(existing.turns + turns),
                fetch: fetch
            )
        } else {
            pending = PendingBatch(pairing: pairing, turns: turns, fetch: fetch)
        }
    }

    private func remainingCooldown(for pairing: String) -> TimeInterval? {
        guard failureCooldown > 0, let failedAt = lastFailureByPairing[pairing] else { return nil }
        let elapsed = now().timeIntervalSince(failedAt)
        if elapsed >= failureCooldown {
            lastFailureByPairing.removeValue(forKey: pairing)
            return nil
        }
        return max(0, failureCooldown - elapsed)
    }

    private func scheduleCooldownRetry(after delay: TimeInterval) {
        guard cooldownTask == nil else { return }
        cooldownTask = Task { [weak self] in
            do {
                try await Task.sleep(for: .seconds(delay))
            } catch {
                return
            }
            guard let self, !Task.isCancelled else { return }
            self.cooldownTask = nil
            guard self.inFlight == nil, let next = self.pending else { return }
            if let stillWaiting = self.remainingCooldown(for: next.pairing) {
                self.scheduleCooldownRetry(after: stillWaiting)
                return
            }
            self.pending = nil
            let remaining = self.uncachedTurns(pairing: next.pairing, turns: next.turns, pruneExpired: true)
            if !remaining.isEmpty {
                self.start(batch: PendingBatch(pairing: next.pairing, turns: remaining, fetch: next.fetch))
            }
        }
    }

    private func start(batch: PendingBatch) {
        let chunk = Array(batch.turns.prefix(batchLimit))
        let remainder = Array(batch.turns.dropFirst(batchLimit))
        let chunkKeys = Set(
            chunk.map { OwnerVoiceTurnKey(pairing: batch.pairing, jobId: $0.jobId, turnIndex: $0.turnIndex) })

        inFlightPairing = batch.pairing
        inFlightTurns = chunkKeys
        invalidatedInFlight.removeAll()

        inFlight = Task { [weak self] in
            guard let self else { return }
            var shouldContinueRemainder = false
            do {
                let reply = try await batch.fetch(chunk)
                guard !Task.isCancelled else {
                    self.clearInFlight()
                    return
                }
                self.lastFailureByPairing.removeValue(forKey: batch.pairing)
                if !reply.isEmpty {
                    let recordedAt = self.now()
                    var positiveKeys: Set<OwnerVoiceTurnKey> = []
                    for clip in reply.candidates where clip.isPlayableWithWords && clip.jobUUID != nil {
                        let key = OwnerVoiceTurnKey(
                            pairing: batch.pairing, jobId: clip.jobId, turnIndex: clip.turnIndex)
                        guard !self.invalidatedInFlight.contains(key) else { continue }
                        positiveKeys.insert(key)
                        self.store(.candidate(clip), for: key)
                    }
                    for turn in reply.unavailable {
                        let key = OwnerVoiceTurnKey(
                            pairing: batch.pairing, jobId: turn.jobId, turnIndex: turn.turnIndex)
                        guard chunkKeys.contains(key),
                            !positiveKeys.contains(key),
                            !self.invalidatedInFlight.contains(key)
                        else { continue }
                        self.store(.unavailable(at: recordedAt), for: key)
                    }
                    self.evictIfNeeded()
                    shouldContinueRemainder = true
                }
            } catch {
                // Network failure or server error: never cache anything; cool down before retrying this pairing.
                self.lastFailureByPairing[batch.pairing] = self.now()
            }

            self.clearInFlight()
            guard !Task.isCancelled else { return }

            if shouldContinueRemainder, !remainder.isEmpty {
                var nextTurns = remainder
                if let existing = self.pending, existing.pairing == batch.pairing {
                    nextTurns = Self.deduplicated(nextTurns + existing.turns)
                    self.pending = nil
                }
                let remaining = self.uncachedTurns(pairing: batch.pairing, turns: nextTurns, pruneExpired: true)
                if !remaining.isEmpty {
                    self.start(batch: PendingBatch(pairing: batch.pairing, turns: remaining, fetch: batch.fetch))
                    return
                }
            }

            if let next = self.pending {
                if let waiting = self.remainingCooldown(for: next.pairing) {
                    self.scheduleCooldownRetry(after: waiting)
                } else {
                    self.pending = nil
                    let remaining = self.uncachedTurns(pairing: next.pairing, turns: next.turns, pruneExpired: true)
                    if !remaining.isEmpty {
                        self.start(batch: PendingBatch(pairing: next.pairing, turns: remaining, fetch: next.fetch))
                    }
                }
            }
        }
    }

    private func clearInFlight() {
        inFlight = nil
        inFlightPairing = nil
        inFlightTurns.removeAll()
        invalidatedInFlight.removeAll()
    }

    private func touch(_ key: OwnerVoiceTurnKey) {
        lruClock &+= 1
        lruOrder[key] = lruClock
    }

    private func store(_ entry: CacheEntry, for key: OwnerVoiceTurnKey) {
        cached[key] = entry
        touch(key)
    }

    private func evictIfNeeded() {
        while cached.count > capacity {
            guard let oldest = cached.keys.min(by: { (lruOrder[$0] ?? 0) < (lruOrder[$1] ?? 0) }) else { break }
            cached.removeValue(forKey: oldest)
            lruOrder.removeValue(forKey: oldest)
        }
    }

    private func isExpired(_ entry: CacheEntry, at date: Date) -> Bool {
        guard case .unavailable(let recordedAt) = entry else { return false }
        return date.timeIntervalSince(recordedAt) >= negativeTTL
    }

    private func uncachedTurns(
        pairing: String, turns: [OwnerVoiceTurnInput], pruneExpired: Bool
    ) -> [OwnerVoiceTurnInput] {
        let currentTime = now()
        return Self.deduplicated(turns).filter { turn in
            guard OwnerVoiceRecovery.canConfirmTurn(jobId: turn.jobId, turnIndex: turn.turnIndex) else {
                return false
            }
            let key = OwnerVoiceTurnKey(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex)
            guard let entry = cached[key] else { return true }
            if isExpired(entry, at: currentTime) {
                if pruneExpired {
                    cached.removeValue(forKey: key)
                    lruOrder.removeValue(forKey: key)
                }
                return true
            }
            touch(key)
            return false
        }
    }

    private static func deduplicated(_ turns: [OwnerVoiceTurnInput]) -> [OwnerVoiceTurnInput] {
        var seen: Set<String> = []
        var unique: [OwnerVoiceTurnInput] = []
        unique.reserveCapacity(turns.count)
        for turn in turns {
            let key = "\(turn.jobId.lowercased())#\(turn.turnIndex)"
            if seen.insert(key).inserted {
                unique.append(turn)
            }
        }
        return unique
    }
}

/// Pure visibility rules, state transitions, retry policy, and plain copy for inline owner-voice recovery
/// ("That was me" on voice-refused thread entries and Pendant "Maybe you" rows).
public enum OwnerVoiceRecovery {
    /// Refusal line shown on voice-refused spoken entries (`Palette.fg` in both light and dark modes).
    public static let refusalMessage =
        "Life didn’t recognize your voice. Say “Hey Life” to try again."

    /// Action button label shared across voice-refused entries and Pendant "Maybe you" rows.
    public static let actionLabel = "That was me"

    /// Prompt shown above the `ReadAlong` player when confirming a clip.
    public static let confirmPrompt = "Is this you?"

    /// Primary confirmation button label beneath the player.
    public static let confirmButtonLabel = "Me"

    /// Exact success line shown after `POST /owner-voice/confirm` returns `added` (no repeat instruction).
    public static let addedMessage = "Voice updated"
    /// In place of Life's directions to another device, once this one can record, and once a voice is known.
    public static let recordMessage = "Life doesn’t know your voice yet. Record it, then ask again."
    public static let knownMessage = "Life knows your voice now. You can ask again."

    /// Inline "That was me" on Pendant rows applies strictly to owner guesses ("Maybe you"), never other people
    /// or already-confirmed turns.
    public static func canConfirm(speaker: LatestTurns.Speaker) -> Bool {
        speaker.state == .guess && speaker.isOwner
    }

    /// A turn ref is eligible to query candidates only when its job id is a valid UUID and its turn index is non-negative.
    public static func canConfirmTurn(jobId: String, turnIndex: Int) -> Bool {
        turnIndex >= 0 && UUID(uuidString: jobId) != nil
    }

    /// True when the server specifically refused because no owner voice profile exists yet (never overwrite with "didn't recognize" or offer "That was me").
    public static func isNoVoiceProfileMessage(_ failure: String) -> Bool {
        failure
            .replacingOccurrences(of: "\u{27}", with: "’")
            .lowercased()
            .contains("doesn’t know your voice")
    }

    /// Recording sets up a voice only where the refusal and his computer both say none is: an unread status, or a voice
    /// that wasn't recognized, is no missing setup.
    public static func canRecordMissingVoice(failure: String, status: OwnerVoiceStatus?) -> Bool {
        guard let status, isNoVoiceProfileMessage(failure) else { return false }
        return status.state == .needed && status.canRecord
    }

    /// What to say under an ask refused for a missing voice. Nil: Life's own words, for nothing here settles it.
    public static func missingVoiceMessage(failure: String, status: OwnerVoiceStatus?) -> String? {
        if canRecordMissingVoice(failure: failure, status: status) { return recordMessage }
        return isNoVoiceProfileMessage(failure) && status?.state == .ready ? knownMessage : nil
    }

    /// True when a failed, unanswered spoken entry is an unverified voice refusal (not a calm dismissal, and not a
    /// missing owner voice profile).
    public static func isSpokenVoiceRefusal(
        isFailed: Bool,
        hasAnswer: Bool,
        hasTurn: Bool,
        failure: String
    ) -> Bool {
        isFailed
            && !hasAnswer
            && hasTurn
            && !HeyLifePresentation.isCalmWakeDismissal(failure)
            && !isNoVoiceProfileMessage(failure)
    }

    /// "That was me" on a thread entry is eligible to query candidates only on a failed, unanswered spoken entry
    /// carrying a valid voice-refusal turn ref on a paired host.
    public static func canConfirmSpokenRefusal(
        isFailed: Bool,
        hasAnswer: Bool,
        jobId: String?,
        turnIndex: Int?,
        isHostSupported: Bool,
        failure: String
    ) -> Bool {
        guard isHostSupported, let jobId, let turnIndex,
            isSpokenVoiceRefusal(isFailed: isFailed, hasAnswer: hasAnswer, hasTurn: true, failure: failure)
        else { return false }
        return canConfirmTurn(jobId: jobId, turnIndex: turnIndex)
    }

    /// Inline state machine for confirming one validated candidate clip.
    /// No error or refusal copy is ever surfaced to the user: a rare refusal hides quietly, a lost call offers the pill again.
    public enum ConfirmState: Sendable, Equatable {
        /// Quietly hidden after a refused confirm.
        case hidden
        /// Valid candidate ready: shows the single "That was me" pill.
        case ready
        /// Playing the clip with `ReadAlong` read-along words, waiting for Me or Cancel.
        case listening
        /// Calling `POST /owner-voice/confirm`.
        case confirming
        /// Confirmed as owner voice: shows only the success line.
        case added

        public var resultMessage: String? {
            if case .added = self { return OwnerVoiceRecovery.addedMessage }
            return nil
        }
    }

    /// Runs confirmation and retries once automatically on a transient failure; if it still fails, goes
    /// back to the pill, since the same tap is safe to repeat. A refusal hides quietly.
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
                if index == 1 { return .ready }
            }
        }
        return .hidden
    }
}
