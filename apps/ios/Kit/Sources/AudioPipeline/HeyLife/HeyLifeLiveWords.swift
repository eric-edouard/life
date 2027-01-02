import Foundation
import PendantProtocol
import Synchronization
import Timeline

/// A "Hey Life" ask's live words: the pendant's frames from a bounded volatile pre-roll through its newest speech,
/// heard about once a second by the paired computer (`POST /dictation/hey-life`, its local Parakeet). The words show
/// only on this phone; the ask itself still comes the normal way, and may go by itself at his speech end only once the
/// paired computer verifies the retained audio as his (`verifiedWords`). One hearing runs at a time.
///
/// Retains up to `maxPreRollSeconds` (4 s) of recent timestamped live packets in RAM before asynchronous wake detection
/// fires, excluding historical catch-up and unbounded timestamps. When an ask opens, it seeds once from packets
/// intersecting `wake.start - wakePreRollSeconds` (1.5 s) onward, deduplicating concurrent or overlapping deliveries,
/// and computes `from`..`to` from actual retained packet bounds (never rounding away overlap with a quiet
/// range). Trigger and ask audio stay retained for later verification and speech-end seeding until a newer ask or
/// `reset()`.
public final class HeyLifeLiveWords: Sendable {
    /// What one hearing brought: his words so far, held (the phone played a recording then: try again with more), or
    /// stop (Hey Life or transcription off, no speech service, a refusal: nothing more comes of this ask).
    public enum Heard: Equatable, Sendable {
        /// `timed`: each of them, in seconds from the start of the audio heard.
        case words(String, timed: [HeardWord] = [])
        case held
        case stop
    }

    /// One word and when it was said, in seconds from the start of the audio heard.
    public struct HeardWord: Equatable, Sendable {
        public let text: String
        public let start: TimeInterval
        public let end: TimeInterval

        public init(text: String, start: TimeInterval, end: TimeInterval) {
            self.text = text
            self.start = start
            self.end = end
        }
    }

    public typealias Hear = @Sendable (_ ogg: Data, _ from: Date, _ to: Date, _ isContinuation: Bool) async -> Heard
    /// The paired computer's verdict on the retained snapshot (`POST /dictation/hey-life/verified`): his words, or nil.
    public typealias Verify = @Sendable (_ ogg: Data, _ from: Date, _ to: Date) async -> String?

    /// One live preview result paired with the exact captured audio bounds of the snapshot that produced it.
    public struct Preview: Equatable, Sendable {
        /// One of its words, and when it was said on the pendant's clock.
        public struct Word: Equatable, Sendable {
            public let text: String
            public let start: Date
            public let end: Date

            public init(text: String, start: Date, end: Date) {
                self.text = text
                self.start = start
                self.end = end
            }
        }

        public let ask: UUID
        public let words: String
        public let timed: [Word]
        public let audioStart: Date
        public let audioEnd: Date

        public init(ask: UUID, words: String, timed: [Word] = [], audioStart: Date, audioEnd: Date) {
            self.ask = ask
            self.words = words
            self.timed = timed
            self.audioStart = audioStart
            self.audioEnd = audioEnd
        }
    }

    /// Verified words paired with the exact captured audio bounds of the snapshot that was submitted.
    public struct VerifiedWords: Equatable, Sendable {
        public let text: String
        public let audioStart: Date
        public let audioEnd: Date
        public let isPartlyUnconfirmed: Bool

        public init(text: String, audioStart: Date, audioEnd: Date, isPartlyUnconfirmed: Bool = false) {
            self.text = text
            self.audioStart = audioStart
            self.audioEnd = audioEnd
            self.isPartlyUnconfirmed = isPartlyUnconfirmed
        }
    }

    public typealias QuietGuard = SpokenAskLiveAudio.QuietGuard
    public typealias RetainedAudio = SpokenAskLiveAudio.RetainedAudio
    public typealias RetainedChunk = SpokenAskLiveAudio.RetainedChunk

    /// Maximum volatile live audio kept in RAM before detection.
    public static let maxPreRollSeconds: TimeInterval = SpokenAskLiveAudio.maxPreRollSeconds
    /// How far before `wake.start` retained packets are trimmed, keeping the greeting for verification. The detector
    /// scores whole pages, so a greeting at a page's end is marked a page late: 16 of 100 greetings began over 0.5 s
    /// before the mark, up to 1 s (measured 29 Dec 2026). The server's `GREETING_BY_S` is this plus 0.5 s.
    public static let wakePreRollSeconds: TimeInterval = 1.5
    /// Reject device timestamps running implausibly ahead of `receivedAt`.
    public static let maxFutureSkewSeconds: TimeInterval = SpokenAskLiveAudio.maxFutureSkewSeconds
    /// Reject historical catch-up pages already older than the volatile tail when received.
    public static let maxPreRollLagSeconds: TimeInterval = SpokenAskLiveAudio.maxPreRollLagSeconds
    /// Total lost audio (above normal single-packet jitter) tolerated across one verified request, and before the wake.
    public static let maxLostMillis: Int64 = SpokenAskLiveAudio.maxLostMillis

    private struct HearingSnapshot: Sendable {
        let packets: [Data]
        /// When each packet starts: the audio joins them with no silence between, so a gap is in no word's seconds.
        let starts: [Int64]
        let from: Date
        let to: Date
        let audioStart: Date
        let audioEnd: Date
        let lastReceivedAt: Date
        let isContinuation: Bool
    }

    private enum NextHearing: Sendable {
        case stop
        case wait
        case emptyRehear
        case hear(HearingSnapshot)
    }

    private struct VerifySnapshot: Sendable {
        let packets: [Data]
        let from: Date
        let to: Date
        let audioStart: Date
        let audioEnd: Date
        let audioSpan: Range<CaptureInstant>
        let lastReceivedAt: Date
        let generation: Int
    }

    private struct ActiveVerification: Sendable {
        let generation: Int
        let cancel: @Sendable () -> Void
    }

    private struct Listened: Sendable {
        let ask: UUID
        var since: Date
        var cutoffSeconds: TimeInterval
        var isContinuation: Bool
        var isRehearOnce: Bool
        var packets: [SpokenAskLiveAudio.TimedPacket] = []
        var seenPages: Set<SpokenAskLiveAudio.PageStamp> = []
        var version = 0
        var lastHeardVersion = 0
        var isHearing = false
        var isListening = true
        var isStopped = false
        /// When audio that quiet/dictation filtering dropped started, after this utterance already captured packets, so
        /// `verifiedWords` never joins separate pieces or auto-sends a truncated instruction.
        var quietDrops: [Int64] = []
        /// Each run's own monotonic number: only the newest run may update, hear, or verify for this ask.
        var generation = 0
    }

    private struct State: Sendable {
        var isEnabled: Bool
        var nextGeneration = 0
        var audio = SpokenAskLiveAudio()
        var listened: Listened?
    }

    private let every: Duration
    private let state: Mutex<State>
    private let run = Mutex<Task<Void, Never>?>(nil)
    private let verification = Mutex<ActiveVerification?>(nil)
    private let quietGuard = Mutex<QuietGuard?>(nil)

    /// `every`: the pace of hearings (the pendant's own pace by default); each takes everything since the wake, so a
    /// slower beat only delays words. `enabled`: whether live pages may be retained in RAM.
    public init(every: Duration = .milliseconds(200), enabled: Bool = true) {
        self.every = every
        self.state = Mutex(State(isEnabled: enabled))
    }

    /// Installs or clears the non-blocking quiet guard for live packet retention and reads.
    public func setQuietGuard(_ quiet: QuietGuard?) {
        quietGuard.withLock { $0 = quiet }
    }

    /// Enables or disables live packet retention; disabling immediately clears RAM buffers and stops any hearing or
    /// verification.
    public func setEnabled(_ enabled: Bool) {
        let shouldCancel = state.withLock { state -> Bool in
            state.isEnabled = enabled
            guard !enabled else { return false }
            state.nextGeneration += 1
            state.audio.clearPreRoll()
            state.listened = nil
            return true
        }
        if shouldCancel {
            cancelHearing()
            cancelVerification()
        }
    }

    /// Clears the volatile pre-roll tail and active ask across pairing, source, permission, or capture changes.
    public func reset() {
        state.withLock { state in
            state.nextGeneration += 1
            state.audio.clearPreRoll()
            state.listened = nil
        }
        cancelHearing()
        cancelVerification()
    }

    /// Each live pendant page (`StoredAudioPage`), retained in the bounded volatile pre-roll tail while enabled and
    /// appended to an active listening ask when intersecting its wake window. Rejects missing or unbounded timestamps.
    /// `boot` and `uptimeMillis`: the pendant's own count at the first packet, which tells lost sound from a clock set
    /// between two pages.
    public func observe(
        packets: [Data], deviceTimeMillis: Int64, receivedAt: Date, pageIndex: UInt64? = nil, boot: UInt64? = nil,
        uptimeMillis: Int64? = nil
    ) {
        let quiet = quietGuard.withLock { $0 }
        guard
            let observed = SpokenAskLiveAudio.prepareObserved(
                packets: packets, deviceTimeMillis: deviceTimeMillis, receivedAt: receivedAt, pageIndex: pageIndex,
                boot: boot, uptimeMillis: uptimeMillis, guard: quiet)
        else { return }

        switch observed {
        case .activeDictation(let deviceTimeMillis, let pageEndMs):
            state.withLock { state in
                guard state.isEnabled, var now = state.listened, now.isListening, !now.isStopped,
                    !now.packets.isEmpty, Double(pageEndMs) / 1000.0 > now.cutoffSeconds
                else { return }
                now.quietDrops.append(deviceTimeMillis)
                state.listened = now
            }
        case .packets(let timed, let pageStamp, let pageEndMs, let isFreshForPreRoll, let quietDrop):
            state.withLock { state in
                guard state.isEnabled else { return }
                state.audio.appendToPreRoll(timed, pageStamp: pageStamp, isFreshForPreRoll: isFreshForPreRoll)
                guard var now = state.listened, now.isListening, !now.isStopped else { return }
                if let quietDrop, !now.packets.isEmpty, Double(pageEndMs) / 1000.0 > now.cutoffSeconds {
                    now.quietDrops.append(quietDrop)
                    state.listened = now
                }
                let kept = timed.filter { Double($0.endMs) / 1000.0 > now.cutoffSeconds }
                guard !kept.isEmpty else { return }
                if SpokenAskLiveAudio.merge(kept, pageStamp: pageStamp, into: &now.packets, seenPages: &now.seenPages)
                    > 0
                {
                    now.version += 1
                    state.listened = now
                }
            }
        }
    }

    /// Follows the newest ask (`listening`, the ask listening now, nil when none; `since`, its first wake's start or
    /// the uncovered cutoff for a continuation): seeds once from the volatile pre-roll tail intersecting `cutoff` onward,
    /// hears while it listens, and runs one last hearing once it stops. Advancing `since` (later speech after a covered
    /// interval, or re-hearing only the uncovered audio of a straddling snapshot) drops already-covered packets and
    /// starts a fresh preview from `since` onward; `rehearOnce` runs a single pass over any remaining uncovered packets
    /// without keeping listening open.
    @preconcurrency
    public func follow(
        listening ask: UUID?, since: Date?, isContinuation: Bool = false, rehearOnce: Bool = false,
        hear: @escaping Hear,
        words: @escaping @Sendable (Preview) async -> Void,
        onEmptyRehear: (@Sendable (UUID, Date) async -> Void)? = nil
    ) {
        let quiet = quietGuard.withLock { $0 }
        guard let ask, let since else {
            let shouldCancel = state.withLock { state -> Bool in
                guard var now = state.listened else { return false }
                now.isListening = false
                state.listened = now
                let isDictating = quiet?.isActiveDictation(now.packets.last?.receivedAt ?? .now) == true
                return !now.isHearing && (now.version == now.lastHeardVersion || isDictating)
            }
            if shouldCancel { cancelHearing() }
            return
        }
        let cutoffSeconds =
            isContinuation
            ? since.timeIntervalSince1970
            : since.timeIntervalSince1970 - Self.wakePreRollSeconds
        enum StartAction { case ignore, stop, hear(Int), emptyRehear(Int) }
        let start = state.withLock { state -> StartAction in
            guard state.isEnabled else { return .ignore }
            if var same = state.listened, same.ask == ask {
                let cutoffAdvanced = cutoffSeconds > same.cutoffSeconds + 0.001 || same.isContinuation != isContinuation
                if cutoffAdvanced {
                    // Start a fresh preview for later speech, or re-hear only the uncovered audio of a straddling snapshot.
                    same.since = since
                    same.cutoffSeconds = cutoffSeconds
                    same.isContinuation = isContinuation
                    same.isRehearOnce = rehearOnce
                    same.isStopped = false
                    same.packets.removeAll { Double($0.endMs) / 1000.0 <= cutoffSeconds }
                    // A hole in what he already said since then is still one; before it, it is over.
                    let first = same.packets.first?.startMs ?? .max
                    same.quietDrops.removeAll { $0 <= first }
                    same.packets = SpokenAskLiveAudio.nonQuiet(same.packets, guard: quiet)
                    same.seenPages = Set(same.packets.compactMap(\.pageStamp))
                    let catchUp = state.audio.preRollPackets(afterCutoffSeconds: cutoffSeconds, guard: quiet)
                    _ = SpokenAskLiveAudio.mergeSeed(catchUp, into: &same.packets, seenPages: &same.seenPages)
                    same.isListening = !rehearOnce
                    same.isHearing = false
                    same.lastHeardVersion = 0
                    same.version = same.packets.isEmpty ? 0 : 1
                    state.nextGeneration += 1
                    same.generation = state.nextGeneration
                    state.listened = same
                    if rehearOnce && same.packets.isEmpty { return .emptyRehear(same.generation) }
                    if rehearOnce, let last = same.packets.last, quiet?.isActiveDictation(last.receivedAt) == true {
                        return .stop
                    }
                    return .hear(same.generation)
                }
                if rehearOnce {
                    guard !same.isStopped, !(same.isRehearOnce && same.isHearing) else { return .ignore }
                    same.packets = SpokenAskLiveAudio.nonQuiet(same.packets, guard: quiet)
                    same.seenPages = Set(same.packets.compactMap(\.pageStamp))
                    let catchUp = state.audio.preRollPackets(afterCutoffSeconds: same.cutoffSeconds, guard: quiet)
                    _ = SpokenAskLiveAudio.mergeSeed(catchUp, into: &same.packets, seenPages: &same.seenPages)
                    same.isListening = false
                    same.isRehearOnce = true
                    state.nextGeneration += 1
                    same.generation = state.nextGeneration
                    if same.packets.isEmpty {
                        state.listened = same
                        return .emptyRehear(same.generation)
                    }
                    if let last = same.packets.last, quiet?.isActiveDictation(last.receivedAt) == true {
                        state.listened = same
                        return .stop
                    }
                    same.lastHeardVersion = 0
                    same.version = max(same.version, 1)
                    state.listened = same
                    return .hear(same.generation)
                }
                let wasListening = same.isListening
                same.isListening = true
                same.isRehearOnce = false
                guard !wasListening, !same.isStopped else {
                    state.listened = same
                    return .ignore
                }
                let filtered = SpokenAskLiveAudio.nonQuiet(same.packets, guard: quiet)
                same.quietDrops += SpokenAskLiveAudio.holes(in: same.packets, keeping: filtered)
                same.packets = filtered
                same.seenPages = Set(same.packets.compactMap(\.pageStamp))
                let catchUp = state.audio.preRollPackets(afterCutoffSeconds: same.cutoffSeconds, guard: quiet)
                if SpokenAskLiveAudio.mergeSeed(catchUp, into: &same.packets, seenPages: &same.seenPages) > 0 {
                    same.version += 1
                }
                state.nextGeneration += 1
                same.isHearing = false
                same.generation = state.nextGeneration
                state.listened = same
                return .hear(same.generation)
            }
            state.nextGeneration += 1
            let generation = state.nextGeneration
            var next = Listened(
                ask: ask, since: since, cutoffSeconds: cutoffSeconds, isContinuation: isContinuation,
                isRehearOnce: rehearOnce, isListening: !rehearOnce, generation: generation)
            let seed = state.audio.preRollPackets(afterCutoffSeconds: cutoffSeconds, guard: quiet)
            if SpokenAskLiveAudio.mergeSeed(seed, into: &next.packets, seenPages: &next.seenPages) > 0 {
                next.version = 1
            }
            state.listened = next
            if rehearOnce && next.packets.isEmpty { return .emptyRehear(generation) }
            if rehearOnce, let last = next.packets.last, quiet?.isActiveDictation(last.receivedAt) == true {
                return .stop
            }
            return .hear(generation)
        }
        switch start {
        case .ignore: return
        case .stop:
            if !rehearOnce { cancelVerification() }
            cancelHearing()
        case .emptyRehear(let generation):
            run.withLock { old in
                old?.cancel()
                old = Task { [weak self] in
                    guard let self, !Task.isCancelled,
                        self.state.withLock({ $0.listened?.ask == ask && $0.listened?.generation == generation })
                    else { return }
                    await onEmptyRehear?(ask, since)
                }
            }
        case .hear(let generation):
            if !rehearOnce { cancelVerification() }
            run.withLock { old in
                old?.cancel()
                old = Task { [weak self] in
                    await self?.hear(
                        ask, since: since, generation: generation, hear: hear, words: words,
                        onEmptyRehear: onEmptyRehear)
                }
            }
        }
    }

    /// Read-only snapshot validation shared by `verifiedWords` (which stops listening) and `speculativeVerifiedWords`
    /// (which leaves live capture and hearings intact so resumed speech is never dropped).
    private func verifySnapshot(
        ask: UUID, through: Date, speechEnd: Date? = nil, stopListening: Bool
    ) -> Result<VerifySnapshot, VerifySkip> {
        let quiet = quietGuard.withLock { $0 }
        let throughMs = Int64((through.timeIntervalSince1970 * 1000).rounded())
        let speechEndMs = speechEnd.map { Int64(($0.timeIntervalSince1970 * 1000).rounded()) }
        return state.withLock { state -> Result<VerifySnapshot, VerifySkip> in
            guard state.isEnabled else { return .failure(.init("disabled")) }
            guard var now = state.listened else { return .failure(.init("no_listened")) }
            guard now.ask == ask else { return .failure(.init("wrong_ask")) }
            guard !now.isStopped else { return .failure(.init("stopped")) }
            guard !now.quietDrops.contains(where: { $0 < throughMs }) else { return .failure(.init("quiet_drop")) }
            let asked = Array(now.packets.prefix { $0.endMs <= throughMs })
            let later = now.packets.dropFirst(asked.count)
            var packets = SpokenAskLiveAudio.nonQuiet(asked, guard: quiet)
            guard !packets.isEmpty else { return .failure(.init("empty_packets")) }
            // Never auto-verify if quiet stripping cut off the middle or end of already-captured speech.
            guard asked[asked.count - packets.count].startMs == packets[0].startMs else {
                return .failure(.init("quiet_cut"))
            }
            if !now.isContinuation { packets = Self.contiguousIntoWake(packets, at: now.since) }
            // Muxing joins packets without silence. A missing word can reverse an instruction.
            // Ignore single-packet clock jitter, refuse speech losses past 200 ms, and trim trailing-silence gaps past `speechEnd`.
            if let speechEndMs {
                switch SpokenAskLiveAudio.trimTrailingSilenceGaps(packets, speechEndMs: speechEndMs) {
                case .success(let trimmed):
                    packets = trimmed
                case .failure(let gapReason):
                    return .failure(.init(gapReason))
                }
            } else if let gapReason = SpokenAskLiveAudio.gapFailureReason(in: packets) {
                return .failure(.init(gapReason))
            }
            guard let bounds = SpokenAskLiveAudio.bounds(of: packets) else { return .failure(.init("empty_packets")) }
            let lastReceivedAt = packets.last?.receivedAt ?? .now
            if quiet?.isActiveDictation(lastReceivedAt) == true { return .failure(.init("active_dictation")) }
            // Never join separate pieces across any stripped quiet range (even a single 20 ms packet).
            let audioSpan =
                CaptureInstant(millis: packets[0].startMs)..<CaptureInstant(millis: packets[packets.count - 1].endMs)
            if let quiet, !quiet.quietRanges(audioSpan).isEmpty { return .failure(.init("quiet_range")) }
            let generation: Int
            if stopListening {
                state.nextGeneration += 1
                generation = state.nextGeneration
                now.packets = packets + later
                now.seenPages = Set(now.packets.compactMap(\.pageStamp))
                now.isListening = false
                now.isHearing = false
                now.generation = generation
                state.listened = now
            } else {
                generation = now.generation
            }
            return .success(
                VerifySnapshot(
                    packets: packets.map(\.data), from: bounds.from, to: bounds.to,
                    audioStart: bounds.audioStart, audioEnd: bounds.audioEnd,
                    audioSpan: audioSpan, lastReceivedAt: lastReceivedAt, generation: generation))
        }
    }

    /// Runs a read-only speculative verification over packets up to `through` while `ask` stays `.listening`: never
    /// clears `isListening`, bumps `generation`, or cancels live previews, so resumed speech keeps appending packets.
    @preconcurrency
    public func speculativeVerifiedWords(
        ask: UUID, through: Date = .distantFuture, speechEnd: Date? = nil, within: Duration,
        onSkip: (@Sendable (String) -> Void)? = nil,
        verify: @escaping Verify
    ) async -> VerifiedWords? {
        let snapshot: VerifySnapshot
        switch verifySnapshot(ask: ask, through: through, speechEnd: speechEnd, stopListening: false) {
        case .success(let value):
            snapshot = value
        case .failure(let skip):
            onSkip?(skip.reason)
            return nil
        }
        let waiting = Waiting()
        let task = Task<VerifyOutcome, Never> { [weak self] in
            guard let self else { return .skipped("deallocated") }
            guard let ogg = SpokenAskLiveAudio.oggOf(snapshot.packets) else { return .skipped("ogg_failed") }
            guard !Task.isCancelled else { return .skipped("cancelled") }
            let raw = await verify(ogg, snapshot.from, snapshot.to)
            guard !Task.isCancelled else { return .skipped("cancelled") }
            let text = raw?.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let text, !text.isEmpty else { return .skipped("server_empty") }
            guard self.isCurrentSpeculative(ask: ask, generation: snapshot.generation) else {
                return .skipped("stale_generation")
            }
            guard self.isQuietFree(for: snapshot) else { return .skipped("quiet_after_verify") }
            return .verified(text)
        }
        let cancelWith: @Sendable (String) -> Void = { reason in
            waiting.end(.skipped(reason))
            task.cancel()
        }
        let timer = Task {
            do { try await Task.sleep(for: within) } catch { return }
            cancelWith("timeout")
        }
        let outcome = await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                waiting.start(continuation)
                Task {
                    let result = await task.value
                    waiting.end(result)
                }
            }
        } onCancel: {
            timer.cancel()
            cancelWith("cancelled")
        }
        timer.cancel()
        switch outcome {
        case .skipped(let reason):
            onSkip?(reason)
            return nil
        case .verified(let result):
            guard isCurrentSpeculative(ask: ask, generation: snapshot.generation) else {
                onSkip?("stale_generation")
                return nil
            }
            guard isQuietFree(for: snapshot) else {
                onSkip?("quiet_after_verify")
                return nil
            }
            return VerifiedWords(text: result, audioStart: snapshot.audioStart, audioEnd: snapshot.audioEnd)
        }
    }

    /// His speech for `ask` ended at `through`: stops listening, drops any preview hearing under way, and sends
    /// one precise retained packet snapshot up to there with conservative Mac bounds (`from`..`to`) to `verify`. Returns
    /// its words and exact captured audio bounds, or nil (reporting the single winning local skip reason to `onSkip` when
    /// provided): not his, nothing kept, disabled/reset/re-armed while waiting, quiet/dictation active or stripped in the middle/tail,
    /// or no verdict within `within` (dropped even while the mux or request is still busy). What was heard past `through`
    /// is neither checked nor a reason to skip; it stays kept for his follow-up.
    @preconcurrency
    public func verifiedWords(
        ask: UUID, through: Date = .distantFuture, speechEnd: Date? = nil, within: Duration,
        onSkip: (@Sendable (String) -> Void)? = nil,
        verify: @escaping Verify
    ) async -> VerifiedWords? {
        let snapshot: VerifySnapshot
        switch verifySnapshot(ask: ask, through: through, speechEnd: speechEnd, stopListening: true) {
        case .success(let value):
            snapshot = value
        case .failure(let skip):
            onSkip?(skip.reason)
            return nil
        }
        cancelHearing()
        let waiting = Waiting()
        let task = Task<VerifyOutcome, Never> { [weak self] in
            guard let self else { return .skipped("deallocated") }
            guard let ogg = SpokenAskLiveAudio.oggOf(snapshot.packets) else { return .skipped("ogg_failed") }
            guard !Task.isCancelled else { return .skipped("cancelled") }
            let raw = await verify(ogg, snapshot.from, snapshot.to)
            guard !Task.isCancelled else { return .skipped("cancelled") }
            let text = raw?.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let text, !text.isEmpty else { return .skipped("server_empty") }
            guard self.isCurrentVerification(ask: ask, generation: snapshot.generation) else {
                return .skipped("stale_generation")
            }
            guard self.isQuietFree(for: snapshot) else { return .skipped("quiet_after_verify") }
            return .verified(text)
        }
        let cancelWith: @Sendable (String) -> Void = { reason in
            waiting.end(.skipped(reason))
            task.cancel()
        }
        let previous = verification.withLock { current -> ActiveVerification? in
            let old = current
            current = ActiveVerification(generation: snapshot.generation) { cancelWith("cancelled") }
            return old
        }
        previous?.cancel()
        guard isCurrentVerification(ask: ask, generation: snapshot.generation) else {
            clearVerification(generation: snapshot.generation)
            cancelWith("stale_generation")
            onSkip?("stale_generation")
            return nil
        }
        // Whichever comes first: verdict, `within`, or cancellation from reset/disable/resumed speech.
        let timer = Task { [weak self] in
            do { try await Task.sleep(for: within) } catch { return }
            self?.clearVerification(generation: snapshot.generation)
            cancelWith("timeout")
        }
        let outcome = await withCheckedContinuation { continuation in
            waiting.start(continuation)
            Task { [weak self] in
                let result = await task.value
                self?.clearVerification(generation: snapshot.generation)
                waiting.end(result)
            }
        }
        timer.cancel()
        switch outcome {
        case .skipped(let reason):
            onSkip?(reason)
            return nil
        case .verified(let result):
            guard isCurrentVerification(ask: ask, generation: snapshot.generation) else {
                onSkip?("stale_generation")
                return nil
            }
            guard isQuietFree(for: snapshot) else {
                onSkip?("quiet_after_verify")
                return nil
            }
            return VerifiedWords(text: result, audioStart: snapshot.audioStart, audioEnd: snapshot.audioEnd)
        }
    }

    /// Retained deduplicated packets and exact packet bounds for `ask`, kept even after listening stops for later
    /// verification until a newer ask or `reset()`.
    public func retainedAudio(for ask: UUID) -> RetainedAudio? {
        let quiet = quietGuard.withLock { $0 }
        return state.withLock { state in
            guard let now = state.listened, now.ask == ask, !now.isStopped else { return nil }
            return SpokenAskLiveAudio.retainedAudio(from: now.packets, guard: quiet)
        }
    }

    /// Deduplicated contiguous packet runs from `cutoff` onward, for later speech-end seeding from the same tail.
    public func retainedChunks(since cutoff: Date) -> [RetainedChunk] {
        let quiet = quietGuard.withLock { $0 }
        let cutoffSeconds = cutoff.timeIntervalSince1970
        return state.withLock { state in
            let activePackets = state.listened.flatMap { $0.isStopped ? nil : $0.packets }
            return state.audio.retainedChunks(since: cutoffSeconds, activePackets: activePackets, guard: quiet)
        }
    }

    /// Decodes each contiguous retained chunk to 16 kHz mono PCM, using a fresh decoder per chunk so a gap never
    /// carries decoder state across missing packets.
    public static func decode(_ chunks: [RetainedChunk]) -> [(start: Date, pcm: [Int16])] {
        SpokenAskLiveAudio.decode(chunks)
    }

    /// Current pre-roll packet count (tests).
    func preRollPacketCount() -> Int { state.withLock { $0.audio.preRollCount } }

    /// Waits for the run going now, if any (tests).
    func settled() async { await run.withLock { $0 }?.value }

    private func cancelHearing() {
        run.withLock { old in
            old?.cancel()
            old = nil
        }
    }

    private func cancelVerification() {
        let active = verification.withLock { current -> ActiveVerification? in
            let old = current
            current = nil
            return old
        }
        active?.cancel()
    }

    private func clearVerification(generation: Int) {
        verification.withLock { current in
            if current?.generation == generation { current = nil }
        }
    }

    private func isCurrentSpeculative(ask: UUID, generation: Int) -> Bool {
        state.withLock { state in
            guard state.isEnabled, let now = state.listened else { return false }
            return now.ask == ask && !now.isStopped && now.generation == generation
        }
    }

    private func isCurrentVerification(ask: UUID, generation: Int) -> Bool {
        state.withLock { state in
            guard state.isEnabled, let now = state.listened else { return false }
            return now.ask == ask && !now.isStopped && !now.isListening && now.generation == generation
        }
    }

    private func isQuietFree(for snapshot: VerifySnapshot) -> Bool {
        guard let quiet = quietGuard.withLock({ $0 }) else { return true }
        return !quiet.isActiveDictation(snapshot.lastReceivedAt) && quiet.quietRanges(snapshot.audioSpan).isEmpty
    }

    private func hear(
        _ ask: UUID, since: Date, generation: Int, hear: Hear,
        words: @escaping @Sendable (Preview) async -> Void,
        onEmptyRehear: (@Sendable (UUID, Date) async -> Void)?
    ) async {
        var isFirst = true
        while !Task.isCancelled {
            let needsSleep = shouldSleepBeforeHearing(ask: ask, generation: generation, isFirst: isFirst)
            isFirst = false
            if needsSleep {
                do { try await Task.sleep(for: every) } catch { return }
            }
            guard !Task.isCancelled else { return }
            switch nextHearing(ask: ask, generation: generation) {
            case .stop:
                return
            case .wait:
                continue
            case .emptyRehear:
                await onEmptyRehear?(ask, since)
                return
            case .hear(let snapshot):
                if await runOneHearing(
                    snapshot, ask: ask, since: since, generation: generation, hear: hear, words: words,
                    onEmptyRehear: onEmptyRehear)
                {
                    return
                }
                guard shouldContinueHearing(ask: ask, generation: generation) else { return }
            }
        }
    }

    private func shouldSleepBeforeHearing(ask: UUID, generation: Int, isFirst: Bool) -> Bool {
        state.withLock { state in
            guard let now = state.listened, now.ask == ask, now.generation == generation else { return false }
            return !isFirst || now.version == now.lastHeardVersion
        }
    }

    private func nextHearing(ask: UUID, generation: Int) -> NextHearing {
        let quiet = quietGuard.withLock { $0 }
        return state.withLock { state in
            guard var now = state.listened, now.ask == ask, now.generation == generation else { return .stop }
            let packets = SpokenAskLiveAudio.nonQuiet(now.packets, guard: quiet)
            if packets.count != now.packets.count {
                now.quietDrops += SpokenAskLiveAudio.holes(in: now.packets, keeping: packets)
                now.packets = packets
                now.seenPages = Set(packets.compactMap(\.pageStamp))
            }
            if packets.isEmpty {
                if now.isRehearOnce && !now.isListening {
                    now.lastHeardVersion = now.version
                    state.listened = now
                    return .emptyRehear
                }
                state.listened = now
                return now.isListening ? .wait : .stop
            }
            let lastReceivedAt = packets.last?.receivedAt ?? .now
            if quiet?.isActiveDictation(lastReceivedAt) == true {
                state.listened = now
                return now.isListening ? .wait : .stop
            }
            guard now.version > now.lastHeardVersion, let bounds = SpokenAskLiveAudio.bounds(of: packets) else {
                state.listened = now
                return now.isListening ? .wait : .stop
            }
            now.lastHeardVersion = now.version
            now.isHearing = true
            state.listened = now
            return .hear(
                HearingSnapshot(
                    packets: packets.map(\.data), starts: packets.map(\.startMs), from: bounds.from, to: bounds.to,
                    audioStart: bounds.audioStart, audioEnd: bounds.audioEnd,
                    lastReceivedAt: lastReceivedAt, isContinuation: now.isContinuation))
        }
    }

    /// Runs one hearing; returns true when the loop should stop immediately.
    private func runOneHearing(
        _ snapshot: HearingSnapshot, ask: UUID, since: Date, generation: Int, hear: Hear,
        words: @escaping @Sendable (Preview) async -> Void,
        onEmptyRehear: (@Sendable (UUID, Date) async -> Void)?
    ) async -> Bool {
        guard !snapshot.packets.isEmpty, let ogg = SpokenAskLiveAudio.oggOf(snapshot.packets) else {
            let wasEmptyRehear = state.withLock { state -> Bool in
                guard state.listened?.ask == ask, state.listened?.generation == generation else { return false }
                state.listened?.isHearing = false
                return state.listened?.isRehearOnce == true && state.listened?.isListening == false
            }
            if wasEmptyRehear, !Task.isCancelled { await onEmptyRehear?(ask, since) }
            return false
        }
        let heard = await hear(ogg, snapshot.from, snapshot.to, snapshot.isContinuation)
        let isCurrentRehear = state.withLock { state -> Bool in
            guard state.listened?.ask == ask, state.listened?.generation == generation else { return false }
            state.listened?.isHearing = false
            return state.listened?.isRehearOnce == true && state.listened?.isListening == false
        }
        switch heard {
        case .words(let text, let timed):
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                let quiet = quietGuard.withLock { $0 }
                let span = CaptureInstant(snapshot.audioStart)..<CaptureInstant(snapshot.audioEnd)
                let suppressed =
                    quiet.map { $0.isActiveDictation(snapshot.lastReceivedAt) || !$0.quietRanges(span).isEmpty }
                    ?? false
                if !suppressed, !Task.isCancelled,
                    state.withLock({ $0.listened?.ask == ask && $0.listened?.generation == generation })
                {
                    await words(
                        Preview(
                            ask: ask, words: trimmed, timed: timed.map { Self.placed($0, starts: snapshot.starts) },
                            audioStart: snapshot.audioStart, audioEnd: snapshot.audioEnd))
                }
            } else if isCurrentRehear, !Task.isCancelled {
                // Silent re-hear confirmed no speech past the covered interval.
                await onEmptyRehear?(ask, since)
            }
            return false
        case .held:
            return false
        case .stop:
            state.withLock {
                if $0.listened?.ask == ask, $0.listened?.generation == generation { $0.listened?.isStopped = true }
            }
            if isCurrentRehear, !Task.isCancelled { await onEmptyRehear?(ask, since) }
            return true
        }
    }

    private func shouldContinueHearing(ask: UUID, generation: Int) -> Bool {
        state.withLock { state in
            guard let now = state.listened, now.ask == ask, now.generation == generation else { return false }
            return now.isListening || now.version > now.lastHeardVersion
        }
    }

    /// A word placed on the pendant's clock, by the packets (starting at `starts`) its seconds fall in.
    private static func placed(_ word: HeardWord, starts: [Int64]) -> Preview.Word {
        let packetSeconds = SpokenAskLiveAudio.packetSeconds
        func instant(_ seconds: TimeInterval, in packet: Int) -> Date {
            let packet = min(max(packet, 0), starts.count - 1)
            return Date(timeIntervalSince1970: Double(starts[packet]) / 1000 + seconds - Double(packet) * packetSeconds)
        }
        return Preview.Word(
            text: word.text, start: instant(word.start, in: Int((word.start / packetSeconds).rounded(.down))),
            end: instant(word.end, in: Int((word.end / packetSeconds).rounded(.up)) - 1))
    }

    /// The packets from the last gap over `maxLostMillis` before the wake `at` on: audio lost before it holds none of
    /// his request, so a small gap no longer clips "Hey" while a real break or pendant restart still cuts the pre-roll.
    private static func contiguousIntoWake(
        _ packets: [SpokenAskLiveAudio.TimedPacket], at: Date
    ) -> [SpokenAskLiveAudio.TimedPacket] {
        let latest = Int64((at.timeIntervalSince1970 * 1000).rounded()) + DeviceKind.packetMillis
        let start = packets.indices.dropFirst().last {
            packets[$0].startMs <= latest
                && SpokenAskLiveAudio.lostMillis(between: packets[$0 - 1], and: packets[$0]) ?? .max > maxLostMillis
        }
        return Array(packets[(start ?? 0)...])
    }
}

private struct VerifySkip: Error, Sendable {
    let reason: String
    init(_ reason: String) { self.reason = reason }
}

private enum VerifyOutcome: Sendable {
    case verified(String)
    case skipped(String)
}

/// One wait, ended once by whichever comes first (`HeyLifeLiveWords.verifiedWords`).
private final class Waiting: Sendable {
    private enum WaitState {
        case pending
        case waiting(CheckedContinuation<VerifyOutcome, Never>)
        case done(VerifyOutcome)
    }

    private let state = Mutex<WaitState>(.pending)

    func start(_ continuation: CheckedContinuation<VerifyOutcome, Never>) {
        let ready: VerifyOutcome? = state.withLock { state in
            switch state {
            case .pending:
                state = .waiting(continuation)
                return nil
            case .done(let outcome):
                return outcome
            case .waiting:
                return nil
            }
        }
        if let ready { continuation.resume(returning: ready) }
    }

    func end(_ outcome: VerifyOutcome) {
        let continuation: CheckedContinuation<VerifyOutcome, Never>? = state.withLock { state in
            switch state {
            case .pending:
                state = .done(outcome)
                return nil
            case .waiting(let continuation):
                state = .done(outcome)
                return continuation
            case .done:
                return nil
            }
        }
        continuation?.resume(returning: outcome)
    }
}
