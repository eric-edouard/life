import AudioPipeline
import Foundation
import Glance
import Synchronization
import Timeline

/// Runs one "Hey Life" ask on the phone, from its wake to his words going out: where his speech ends (quiet, no more
/// pages, or his talk turning to something else, `HeyLifeRequestEnd`), the cut there, and the voice check that lets the
/// words go by themselves. It decides and orders; `SpokenAsks` alone keeps where the ask is, and `Needs` is everything
/// outside it. Entry page: `docs/voice/hey-life.md`.
@preconcurrency
@MainActor
public final class HeyLifeRun {
    /// What the paired computer said of the checked audio: his words, or why there are none (a code, never words).
    public struct Verdict: Sendable, Equatable {
        public let text: String?
        public let why: String?
        public let isPartlyUnconfirmed: Bool

        public init(text: String?, why: String?, isPartlyUnconfirmed: Bool = false) {
            self.text = text
            self.why = why
            self.isPartlyUnconfirmed = isPartlyUnconfirmed
        }
    }

    public typealias VerifiedWords =
        @Sendable (
            _ ask: UUID, _ through: Date, _ speechEnd: Date?, _ within: Duration,
            _ onSkip: @escaping @Sendable (String) -> Void,
            _ verify: @escaping HeyLifeLiveWords.Verify
        ) async -> HeyLifeLiveWords.VerifiedWords?

    /// The app around the run, as closures: the thread's ask, the pendant's audio, the paired computer, time and the log.
    public struct Needs: Sendable {
        public var now: @MainActor @Sendable () -> Date
        /// Waits that many seconds; throws when cancelled.
        public var sleep: @MainActor @Sendable (TimeInterval) async throws -> Void
        public var log: @MainActor @Sendable (_ event: String, _ fields: [String: String]) -> Void
        /// The newest ask, read again after every wait and every call that may move it.
        public var shown: @MainActor @Sendable () -> SpokenAskState?
        /// Whether a phone dictation is open now.
        public var isDictating: @MainActor @Sendable () -> Bool
        /// Whether a quiet range or a dictation covers any of this span.
        public var isQuiet: @MainActor @Sendable (Range<Date>) -> Bool
        /// Whether to send every live page to `heardPage`.
        public var listen: @MainActor @Sendable (Bool) -> Void
        /// The pendant's audio kept since then, decoded, oldest first.
        public var retained: @MainActor @Sendable (_ since: Date) -> [(start: Date, pcm: [Int16])]
        /// Each `HeyLifeSpeechEnd.frame` of that audio, on the side of `speechLevel` it is (`HeyLifeVoice`), as the live pages'
        /// frames were.
        public var frames: @MainActor @Sendable (_ pcm: [Int16], _ start: Date) -> [Double]
        /// Previews his live words for the ask, or stops when `ask` is nil.
        public var followWords:
            @MainActor @Sendable (_ ask: UUID?, _ since: Date?, _ isContinuation: Bool, _ rehearOnce: Bool) -> Void
        /// Fast intent / request-end reading for these lines from the paired computer; nil for no answer.
        public var requestEnd: @Sendable (_ lines: [String]) async -> HeyLifeRequestEndReading?
        /// The kept audio of the ask up to `through`, checked by `verify` (`HeyLifeLiveWords.verifiedWords`).
        public var verifiedWords: VerifiedWords
        /// Read-only speculative check while `.listening` (`HeyLifeLiveWords.speculativeVerifiedWords`); nil disables speculation.
        public var speculativeVerifiedWords: VerifiedWords?
        /// The paired computer's voice check.
        public var verdict: @Sendable (_ ogg: Data, _ from: Date, _ to: Date, _ isContinuation: Bool) async -> Verdict
        public var heardLevel: @MainActor @Sendable (_ level: Double, _ at: Date) -> Void
        public var heardWords: @MainActor @Sendable (HeyLifeLiveWords.Preview) -> Void
        /// His speech ended there. `request`: its words, when he turned to something else, so nothing later joins it.
        public var speechEnded: @MainActor @Sendable (_ wakeStart: Date, _ at: Date, _ request: String?) -> Void
        /// Two consecutive live readings confirmed the speaker cancelled the ask in speech.
        public var spokenCancelled: @MainActor @Sendable (_ ask: UUID) -> Void
        public var dismiss: @MainActor @Sendable (_ ask: UUID, _ why: String) -> Void
        /// The voice check of this ask began or ended; `reason`: why only the recording can still start it, as logged.
        public var checking:
            @MainActor @Sendable (_ ask: UUID, _ wait: HeyLifeWait?, _ speechEnd: Date, _ reason: String?) -> Void
        /// Sends his checked words; false when the ask no longer waits for them.
        public var send:
            @MainActor @Sendable (_ words: HeyLifeLiveWords.VerifiedWords, _ ask: UUID, _ speechEnd: Date) -> Bool

        @preconcurrency
        public init(
            now: @escaping @MainActor @Sendable () -> Date,
            sleep: @escaping @MainActor @Sendable (TimeInterval) async throws -> Void,
            log: @escaping @MainActor @Sendable (_ event: String, _ fields: [String: String]) -> Void,
            shown: @escaping @MainActor @Sendable () -> SpokenAskState?,
            isDictating: @escaping @MainActor @Sendable () -> Bool,
            isQuiet: @escaping @MainActor @Sendable (Range<Date>) -> Bool,
            listen: @escaping @MainActor @Sendable (Bool) -> Void,
            retained: @escaping @MainActor @Sendable (_ since: Date) -> [(start: Date, pcm: [Int16])],
            frames: @escaping @MainActor @Sendable (_ pcm: [Int16], _ start: Date) -> [Double],
            followWords:
                @escaping @MainActor @Sendable (
                    _ ask: UUID?, _ since: Date?, _ isContinuation: Bool, _ rehearOnce: Bool
                ) -> Void,
            requestEnd: @escaping @Sendable (_ lines: [String]) async -> HeyLifeRequestEndReading?,
            verifiedWords: @escaping VerifiedWords,
            speculativeVerifiedWords: VerifiedWords? = nil,
            verdict:
                @escaping @Sendable (_ ogg: Data, _ from: Date, _ to: Date, _ isContinuation: Bool) async -> Verdict,
            heardLevel: @escaping @MainActor @Sendable (_ level: Double, _ at: Date) -> Void,
            heardWords: @escaping @MainActor @Sendable (HeyLifeLiveWords.Preview) -> Void,
            speechEnded: @escaping @MainActor @Sendable (_ wakeStart: Date, _ at: Date, _ request: String?) -> Void,
            spokenCancelled: @escaping @MainActor @Sendable (_ ask: UUID) -> Void = { _ in },
            dismiss: @escaping @MainActor @Sendable (_ ask: UUID, _ why: String) -> Void,
            checking:
                @escaping @MainActor @Sendable (
                    _ ask: UUID, _ wait: HeyLifeWait?, _ speechEnd: Date, _ reason: String?
                ) -> Void,
            send:
                @escaping @MainActor @Sendable (_ words: HeyLifeLiveWords.VerifiedWords, _ ask: UUID, _ speechEnd: Date)
                -> Bool
        ) {
            self.now = now
            self.sleep = sleep
            self.log = log
            self.shown = shown
            self.isDictating = isDictating
            self.isQuiet = isQuiet
            self.listen = listen
            self.retained = retained
            self.frames = frames
            self.followWords = followWords
            self.requestEnd = requestEnd
            self.verifiedWords = verifiedWords
            self.speculativeVerifiedWords = speculativeVerifiedWords
            self.verdict = verdict
            self.heardLevel = heardLevel
            self.heardWords = heardWords
            self.speechEnded = speechEnded
            self.spokenCancelled = spokenCancelled
            self.dismiss = dismiss
            self.checking = checking
            self.send = send
        }
    }

    private let needs: Needs

    public init(_ needs: Needs) { self.needs = needs }

    /// The newest ask moved: live words hear only its active, uncovered speech, and the level listener stays armed
    /// through `joinsUntil`, whether or not something was sent or answered.
    public func follow(_ ask: SpokenAskState?) {
        if ask == nil {
            cancelCheck()
        } else if ask?.phase != .transcribing {
            verifyingTask?.cancel()
            verifyingTask = nil
        }
        let isListening = ask?.phase == .listening && ask?.sent == nil
        let rehearOnce = !isListening && ask?.needsPreviewRehear == true
        needs.followWords(
            (isListening || rehearOnce) ? ask?.id : nil, ask?.previewSince ?? ask?.wakes.first?.start,
            ask?.isContinuation == true, rehearOnce)
        guard let ask, ask.isHearing(at: needs.now()) else {
            needs.listen(false)
            if let ask, ask.phase == .transcribing, ask.sent == nil, let open = speechEnd, open.end.ended == nil,
                open.wake == Self.activeWake(of: ask)
            {
                turnRecord?.ended(speechEnd: needs.now(), decidedAt: needs.now(), by: .limit)
            }
            speechEnd = nil
            silenceWatchdog?.cancel()
            silenceWatchdog = nil
            cancelSpeculative()
            logTurnRecord()
            return
        }
        if let spec = speculativeCheck,
            spec.ask != ask.id || spec.wake != Self.activeWake(of: ask) || ask.phase != .listening || ask.sent != nil
        {
            cancelSpeculative()
        }
        needs.listen(true)
        seedSpeechEndIfNeeded(for: ask)
    }

    /// Ends any voice check, silence watchdog, or request-end tracking under way: nothing of it is sent.
    public func cancelCheck() {
        verifyingTask?.cancel()
        verifyingTask = nil
        warmRequestEndTask?.cancel()
        warmRequestEndTask = nil
        silenceWatchdog?.cancel()
        silenceWatchdog = nil
        cancelSpeculative()
        requestEnd.forget()
        requestMoment = nil
        isAskingRequestEnd = false
    }

    /// Where the listening ask's speech ends, from its newest wake on: a new wake joining the ask starts it over.
    private var speechEnd: (wake: SpokenAskState.Wake, end: HeyLifeSpeechEnd)?
    /// How the newest wake's ask ended, logged once as `hey_life.turn_end`, and the wake it was logged for.
    private var turnRecord: HeyLifeTurnRecord?
    private var turnLogged: Date?

    /// The wake whose speech is heard now: the newest, or the one what is left unsent starts at.
    public static func activeWake(of ask: SpokenAskState) -> SpokenAskState.Wake? {
        if ask.speechCutoff != nil, let activeStart = ask.activeWakeStart,
            let matched = ask.wakes.first(where: { SpokenAskState.Wake.isSame($0.start, activeStart) })
        {
            return matched
        }
        return ask.wakes.last
    }

    /// End the listening interval at an explicit boundary, through the same check as silence.
    public func finishListening(at end: Date) {
        guard let ask = needs.shown(), ask.phase == .listening, ask.sent == nil,
            let wake = Self.activeWake(of: ask)
        else { return }
        cut(ask: ask.id, wake: wake, at: end, isContinuation: ask.isContinuation == true, pad: false)
    }

    /// Seeds `HeyLifeSpeechEnd` and `HeyLifeTurnRecord` once per wake from the deduplicated retained tail
    /// (`retainedChunks(since: wake.start)`), including the triggering page.
    private func seedSpeechEndIfNeeded(for ask: SpokenAskState) {
        guard let wake = Self.activeWake(of: ask) else { return }
        if speechEnd?.wake == wake {
            // After a tap or earlier covered interval before any cut fired, advance turn-end past covered audio.
            if let cutoff = ask.speechCutoff, speechEnd?.end.ended == nil,
                let after = speechEnd?.end.after, cutoff > after
            {
                speechEnd = (wake, HeyLifeSpeechEnd(after: cutoff))
            }
            return
        }
        guard !needs.isDictating() else { return }
        let initialAfter = max(wake.start, ask.speechCutoff ?? wake.start)
        speechEnd = (wake, HeyLifeSpeechEnd(after: initialAfter))
        let decoded = needs.retained(initialAfter)
        guard !decoded.isEmpty else { return }
        let sampleRate = PendantAudio.sampleRate
        var lastSeedEnd: Date?
        for (start, pcm) in decoded {
            let frames = needs.frames(pcm, start)
            let duration = Double(pcm.count) / Double(sampleRate)
            lastSeedEnd = max(lastSeedEnd ?? start, start.addingTimeInterval(duration))
            record(start: start, frames: frames, duration: duration, wake: wake)
            guard ask.phase == .listening, ask.sent == nil, speechEnd?.wake == wake, speechEnd?.end.ended == nil
            else { continue }
            if let end = speechEnd?.end.heard(start: start, levels: frames, duration: duration) {
                turnRecord?.ended(
                    speechEnd: end, decidedAt: end.addingTimeInterval(HeyLifeSpeechEnd.quiet), by: .quiet)
                cut(ask: ask.id, wake: wake, at: end, isContinuation: ask.isContinuation == true)
            }
        }
        guard ask.phase == .listening, ask.sent == nil, speechEnd?.wake == wake, speechEnd?.end.ended == nil
        else { return }
        if let lastSeedEnd {
            armSilenceWatchdog(askId: ask.id, wake: wake, pageEnd: lastSeedEnd)
        }
    }

    /// One live page from the wake detector: updates the level meter unless the page overlaps quiet/dictation audio or
    /// ends at or before the active cut or covered audio (a duplicate or stale page never re-arms `.transcribing`),
    /// then advances turn-end detection.
    public func heardPage(level: Double, at: Date, start: Date?, frames: [Double], pcm: [Int16]) {
        let duration = Double(pcm.count) / Double(PendantAudio.sampleRate)
        let pageEnd = start.map { $0.addingTimeInterval(duration) }
        let pageRange =
            if let start, let pageEnd {
                start..<pageEnd
            } else {
                at.addingTimeInterval(-duration)..<at
            }
        if needs.isQuiet(pageRange) { return }
        let activeCut = speechEnd?.end.ended ?? needs.shown()?.speechCutoff
        let isBeforeCut = activeCut.flatMap { ended in pageEnd.map { $0 <= ended } } ?? false
        if !isBeforeCut {
            let isTranscribing = needs.shown()?.phase == .transcribing
            // Only frames starting strictly at or after `activeCut` may re-arm, so pre-cut speech never leaks into
            // the post-cut threshold. While `.transcribing`, require >= 2 loud post-cut frames (~200ms) and suppress
            // missing-timestamp peaks from flipping back to listening.
            let liveLevel: Double
            if let activeCut, let start, !frames.isEmpty, start < activeCut || isTranscribing {
                let pastCut = frames.enumerated().compactMap { index, value -> Double? in
                    let frameStart = start.addingTimeInterval(Double(index) * HeyLifeSpeechEnd.frame)
                    return frameStart >= activeCut ? value : nil
                }
                let peak = pastCut.max() ?? 0
                if isTranscribing && pastCut.count(where: { $0 >= SpokenAskState.speechLevel }) < 2 {
                    liveLevel = min(peak, SpokenAskState.speechLevel - 0.01)
                } else {
                    liveLevel = peak
                }
            } else if isTranscribing {
                liveLevel = min(level, SpokenAskState.speechLevel - 0.01)
            } else {
                liveLevel = level
            }
            needs.heardLevel(liveLevel, at)
            if isTranscribing, needs.shown()?.phase == .listening {
                // User resumed speaking before verification finished: cancel the stale cut so it never sends mid-sentence.
                verifyingTask?.cancel()
                verifyingTask = nil
            }
        }
        if let start { heardLive(start: start, frames: frames, pcm: pcm) }
    }

    /// One live page while an ask is heard: once his speech after its newest wake ends (`HeyLifeSpeechEnd`), the ask says
    /// "Transcribing" and his words go at once (`SyncStore.speechEnded`).
    /// Listening again after an end, tap, verified send, or earlier answer re-arms it for the continuation.
    private func heardLive(start: Date, frames: [Double], pcm: [Int16]) {
        guard let ask = needs.shown(), ask.isHearing(at: start), let wake = Self.activeWake(of: ask)
        else { return }
        let duration = Double(pcm.count) / Double(PendantAudio.sampleRate)
        if speechEnd?.wake != wake {
            seedSpeechEndIfNeeded(for: ask)
        } else if let cutoff = ask.speechCutoff, speechEnd?.end.ended == nil,
            let after = speechEnd?.end.after, cutoff > after
        {
            speechEnd = (wake, HeyLifeSpeechEnd(after: cutoff))
        }
        record(start: start, frames: frames, duration: duration, wake: wake)
        guard ask.phase == .listening, ask.sent == nil else {
            silenceWatchdog?.cancel()
            silenceWatchdog = nil
            return
        }
        if let next = speechEnd?.end.next {
            speechEnd = (wake, next)
        }
        let end = speechEnd?.end.heard(start: start, levels: frames, duration: duration)
        let pageEnd = start.addingTimeInterval(duration)
        recordQuietFloor(wake: wake, start: start, pageEnd: pageEnd, frames: frames)
        observeSpeculativeFrames(askId: ask.id, wake: wake, start: start, pageEnd: pageEnd, frames: frames)
        if let end {
            turnRecord?.ended(
                speechEnd: end, decidedAt: end.addingTimeInterval(HeyLifeSpeechEnd.quiet), by: .quiet)
            cut(ask: ask.id, wake: wake, at: end, isContinuation: ask.isContinuation == true)
            return
        }
        maybeStartSpeculative(ask: ask, wake: wake, pageEnd: pageEnd)
        armSilenceWatchdog(askId: ask.id, wake: wake, pageEnd: pageEnd)
    }

    /// Wall-clock watchdog when the pendant's firmware VAD stops sending BLE pages during silence: ends his speech
    /// once `quiet` passed and no page came for `blePageCadenceMargin` more.
    private var silenceWatchdog: Task<Void, Never>?
    private var speculativeTimer: Task<Void, Never>?

    /// Minimum silence past `lastLoud` before firing a speculative verification (still never sent until full `quiet`).
    private static let speculativeQuiet: TimeInterval = 0.5
    /// Strict per-100ms silence ceiling past speculative `through` in a quiet room; raised safely against steady ambient
    /// noise observed before `through` (capped well below `speechLevel`).
    private static let speculativeSilenceCeiling: Double = 0.1
    private var quietFloor: (wake: SpokenAskState.Wake, lastLoud: Date, minLevel: Double)?
    private var latestPreview: (ask: UUID, words: String, end: Date)?
    private var lastRequestEndAsked: (ask: UUID, end: Date)?
    private var warmRequestEndTask: Task<Void, Never>?

    private struct SpeculativeResult: Sendable {
        let verified: HeyLifeLiveWords.VerifiedWords?
        let why: String?
        let localSkip: String?
        let isPartlyUnconfirmed: Bool
        let timingFields: [String: String]
    }

    private struct SpeculativeCheck {
        let ask: UUID
        let wake: SpokenAskState.Wake
        let speechEnd: Date
        let through: Date
        let isContinuation: Bool
        let ambientFloor: Double?
        var sawAudioPastThrough = false
        var sawSoftEnergyPastThrough = false
        let task: Task<SpeculativeResult, Never>
    }

    private var speculativeCheck: SpeculativeCheck?

    /// The checks in a row that heard no "Hey Life" since `wake` while he still talks. One can be wrong (2 of 14 real
    /// asks, 24 to 29 Dec 2026), two never were, and no recording ever held one they both missed: a false alarm closes
    /// there, instead of checking all he says next.
    private var noWakes: (wake: SpokenAskState.Wake, count: Int)?
    private static let falseAlarmAt = 2

    private func heardWhileTalking(_ result: SpeculativeResult, ask: UUID, wake: SpokenAskState.Wake, lastLoud: Date) {
        guard let shown = needs.shown(), shown.id == ask, shown.phase == .listening, shown.sent == nil,
            Self.activeWake(of: shown) == wake
        else { return }
        guard result.why == "no_wake" else {
            if result.verified != nil || result.why != nil { noWakes = nil }
            return
        }
        let count = (noWakes?.wake == wake ? noWakes?.count ?? 0 : 0) + 1
        noWakes = (wake, count)
        guard count >= Self.falseAlarmAt else { return }
        noWakes = nil
        needs.log("hey_life.false_alarm", ["checks": "\(count)"])
        cancelSpeculative()
        silenceWatchdog?.cancel()
        silenceWatchdog = nil
        // Its recording closes here, as at any speech end, so a wrong "no" is still put right by it.
        needs.speechEnded(wake.start, lastLoud, nil)
        needs.dismiss(ask, "no_wake")
    }

    private func cancelSpeculative() {
        speculativeTimer?.cancel()
        speculativeTimer = nil
        speculativeCheck?.task.cancel()
        speculativeCheck = nil
    }

    private func recordQuietFloor(wake: SpokenAskState.Wake, start: Date, pageEnd: Date, frames: [Double]) {
        guard let lastLoud = speechEnd?.wake == wake ? speechEnd?.end.lastLoud : nil else { return }
        if quietFloor?.wake != wake || quietFloor?.lastLoud != lastLoud { quietFloor = nil }
        for (index, level) in frames.enumerated() where level < SpokenAskState.speechLevel {
            let frameStart = start.addingTimeInterval(Double(index) * HeyLifeSpeechEnd.frame)
            guard frameStart >= lastLoud, frameStart < pageEnd else { continue }
            let next = quietFloor.map { min($0.minLevel, level) } ?? level
            quietFloor = (wake, lastLoud, next)
        }
    }

    private func observeSpeculativeFrames(
        askId: UUID, wake: SpokenAskState.Wake, start: Date, pageEnd: Date, frames: [Double]
    ) {
        guard var spec = speculativeCheck else { return }
        let currentLastLoud = speechEnd?.wake == wake ? speechEnd?.end.lastLoud : nil
        guard spec.ask == askId, spec.wake == wake, currentLastLoud == spec.speechEnd else {
            cancelSpeculative()
            return
        }
        let ceiling =
            spec.ambientFloor.map {
                max(Self.speculativeSilenceCeiling, min($0 * 1.8, SpokenAskState.speechLevel * 0.65))
            } ?? Self.speculativeSilenceCeiling
        let fullThrough = spec.speechEnd.addingTimeInterval(Self.speechPadding)
        if pageEnd > spec.through {
            spec.sawAudioPastThrough = true
            for (index, level) in frames.enumerated() {
                let frameStart = start.addingTimeInterval(Double(index) * HeyLifeSpeechEnd.frame)
                let frameEnd = min(start.addingTimeInterval(Double(index + 1) * HeyLifeSpeechEnd.frame), pageEnd)
                if frameEnd > spec.through, frameStart < fullThrough, level >= ceiling {
                    spec.sawSoftEnergyPastThrough = true
                    break
                }
            }
            speculativeCheck = spec
        }
    }

    private func maybeStartSpeculative(ask: SpokenAskState, wake: SpokenAskState.Wake, pageEnd: Date) {
        guard let speculativeVerifiedWords = needs.speculativeVerifiedWords,
            let current = speechEnd, current.wake == wake, current.end.ended == nil,
            current.end.canEnd, let lastLoud = current.end.lastLoud,
            !needs.isDictating()
        else { return }
        if let spec = speculativeCheck {
            if spec.ask == ask.id, spec.wake == wake, spec.speechEnd == lastLoud { return }
            cancelSpeculative()
        }
        let quietSoFar = pageEnd.timeIntervalSince(lastLoud)
        guard quietSoFar >= 0 else { return }
        let fullThrough = lastLoud.addingTimeInterval(Self.speechPadding)
        if quietSoFar >= Self.speculativeQuiet {
            startSpeculative(
                ask: ask.id, wake: wake, speechEnd: lastLoud, through: min(pageEnd, fullThrough),
                isContinuation: ask.isContinuation == true, runner: speculativeVerifiedWords)
            return
        }
        speculativeTimer?.cancel()
        let wait = max(0, Self.speculativeQuiet - quietSoFar)
        let armAfter = current.end.after
        speculativeTimer = Task { [weak self, needs] in
            do { try await needs.sleep(wait) } catch { return }
            guard let self, !Task.isCancelled,
                let arm = self.speechEnd?.end, self.speechEnd?.wake == wake, arm.after == armAfter,
                arm.ended == nil, arm.lastLoud == lastLoud, arm.canEnd,
                let shown = needs.shown(), shown.id == ask.id,
                shown.phase == .listening, shown.sent == nil,
                !needs.isDictating()
            else { return }
            self.startSpeculative(
                ask: ask.id, wake: wake, speechEnd: lastLoud, through: min(pageEnd, fullThrough),
                isContinuation: shown.isContinuation == true, runner: speculativeVerifiedWords)
        }
    }

    private func startSpeculative(
        ask: UUID, wake: SpokenAskState.Wake, speechEnd: Date, through: Date, isContinuation: Bool,
        runner: @escaping VerifiedWords
    ) {
        guard through > wake.start else { return }
        let span = wake.start..<through
        guard !needs.isQuiet(span) else { return }
        speculativeTimer?.cancel()
        speculativeTimer = nil
        speculativeCheck?.task.cancel()
        let needs = self.needs
        let task = Task<SpeculativeResult, Never> {
            let why = VerdictWhy()
            let isPartlyUnconfirmed = Mutex(false)
            let timing = VerdictTiming()
            let startAt = ContinuousClock.now
            let verify: HeyLifeLiveWords.Verify = { ogg, from, to in
                let leftAt = ContinuousClock.now
                timing.set("builtMs", leftAt - startAt)
                let verdict = await needs.verdict(ogg, from, to, isContinuation)
                if !Task.isCancelled { timing.set("askedMs", ContinuousClock.now - leftAt) }
                if let reason = verdict.why { why.set(reason) }
                if verdict.isPartlyUnconfirmed { isPartlyUnconfirmed.withLock { $0 = true } }
                return verdict.text
            }
            let localSkip = VerdictWhy()
            let verified = await runner(ask, through, speechEnd, Self.verdictWait, { localSkip.set($0) }, verify)
            return SpeculativeResult(
                verified: verified, why: why.value, localSkip: localSkip.value,
                isPartlyUnconfirmed: isPartlyUnconfirmed.withLock { $0 }, timingFields: timing.fields)
        }
        let floor = quietFloor?.wake == wake && quietFloor?.lastLoud == speechEnd ? quietFloor?.minLevel : nil
        speculativeCheck = SpeculativeCheck(
            ask: ask, wake: wake, speechEnd: speechEnd, through: through, isContinuation: isContinuation,
            ambientFloor: floor, task: task)
        guard !isContinuation else { return }
        Task { [weak self] in
            let result = await task.value
            if !task.isCancelled {
                self?.heardWhileTalking(result, ask: ask, wake: wake, lastLoud: speechEnd)
            }
        }
    }

    /// Minimum inactivity past the pendant's normal ~1.5 s BLE page cadence before assuming firmware VAD paused pages.
    private static let blePageCadenceMargin: TimeInterval = 1.8

    private func armSilenceWatchdog(askId: UUID, wake: SpokenAskState.Wake, pageEnd: Date) {
        silenceWatchdog?.cancel()
        silenceWatchdog = nil
        guard let current = speechEnd, current.wake == wake, current.end.ended == nil,
            let lastLoud = current.end.lastLoud,
            current.end.canEnd
        else { return }
        let armAfter = current.end.after
        // Never fire before a normal live BLE page has had time to arrive and cancel this watchdog.
        let wait =
            max(0, HeyLifeSpeechEnd.quiet - pageEnd.timeIntervalSince(lastLoud)) + Self.blePageCadenceMargin
        silenceWatchdog = Task { [weak self, needs] in
            do { try await needs.sleep(wait) } catch { return }
            guard let self, !Task.isCancelled,
                var arm = self.speechEnd?.end, self.speechEnd?.wake == wake, arm.after == armAfter,
                arm.ended == nil, arm.lastLoud == lastLoud,
                let shown = needs.shown(), shown.id == askId,
                shown.phase == .listening, shown.sent == nil
            else { return }
            let quietAt = lastLoud.addingTimeInterval(HeyLifeSpeechEnd.quiet)
            guard let end = arm.silenceElapsed(to: quietAt) else { return }
            self.speechEnd = (wake, arm)
            self.turnRecord?.ended(speechEnd: end, decidedAt: quietAt, by: .pagesStopped)
            self.cut(ask: askId, wake: wake, at: end, isContinuation: shown.isContinuation == true)
        }
    }

    /// In-flight speaker verification for the active wake cut: cancelled immediately if the ask is cancelled.
    private var verifyingTask: Task<Void, Never>?

    /// His speech after `wake` ended at `end`: moves the ask to "Transcribing", ends its fragment, and runs fast
    /// owner-voice verification for both initial wakes and continuations. `request`: its words when he turned to
    /// something else there, so nothing he says later joins it; nil after a quiet, when a follow-up still may.
    private func cut(
        ask: UUID, wake: SpokenAskState.Wake, at end: Date, isContinuation: Bool, request: String? = nil,
        pad: Bool = true
    ) {
        silenceWatchdog?.cancel()
        silenceWatchdog = nil
        speculativeTimer?.cancel()
        speculativeTimer = nil
        verifyingTask?.cancel()
        let fullThrough = pad && request == nil ? end.addingTimeInterval(Self.speechPadding) : end
        let candidate = speculativeCheck
        speculativeCheck = nil
        let isHeld = needs.isDictating() || (fullThrough > wake.start && needs.isQuiet(wake.start..<fullThrough))
        let adopted: SpeculativeCheck?
        if pad, !isHeld, let candidate, request == nil,
            candidate.ask == ask, candidate.wake == wake, candidate.speechEnd == end,
            candidate.isContinuation == isContinuation,
            candidate.through >= fullThrough || !candidate.sawAudioPastThrough || !candidate.sawSoftEnergyPastThrough
        {
            adopted = candidate
        } else {
            candidate?.task.cancel()
            adopted = nil
        }
        needs.checking(ask, .confirming, end, nil)
        needs.speechEnded(wake.start, end, request)
        warmRequestEndTask?.cancel()
        warmRequestEndTask = nil
        if !isContinuation, !isHeld, request == nil,
            let preview = latestPreview, preview.ask == ask, !preview.words.isEmpty, preview.end >= end,
            lastRequestEndAsked?.ask != ask || (lastRequestEndAsked?.end ?? .distantPast) < preview.end
        {
            let words = preview.words
            warmRequestEndTask = Task { [needs] in _ = await needs.requestEnd([words]) }
        }
        verifyingTask = Task {
            /// Why only the recording can still start his request; nil when it isn't waited for.
            let reason: String?
            if isHeld {
                reason = nil
            } else if let adopted {
                let result = await withTaskCancellationHandler {
                    await adopted.task.value
                } onCancel: {
                    adopted.task.cancel()
                }
                if Task.isCancelled {
                    reason = nil
                } else if needs.isDictating()
                    || (fullThrough > wake.start && needs.isQuiet(wake.start..<fullThrough))
                {
                    reason = nil
                } else if result.verified != nil || result.why != nil {
                    reason = finishVerifiedWords(
                        ask: ask, speechEnd: end, verified: result.verified, why: result.why,
                        localSkip: result.localSkip, isPartlyUnconfirmed: result.isPartlyUnconfirmed,
                        timingFields: result.timingFields)
                } else {
                    reason = await sendVerifiedWords(
                        ask: ask, speechEnd: end, through: fullThrough, isContinuation: isContinuation)
                }
            } else {
                reason = await sendVerifiedWords(
                    ask: ask, speechEnd: end, through: fullThrough, isContinuation: isContinuation)
            }
            // Cancelled, whatever cancelled it moved the ask on: a newer check keeps its own word.
            if !Task.isCancelled { needs.checking(ask, reason == nil ? nil : .recording, end, reason) }
        }
    }

    private static let speechPadding = Double(SpeechPolicy().paddingMillis) / 1000

    /// The lines heard and what was answered about them (`HeyLifeRequestEnd`), the moment they count in, and whether a
    /// question of it is with the paired computer now.
    private var requestEnd = HeyLifeRequestEnd()
    private var requestMoment: Moment?
    private var isAskingRequestEnd = false

    /// What a question about the request's end was asked of: a new wake, a cut or a cancel makes it another moment.
    private struct Moment: Equatable {
        let ask: UUID
        let wake: SpokenAskState.Wake
        let after: Date
    }

    /// Now, while an ask's own request is heard. Never a follow-up: its lines open on no "Hey Life", which the paired
    /// computer's reading was measured on. Never during a dictation.
    private var moment: Moment? {
        guard let shown = needs.shown(), shown.phase == .listening, shown.sent == nil, shown.isContinuation != true,
            let speechEnd, speechEnd.wake == Self.activeWake(of: shown), speechEnd.end.ended == nil,
            !needs.isDictating()
        else { return nil }
        return Moment(ask: shown.id, wake: speechEnd.wake, after: speechEnd.end.after)
    }

    /// Asks where his request ends in `preview`'s lines, one question at a time, and cuts there once two answers in a
    /// row agree. The quiet rules run on beside it: no answer, or a late one, changes nothing.
    private func followRequestEnd(_ preview: HeyLifeLiveWords.Preview) {
        let moment = moment.flatMap { $0.ask == preview.ask ? $0 : nil }
        if moment != requestMoment {
            // What was asked before is moot, and so is what was answered.
            (requestMoment, isAskingRequestEnd) = (moment, false)
            requestEnd.forget()
        }
        requestEnd.heard(preview)
        askRequestEnd()
    }

    private func askRequestEnd() {
        guard !isAskingRequestEnd, let asked = requestMoment, let question = requestEnd.next() else { return }
        isAskingRequestEnd = true
        lastRequestEndAsked = (asked.ask, question.audio.upperBound)
        Task {
            let reading = await needs.requestEnd(question.lines.map(\.text))
            guard requestMoment == asked else { return }
            isAskingRequestEnd = false
            guard moment == asked, !needs.isQuiet(question.audio) else { return requestEnd.forget() }
            switch requestEnd.answered(reading, to: question) {
            case .close(let request):
                // A line before his newest "Hey Life" cannot be where the request it opened ends.
                if let end = request.last?.end, end > asked.wake.end {
                    speechEnd = nil
                    turnRecord?.ended(speechEnd: end, decidedAt: needs.now(), by: .over)
                    cut(
                        ask: asked.ask, wake: asked.wake, at: end, isContinuation: false,
                        request: request.map(\.text).joined(separator: " "))
                } else {
                    askRequestEnd()
                }
            case .cancelled:
                speechEnd = nil
                silenceWatchdog?.cancel()
                silenceWatchdog = nil
                cancelSpeculative()
                verifyingTask?.cancel()
                verifyingTask = nil
                requestEnd.forget()
                requestMoment = nil
                needs.spokenCancelled(asked.ask)
            case nil:
                askRequestEnd()
            }
        }
    }

    /// How long his ask waits at its speech end for the paired computer's verdict before the pendant's ask stays his
    /// ask. A refusal or an error ends the wait at once. A busy computer has said yes after 7 s (23 Dec 2026), and the
    /// pendant's ask takes 10 s or more, so a late yes still goes. Never twice: the computer keeps one entry a wake.
    private static let verdictWait: Duration = .seconds(12)

    /// His speech ended (the owner's rulings of 21 Dec 2026: hands-free yes, ship live): everything heard since the wake
    /// goes once to the paired computer, which gives his words only when the wake phrase opens them and every turn
    /// is his voice (`POST /dictation/hey-life/verified`). Those words go as his ask with their exact submitted audio
    /// bounds (`LifeThread.sendHeyLifeWords(_:ask:speechEnd:audioStart:audioEnd:)`).
    private func sendVerifiedWords(ask: UUID, speechEnd: Date, through: Date, isContinuation: Bool) async
        -> String?
    {
        let why = VerdictWhy()
        let isPartlyUnconfirmed = Mutex(false)
        // Where the wait goes, in milliseconds: `builtMs` from this cut to the request leaving (the audio built),
        // `askedMs` until its answer. Less the computer's own `ms`, `askedMs` is the way there and its queue.
        let timing = VerdictTiming()
        let cutAt = ContinuousClock.now
        let verify: HeyLifeLiveWords.Verify = { [needs] ogg, from, to in
            let leftAt = ContinuousClock.now
            timing.set("builtMs", leftAt - cutAt)
            let verdict = await needs.verdict(ogg, from, to, isContinuation)
            // Given up on, its end is no answer.
            if !Task.isCancelled { timing.set("askedMs", ContinuousClock.now - leftAt) }
            if let reason = verdict.why { why.set(reason) }
            if verdict.isPartlyUnconfirmed { isPartlyUnconfirmed.withLock { $0 = true } }
            return verdict.text
        }
        let localSkip = VerdictWhy()
        let verified = await needs.verifiedWords(
            ask, through, speechEnd, Self.verdictWait, { localSkip.set($0) }, verify)
        return finishVerifiedWords(
            ask: ask, speechEnd: speechEnd, verified: verified, why: why.value, localSkip: localSkip.value,
            isPartlyUnconfirmed: isPartlyUnconfirmed.withLock { $0 }, timingFields: timing.fields)
    }

    /// Sends the checked words, or gives the reason only the recording can still start his request.
    private func finishVerifiedWords(
        ask: UUID, speechEnd: Date, verified: HeyLifeLiveWords.VerifiedWords?, why: String?, localSkip: String?,
        isPartlyUnconfirmed: Bool, timingFields: [String: String]
    ) -> String? {
        // Seconds and a reason only, never the words: live tuning of the verified send.
        let since = String(format: "%.1f", needs.now().timeIntervalSince(speechEnd))
        guard let verified else {
            let reason: String
            if let local = localSkip, local != "server_empty" {
                reason = local
            } else {
                reason = why ?? localSkip ?? "no_verdict"
            }
            needs.log(
                "hey_life.auto_send_skipped",
                timingFields.merging(["sinceSpeechEndS": since, "why": reason]) { _, new in new })
            // A quiet range held this wake (the upload holds it too), or it was a false alarm: nothing to wait for.
            if reason == "held" || reason == "no_wake" {
                if !Task.isCancelled { needs.dismiss(ask, reason) }
                return nil
            }
            return reason
        }
        guard !Task.isCancelled,
            let current = needs.shown(),
            current.id == ask,
            current.phase == .transcribing
        else {
            needs.log(
                "hey_life.auto_send_skipped",
                timingFields.merging(["sinceSpeechEndS": since, "why": "resumed_speaking"]) { _, new in new })
            return nil
        }
        let marked = HeyLifeLiveWords.VerifiedWords(
            text: verified.text, audioStart: verified.audioStart, audioEnd: verified.audioEnd,
            isPartlyUnconfirmed: verified.isPartlyUnconfirmed || isPartlyUnconfirmed)
        guard
            needs.send(marked, ask, speechEnd)
        else {
            needs.log(
                "hey_life.auto_send_skipped",
                timingFields.merging(["sinceSpeechEndS": since, "why": "not_waiting"]) { _, new in new })
            return nil
        }
        needs.log("hey_life.auto_sent", timingFields.merging(["sinceSpeechEndS": since]) { _, new in new })
        return nil
    }

    /// Feeds the page or seeded chunk to its wake's record: a new wake logs the last one's first.
    private func record(start: Date, frames: [Double], duration: TimeInterval, wake: SpokenAskState.Wake) {
        guard turnLogged != wake.end else { return }
        if turnRecord?.after != wake.end {
            logTurnRecord()
            turnRecord = HeyLifeTurnRecord(after: wake.end)
        }
        turnRecord?.heard(start: start, levels: frames, duration: duration)
        if turnRecord?.isDone == true { logTurnRecord() }
    }

    private func logTurnRecord() {
        guard let turnRecord else { return }
        needs.log("hey_life.turn_end", turnRecord.fields)
        turnLogged = turnRecord.after
        self.turnRecord = nil
    }

    /// The ask whose first live words were logged (`hey_life.live_words`).
    private var liveWordsLogged: UUID?

    public func heardLiveWords(_ preview: HeyLifeLiveWords.Preview) {
        let trimmed = preview.words.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            latestPreview = (preview.ask, trimmed, preview.audioEnd)
        }
        needs.heardWords(preview)
        followRequestEnd(preview)
        guard liveWordsLogged != preview.ask, let shown = needs.shown(), shown.id == preview.ask,
            let wake = shown.wakes.first
        else { return }
        liveWordsLogged = preview.ask
        // Seconds only, never the words: the wake → first words time.
        needs.log(
            "hey_life.live_words", ["sinceWakeS": String(format: "%.1f", needs.now().timeIntervalSince(wake.end))])
    }
}

/// A voice check's durations, as event fields; `askedMs` is missing when the phone stopped waiting first.
private final class VerdictTiming: Sendable {
    private let timing = Mutex<[String: String]>([:])
    var fields: [String: String] { timing.withLock { $0 } }
    func set(_ name: String, _ duration: Duration) {
        timing.withLock { $0[name] = "\(Int(duration / .milliseconds(1)))" }
    }
}

/// Why no words came of a voice check: a reason code only, never words (`hey_life.auto_send_skipped`).
private final class VerdictWhy: Sendable {
    private let why = Mutex<String?>(nil)
    var value: String? { why.withLock { $0 } }
    func set(_ value: String?) { why.withLock { $0 = value } }
}
