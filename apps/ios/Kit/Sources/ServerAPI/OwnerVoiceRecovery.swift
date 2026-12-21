import Foundation
import Observation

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

/// Batches `POST /owner-voice/candidates` lookups for a screen (thread refusals or Pendant "Maybe you" rows),
/// caches positive and negative results by `(pairing, jobId, turnIndex)`, and keeps at most one request in flight.
@preconcurrency
@MainActor
@Observable
public final class OwnerVoiceCandidateBatcher {
    @preconcurrency
    private struct PendingBatch {
        let pairing: String
        var turns: [OwnerVoiceTurnInput]
        let fetch: @Sendable ([OwnerVoiceTurnInput]) async throws -> [OwnerVoiceCandidate]
    }

    private var cached: [OwnerVoiceTurnKey: OwnerVoiceCandidate?] = [:]
    @ObservationIgnored private var inFlight: Task<Void, Never>?
    @ObservationIgnored private var pending: PendingBatch?

    public init() {
        // Starts empty with no request in flight.
    }

    /// Returns the cached playable candidate for `(pairing, jobId, turnIndex)`, or `nil` if absent or not yet resolved.
    public func candidate(pairing: String, jobId: String, turnIndex: Int) -> OwnerVoiceCandidate? {
        guard let entry = cached[OwnerVoiceTurnKey(pairing: pairing, jobId: jobId, turnIndex: turnIndex)],
            let clip = entry,
            clip.isPlayableWithWords,
            clip.jobUUID != nil
        else { return nil }
        return clip
    }

    /// Resolves any uncached valid turns in one batched `POST /owner-voice/candidates` call.
    /// Re-entering while a call is in flight coalesces newly arrived turns into one follow-up batch.
    @preconcurrency
    public func resolve(
        pairing: String,
        turns: [OwnerVoiceTurnInput],
        fetch: @escaping @Sendable ([OwnerVoiceTurnInput]) async throws -> [OwnerVoiceCandidate]
    ) {
        let uncached = uncachedTurns(pairing: pairing, turns: turns)
        guard !uncached.isEmpty else { return }

        if inFlight != nil {
            if var existing = pending, existing.pairing == pairing {
                existing.turns = Self.deduplicated(existing.turns + uncached)
                pending = existing
            } else {
                pending = PendingBatch(pairing: pairing, turns: uncached, fetch: fetch)
            }
            return
        }

        start(batch: PendingBatch(pairing: pairing, turns: uncached, fetch: fetch))
    }

    /// Suspends until the current in-flight batch (and any coalesced follow-up) finishes.
    public func waitForIdle() async {
        while let task = inFlight {
            await task.value
        }
    }

    private func start(batch: PendingBatch) {
        inFlight = Task { [weak self] in
            guard let self else { return }
            let result = try? await batch.fetch(batch.turns)
            guard !Task.isCancelled else {
                self.inFlight = nil
                return
            }
            var byKey: [OwnerVoiceTurnKey: OwnerVoiceCandidate] = [:]
            for clip in result ?? [] where clip.isPlayableWithWords && clip.jobUUID != nil {
                let key = OwnerVoiceTurnKey(pairing: batch.pairing, jobId: clip.jobId, turnIndex: clip.turnIndex)
                byKey[key] = clip
            }
            for turn in batch.turns {
                let key = OwnerVoiceTurnKey(pairing: batch.pairing, jobId: turn.jobId, turnIndex: turn.turnIndex)
                self.cached[key] = byKey[key]
            }
            self.inFlight = nil

            if let next = self.pending {
                self.pending = nil
                let remaining = self.uncachedTurns(pairing: next.pairing, turns: next.turns)
                if !remaining.isEmpty {
                    self.start(batch: PendingBatch(pairing: next.pairing, turns: remaining, fetch: next.fetch))
                }
            }
        }
    }

    private func uncachedTurns(pairing: String, turns: [OwnerVoiceTurnInput]) -> [OwnerVoiceTurnInput] {
        Self.deduplicated(turns).filter { turn in
            OwnerVoiceRecovery.canConfirmTurn(jobId: turn.jobId, turnIndex: turn.turnIndex)
                && cached[OwnerVoiceTurnKey(pairing: pairing, jobId: turn.jobId, turnIndex: turn.turnIndex)] == nil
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

    /// Inline state machine for confirming one validated candidate clip.
    /// No error or refusal copy is ever surfaced to the user: confirm failures and rare refusals hide quietly.
    public enum ConfirmState: Sendable, Equatable {
        /// Quietly hidden after a failed or refused confirm.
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
