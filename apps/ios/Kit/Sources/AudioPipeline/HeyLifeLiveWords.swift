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
/// intersecting `wake.start - wakePreRollSeconds` (0.5 s) onward, deduplicating concurrent or overlapping deliveries,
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

    /// Non-blocking phone quiet guard preventing active dictation and stored quiet ranges from entering pre-roll,
    /// live previews, retained chunks, or verified fast-path audio.
    public struct QuietGuard: Sendable {
        public let isActiveDictation: @Sendable (Date) -> Bool
        public let quietRanges: @Sendable (Range<CaptureInstant>) -> [Range<CaptureInstant>]

        @preconcurrency
        public init(
            isActiveDictation: @escaping @Sendable (Date) -> Bool,
            quietRanges: @escaping @Sendable (Range<CaptureInstant>) -> [Range<CaptureInstant>]
        ) {
            self.isActiveDictation = isActiveDictation
            self.quietRanges = quietRanges
        }
    }

    /// Retained trigger and ask audio with actual packet-bounded `from`..`to` for later verification.
    public struct RetainedAudio: Equatable, Sendable {
        public let packets: [Data]
        public let from: Date
        public let to: Date
        public let audioStart: Date
        public let audioEnd: Date
    }

    /// One contiguous timestamped run of deduplicated live packets for later speech-end seeding.
    public struct RetainedChunk: Equatable, Sendable {
        public let start: Date
        public let packets: [Data]
    }

    /// Maximum volatile live audio kept in RAM before detection.
    public static let maxPreRollSeconds: TimeInterval = 4.0
    /// How far before `wake.start` retained packets are trimmed, keeping the greeting for verification.
    public static let wakePreRollSeconds: TimeInterval = 0.5
    /// Reject device timestamps running implausibly ahead of `receivedAt`.
    public static let maxFutureSkewSeconds: TimeInterval = 2.0
    /// Reject historical catch-up pages already older than the volatile tail when received.
    public static let maxPreRollLagSeconds: TimeInterval = 4.0

    private static let maxPreRollMillis = Int64(maxPreRollSeconds * 1000)
    private static let maxPreRollPackets = Int(maxPreRollMillis / DeviceKind.packetMillis)
    private static let packetSeconds = Double(DeviceKind.packetMillis) / 1000.0
    /// Total lost audio (above normal single-packet jitter) tolerated across one verified request, and before the wake.
    public static let maxLostMillis: Int64 = 200

    private struct Bounds: Sendable {
        let from: Date
        let to: Date
        let audioStart: Date
        let audioEnd: Date
    }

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

    private struct PageStamp: Hashable, Sendable {
        let pageIndex: UInt64
        let deviceTimeMillis: Int64
    }

    private struct TimedPacket: Sendable {
        let startMs: Int64
        let endMs: Int64
        /// Receipt-derived earliest start for this packet (`receivedAt - remainingDuration`).
        let receiptFrom: Date
        let receivedAt: Date
        let pageStamp: PageStamp?
        /// Which boot of the pendant wrote it, and that boot's uptime when it starts.
        let boot: UInt64?
        let uptimeMs: Int64?
        let data: Data
    }

    private struct Listened: Sendable {
        let ask: UUID
        var since: Date
        var cutoffSeconds: TimeInterval
        var isContinuation: Bool
        var isRehearOnce: Bool
        var packets: [TimedPacket] = []
        var seenPages: Set<PageStamp> = []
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
        var preRoll: [TimedPacket] = []
        var preRollSeenPages: Set<PageStamp> = []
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
            state.preRoll.removeAll()
            state.preRollSeenPages.removeAll()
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
            state.preRoll.removeAll()
            state.preRollSeenPages.removeAll()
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
        guard !packets.isEmpty, receivedAt.timeIntervalSince1970.isFinite else { return }
        let (durationMs, mulOverflow) = Int64(packets.count).multipliedReportingOverflow(
            by: DeviceKind.packetMillis)
        let (pageEndMs, addOverflow) = deviceTimeMillis.addingReportingOverflow(durationMs)
        guard deviceTimeMillis > ClockModel.earliestPlausibleMillis, !mulOverflow, !addOverflow else { return }
        let pageEnd = Date(timeIntervalSince1970: Double(pageEndMs) / 1000.0)
        // Reject unbounded future device clocks so timestamps always bound the audio.
        guard pageEnd.timeIntervalSince(receivedAt) <= Self.maxFutureSkewSeconds else { return }

        let isFreshForPreRoll = receivedAt.timeIntervalSince(pageEnd) <= Self.maxPreRollLagSeconds
        let pageStamp = pageIndex.map { PageStamp(pageIndex: $0, deviceTimeMillis: deviceTimeMillis) }
        let quiet = quietGuard.withLock { $0 }
        if quiet?.isActiveDictation(receivedAt) == true {
            state.withLock { state in
                guard state.isEnabled, var now = state.listened, now.isListening, !now.isStopped,
                    !now.packets.isEmpty, Double(pageEndMs) / 1000.0 > now.cutoffSeconds
                else { return }
                now.quietDrops.append(deviceTimeMillis)
                state.listened = now
            }
            return
        }
        let allTimed = Self.timedPackets(
            packets: packets, deviceTimeMillis: deviceTimeMillis, receivedAt: receivedAt, pageStamp: pageStamp,
            boot: boot, uptimeMillis: uptimeMillis)
        let timed = Self.nonQuiet(allTimed, guard: quiet)
        let kept = Set(timed.map(\.startMs))
        let quietDrop = allTimed.first { !kept.contains($0.startMs) }?.startMs

        state.withLock { state in
            guard state.isEnabled else { return }
            if !timed.isEmpty, isFreshForPreRoll {
                _ = Self.merge(timed, pageStamp: pageStamp, into: &state.preRoll, seenPages: &state.preRollSeenPages)
                Self.trimPreRoll(&state.preRoll, seenPages: &state.preRollSeenPages)
            }
            guard var now = state.listened, now.isListening, !now.isStopped else { return }
            if let quietDrop, !now.packets.isEmpty, Double(pageEndMs) / 1000.0 > now.cutoffSeconds {
                now.quietDrops.append(quietDrop)
                state.listened = now
            }
            let kept = timed.filter { Double($0.endMs) / 1000.0 > now.cutoffSeconds }
            guard !kept.isEmpty else { return }
            if Self.merge(kept, pageStamp: pageStamp, into: &now.packets, seenPages: &now.seenPages) > 0 {
                now.version += 1
                state.listened = now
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
                    same.packets = Self.nonQuiet(same.packets, guard: quiet)
                    same.seenPages = Set(same.packets.compactMap(\.pageStamp))
                    let catchUp = Self.nonQuiet(
                        state.preRoll.filter { Double($0.endMs) / 1000.0 > cutoffSeconds }, guard: quiet)
                    _ = Self.mergeSeed(catchUp, into: &same.packets, seenPages: &same.seenPages)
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
                    same.packets = Self.nonQuiet(same.packets, guard: quiet)
                    same.seenPages = Set(same.packets.compactMap(\.pageStamp))
                    let catchUp = Self.nonQuiet(
                        state.preRoll.filter { Double($0.endMs) / 1000.0 > same.cutoffSeconds }, guard: quiet)
                    _ = Self.mergeSeed(catchUp, into: &same.packets, seenPages: &same.seenPages)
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
                let filtered = Self.nonQuiet(same.packets, guard: quiet)
                same.quietDrops += Self.holes(in: same.packets, keeping: filtered)
                same.packets = filtered
                same.seenPages = Set(same.packets.compactMap(\.pageStamp))
                let catchUp = Self.nonQuiet(
                    state.preRoll.filter { Double($0.endMs) / 1000.0 > same.cutoffSeconds }, guard: quiet)
                if Self.mergeSeed(catchUp, into: &same.packets, seenPages: &same.seenPages) > 0 {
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
            let seed = Self.nonQuiet(
                state.preRoll.filter { Double($0.endMs) / 1000.0 > cutoffSeconds }, guard: quiet)
            if Self.mergeSeed(seed, into: &next.packets, seenPages: &next.seenPages) > 0 {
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
        ask: UUID, through: Date, stopListening: Bool
    ) -> Result<VerifySnapshot, VerifySkip> {
        let quiet = quietGuard.withLock { $0 }
        let throughMs = Int64((through.timeIntervalSince1970 * 1000).rounded())
        return state.withLock { state -> Result<VerifySnapshot, VerifySkip> in
            guard state.isEnabled else { return .failure(.init("disabled")) }
            guard var now = state.listened else { return .failure(.init("no_listened")) }
            guard now.ask == ask else { return .failure(.init("wrong_ask")) }
            guard !now.isStopped else { return .failure(.init("stopped")) }
            guard !now.quietDrops.contains(where: { $0 < throughMs }) else { return .failure(.init("quiet_drop")) }
            let asked = Array(now.packets.prefix { $0.endMs <= throughMs })
            let later = now.packets.dropFirst(asked.count)
            var packets = Self.nonQuiet(asked, guard: quiet)
            guard !packets.isEmpty else { return .failure(.init("empty_packets")) }
            // Never auto-verify if quiet stripping cut off the middle or end of already-captured speech.
            guard asked[asked.count - packets.count].startMs == packets[0].startMs else {
                return .failure(.init("quiet_cut"))
            }
            if !now.isContinuation { packets = Self.contiguousIntoWake(packets, at: now.since) }
            guard let bounds = Self.bounds(of: packets) else { return .failure(.init("empty_packets")) }
            let lastReceivedAt = packets.last?.receivedAt ?? .now
            if quiet?.isActiveDictation(lastReceivedAt) == true { return .failure(.init("active_dictation")) }
            // Never join separate pieces across any stripped quiet range (even a single 20 ms packet).
            let audioSpan =
                CaptureInstant(millis: packets[0].startMs)..<CaptureInstant(millis: packets[packets.count - 1].endMs)
            if let quiet, !quiet.quietRanges(audioSpan).isEmpty { return .failure(.init("quiet_range")) }
            // Muxing joins packets without silence. A missing word can reverse an instruction.
            // Ignore single-packet clock jitter, and refuse once real losses add up past 200 ms.
            var lostMs: Int64 = 0
            for (left, right) in zip(packets, packets.dropFirst()) {
                guard let gap = Self.lostMillis(between: left, and: right) else {
                    return .failure(.init("pendant_restarted"))
                }
                if gap > DeviceKind.packetMillis {
                    lostMs += gap
                    if lostMs > Self.maxLostMillis {
                        return .failure(.init("packet_gap_\(lostMs)ms"))
                    }
                }
            }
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
        ask: UUID, through: Date = .distantFuture, within: Duration, onSkip: (@Sendable (String) -> Void)? = nil,
        verify: @escaping Verify
    ) async -> VerifiedWords? {
        let snapshot: VerifySnapshot
        switch verifySnapshot(ask: ask, through: through, stopListening: false) {
        case .success(let value):
            snapshot = value
        case .failure(let skip):
            onSkip?(skip.reason)
            return nil
        }
        let waiting = Waiting()
        let task = Task<VerifyOutcome, Never> { [weak self] in
            guard let self else { return .skipped("deallocated") }
            guard let ogg = Self.oggOf(snapshot.packets) else { return .skipped("ogg_failed") }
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
        ask: UUID, through: Date = .distantFuture, within: Duration, onSkip: (@Sendable (String) -> Void)? = nil,
        verify: @escaping Verify
    ) async -> VerifiedWords? {
        let snapshot: VerifySnapshot
        switch verifySnapshot(ask: ask, through: through, stopListening: true) {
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
            guard let ogg = Self.oggOf(snapshot.packets) else { return .skipped("ogg_failed") }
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
            let packets = Self.nonQuiet(now.packets, guard: quiet)
            guard !packets.isEmpty, let bounds = Self.bounds(of: packets) else { return nil }
            return RetainedAudio(
                packets: packets.map(\.data),
                from: bounds.from,
                to: bounds.to,
                audioStart: bounds.audioStart,
                audioEnd: bounds.audioEnd)
        }
    }

    /// Deduplicated contiguous packet runs from `cutoff` onward, for later speech-end seeding from the same tail.
    public func retainedChunks(since cutoff: Date) -> [RetainedChunk] {
        let quiet = quietGuard.withLock { $0 }
        let cutoffSeconds = cutoff.timeIntervalSince1970
        return state.withLock { state in
            var merged: [TimedPacket] = []
            var seen: Set<PageStamp> = []
            if let active = state.listened, !active.isStopped {
                let kept = Self.nonQuiet(
                    active.packets.filter { Double($0.endMs) / 1000.0 > cutoffSeconds }, guard: quiet)
                _ = Self.mergeSeed(kept, into: &merged, seenPages: &seen)
            }
            let tail = Self.nonQuiet(
                state.preRoll.filter { Double($0.endMs) / 1000.0 > cutoffSeconds }, guard: quiet)
            _ = Self.mergeSeed(tail, into: &merged, seenPages: &seen)
            return Self.contiguousChunks(from: merged)
        }
    }

    /// Decodes each contiguous retained chunk to 16 kHz mono PCM, using a fresh decoder per chunk so a gap never
    /// carries decoder state across missing packets.
    public static func decode(_ chunks: [RetainedChunk]) -> [(start: Date, pcm: [Int16])] {
        chunks.compactMap { chunk in
            guard !chunk.packets.isEmpty, let decoder = try? LiveOpusDecoder() else { return nil }
            let pcm = decoder.decodeInt16(chunk.packets)
            guard !pcm.isEmpty else { return nil }
            return (chunk.start, pcm)
        }
    }

    /// Current pre-roll packet count (tests).
    func preRollPacketCount() -> Int { state.withLock { $0.preRoll.count } }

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
            let packets = Self.nonQuiet(now.packets, guard: quiet)
            if packets.count != now.packets.count {
                now.quietDrops += Self.holes(in: now.packets, keeping: packets)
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
            guard now.version > now.lastHeardVersion, let bounds = Self.bounds(of: packets) else {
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
        guard !snapshot.packets.isEmpty, let ogg = Self.oggOf(snapshot.packets) else {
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

    private static func oggOf(_ packets: [Data]) -> Data? {
        do { return try DictationRecording.oggOpus(pendantPackets: packets) } catch { return nil }
    }

    private static func nonQuiet(_ packets: [TimedPacket], guard quiet: QuietGuard?) -> [TimedPacket] {
        guard let quiet, let first = packets.first, let last = packets.last else { return packets }
        let span = CaptureInstant(millis: first.startMs)..<CaptureInstant(millis: last.endMs)
        let overlapping = quiet.quietRanges(span)
        guard !overlapping.isEmpty else { return packets }
        return packets.filter { packet in
            !overlapping.contains { quietRange in
                quietRange.lowerBound.millis < packet.endMs && quietRange.upperBound.millis > packet.startMs
            }
        }
    }

    /// Where filtering `packets` down to `kept` left a hole in what was captured: never what it took off the front.
    private static func holes(in packets: [TimedPacket], keeping kept: [TimedPacket]) -> [Int64] {
        guard let first = kept.first else { return packets.prefix(1).map(\.startMs) }
        let starts = Set(kept.map(\.startMs))
        return packets.map(\.startMs).filter { $0 > first.startMs && !starts.contains($0) }
    }

    /// A word placed on the pendant's clock, by the packets (starting at `starts`) its seconds fall in.
    private static func placed(_ word: HeardWord, starts: [Int64]) -> Preview.Word {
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
    private static func contiguousIntoWake(_ packets: [TimedPacket], at: Date) -> [TimedPacket] {
        let latest = Int64((at.timeIntervalSince1970 * 1000).rounded()) + DeviceKind.packetMillis
        let start = packets.indices.dropFirst().last {
            packets[$0].startMs <= latest
                && lostMillis(between: packets[$0 - 1], and: packets[$0]) ?? .max > maxLostMillis
        }
        return Array(packets[(start ?? 0)...])
    }

    /// How much sound is missing between two packets; `nil` when the pendant restarted between them, so nothing tells.
    /// Pages whose indexes follow each other are timed by the pendant's uptime: a clock set between them moves their
    /// stamps, not their sound. With an index missing, stamps and uptime must both show none.
    private static func lostMillis(between left: TimedPacket, and right: TimedPacket) -> Int64? {
        if let before = left.boot, let after = right.boot, before != after { return nil }
        let stamped = right.startMs - left.endMs
        guard let before = left.uptimeMs, let after = right.uptimeMs, let leftPage = left.pageStamp?.pageIndex,
            let rightPage = right.pageStamp?.pageIndex
        else { return stamped }
        let elapsed = Int64(clamping: (after &- before &- DeviceKind.packetMillis).magnitude)
        return rightPage == leftPage || rightPage == leftPage + 1 ? elapsed : max(stamped, elapsed)
    }

    private static func timedPackets(
        packets: [Data], deviceTimeMillis: Int64, receivedAt: Date, pageStamp: PageStamp?, boot: UInt64?,
        uptimeMillis: Int64?
    ) -> [TimedPacket] {
        var result: [TimedPacket] = []
        result.reserveCapacity(packets.count)
        for (index, data) in packets.enumerated() {
            let startMs = deviceTimeMillis + Int64(index) * DeviceKind.packetMillis
            let endMs = startMs + DeviceKind.packetMillis
            let remaining = Double(packets.count - index) * packetSeconds
            result.append(
                TimedPacket(
                    startMs: startMs,
                    endMs: endMs,
                    receiptFrom: receivedAt.addingTimeInterval(-remaining),
                    receivedAt: receivedAt,
                    pageStamp: pageStamp,
                    boot: boot,
                    uptimeMs: uptimeMillis.map { $0 &+ Int64(index) * DeviceKind.packetMillis },
                    data: data))
        }
        return result
    }

    private static func merge(
        _ incoming: [TimedPacket],
        pageStamp: PageStamp?,
        into buffer: inout [TimedPacket],
        seenPages: inout Set<PageStamp>
    ) -> Int {
        guard !incoming.isEmpty else { return 0 }
        if let pageStamp, seenPages.contains(pageStamp) { return 0 }
        let added = insertNonOverlapping(incoming, into: &buffer)
        if let pageStamp { seenPages.insert(pageStamp) }
        return added
    }

    private static func mergeSeed(
        _ incoming: [TimedPacket],
        into buffer: inout [TimedPacket],
        seenPages: inout Set<PageStamp>
    ) -> Int {
        guard !incoming.isEmpty else { return 0 }
        let added = insertNonOverlapping(incoming, into: &buffer)
        for packet in incoming {
            if let pageStamp = packet.pageStamp { seenPages.insert(pageStamp) }
        }
        return added
    }

    private static func insertNonOverlapping(
        _ incoming: [TimedPacket], into buffer: inout [TimedPacket]
    ) -> Int {
        guard !incoming.isEmpty else { return 0 }
        if buffer.isEmpty || incoming[0].startMs >= buffer[buffer.count - 1].endMs {
            buffer.append(contentsOf: incoming)
            return incoming.count
        }
        var added = 0
        for packet in incoming {
            let idx = insertionIndex(for: packet.startMs, in: buffer)
            if idx > 0, buffer[idx - 1].endMs > packet.startMs { continue }
            if idx < buffer.count, buffer[idx].startMs < packet.endMs { continue }
            buffer.insert(packet, at: idx)
            added += 1
        }
        return added
    }

    private static func insertionIndex(for startMs: Int64, in buffer: [TimedPacket]) -> Int {
        var low = 0
        var high = buffer.count
        while low < high {
            let mid = low + (high - low) / 2
            if buffer[mid].startMs < startMs {
                low = mid + 1
            } else {
                high = mid
            }
        }
        return low
    }

    private static func trimPreRoll(_ preRoll: inout [TimedPacket], seenPages: inout Set<PageStamp>) {
        guard let newestEndMs = preRoll.last?.endMs else {
            seenPages.removeAll()
            return
        }
        let floorMs = newestEndMs - maxPreRollMillis
        if let firstKept = preRoll.firstIndex(where: { $0.startMs >= floorMs }) {
            if firstKept > 0 { preRoll.removeFirst(firstKept) }
        } else {
            preRoll.removeAll()
        }
        if preRoll.count > maxPreRollPackets {
            preRoll.removeFirst(preRoll.count - maxPreRollPackets)
        }
        if preRoll.isEmpty {
            seenPages.removeAll()
        } else {
            var active: Set<PageStamp> = []
            for packet in preRoll {
                if let pageStamp = packet.pageStamp { active.insert(pageStamp) }
            }
            seenPages = active
        }
    }

    private static func bounds(of packets: [TimedPacket]) -> Bounds? {
        guard let first = packets.first, let last = packets.last else { return nil }
        let audioStart = Date(timeIntervalSince1970: Double(first.startMs) / 1000.0)
        let audioEnd = Date(timeIntervalSince1970: Double(last.endMs) / 1000.0)
        var from = min(audioStart, first.receiptFrom)
        var latest = max(audioEnd, last.receivedAt)
        for packet in packets {
            let start = Date(timeIntervalSince1970: Double(packet.startMs) / 1000.0)
            let end = Date(timeIntervalSince1970: Double(packet.endMs) / 1000.0)
            from = min(from, min(start, packet.receiptFrom))
            latest = max(latest, max(end, packet.receivedAt))
        }
        return Bounds(from: from, to: latest, audioStart: audioStart, audioEnd: audioEnd)
    }

    private static func contiguousChunks(from packets: [TimedPacket]) -> [RetainedChunk] {
        guard !packets.isEmpty else { return [] }
        var chunks: [RetainedChunk] = []
        var runStartMs = packets[0].startMs
        var runEndMs = packets[0].endMs
        var runData: [Data] = [packets[0].data]
        for packet in packets.dropFirst() {
            if packet.startMs == runEndMs {
                runData.append(packet.data)
                runEndMs = packet.endMs
            } else {
                chunks.append(
                    RetainedChunk(
                        start: Date(timeIntervalSince1970: Double(runStartMs) / 1000.0),
                        packets: runData))
                runStartMs = packet.startMs
                runEndMs = packet.endMs
                runData = [packet.data]
            }
        }
        chunks.append(
            RetainedChunk(
                start: Date(timeIntervalSince1970: Double(runStartMs) / 1000.0),
                packets: runData))
        return chunks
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
