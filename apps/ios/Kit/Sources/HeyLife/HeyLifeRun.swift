import AudioPipeline
import Foundation
import Glance
import Synchronization

/// Runs one "Hey Life" ask on the phone, from its wake to his words going out: where his speech ends (plain quiet, Smart
/// Turn, or no more pages), the cut there, and the voice check that lets the words go by themselves. It decides and
/// orders; `HeyLifeAsks` alone keeps where the ask is, and `Needs` is everything outside it. Entry page:
/// `docs/voice/hey-life.md`.
@preconcurrency
@MainActor
public final class HeyLifeRun {
    /// What the paired computer said of the checked audio: his words, or why there are none (a code, never words).
    public struct Verdict: Sendable, Equatable {
        public let text: String?
        public let why: String?

        public init(text: String?, why: String?) {
            self.text = text
            self.why = why
        }
    }

    public typealias VerifiedWords =
        @Sendable (
            _ ask: UUID, _ within: Duration, _ onSkip: @escaping @Sendable (String) -> Void,
            _ verify: @escaping HeyLifeLiveWords.Verify
        ) async -> HeyLifeLiveWords.VerifiedWords?

    /// The app around the run, as closures: the thread's ask, the pendant's audio, the paired computer, time and the log.
    public struct Needs: Sendable {
        public var now: @MainActor @Sendable () -> Date
        /// Waits that many seconds; throws when cancelled.
        public var sleep: @MainActor @Sendable (TimeInterval) async throws -> Void
        public var log: @MainActor @Sendable (_ event: String, _ fields: [String: String]) -> Void
        /// The newest ask, read again after every wait and every call that may move it.
        public var shown: @MainActor @Sendable () -> HeyLifeState?
        /// Whether a phone dictation is open now.
        public var isDictating: @MainActor @Sendable () -> Bool
        /// Whether a quiet range or a dictation covers any of this span.
        public var isQuiet: @MainActor @Sendable (Range<Date>) -> Bool
        /// Whether to send every live page to `heardPage`.
        public var listen: @MainActor @Sendable (Bool) -> Void
        /// The pendant's audio kept since then, decoded, oldest first.
        public var retained: @MainActor @Sendable (_ since: Date) -> [(start: Date, pcm: [Int16])]
        /// Previews his live words for the ask, or stops when `ask` is nil.
        public var followWords:
            @MainActor @Sendable (_ ask: UUID?, _ since: Date?, _ isContinuation: Bool, _ rehearOnce: Bool) -> Void
        public var keepSmartTurn: @Sendable ([(start: Date, pcm: [Int16])]) async -> Void
        public var forgetSmartTurn: @Sendable () async -> Void
        public var smartTurn: @Sendable (_ from: Date, _ to: Date) async -> (probability: Float?, latency: TimeInterval)
        /// The kept audio of the ask, checked by `verify` (`HeyLifeLiveWords.verifiedWords`).
        public var verifiedWords: VerifiedWords
        /// The paired computer's voice check.
        public var verdict: @Sendable (_ ogg: Data, _ from: Date, _ to: Date, _ isContinuation: Bool) async -> Verdict
        public var heardLevel: @MainActor @Sendable (_ level: Double, _ at: Date) -> Void
        public var heardWords: @MainActor @Sendable (HeyLifeLiveWords.Preview) -> Void
        public var speechEnded: @MainActor @Sendable (_ wakeStart: Date, _ at: Date) -> Void
        public var dismissHeld: @MainActor @Sendable (_ ask: UUID) -> Void
        /// Sends his checked words; false when the ask no longer waits for them.
        public var send:
            @MainActor @Sendable (_ words: HeyLifeLiveWords.VerifiedWords, _ ask: UUID, _ speechEnd: Date) -> Bool

        @preconcurrency
        public init(
            now: @escaping @MainActor @Sendable () -> Date,
            sleep: @escaping @MainActor @Sendable (TimeInterval) async throws -> Void,
            log: @escaping @MainActor @Sendable (_ event: String, _ fields: [String: String]) -> Void,
            shown: @escaping @MainActor @Sendable () -> HeyLifeState?,
            isDictating: @escaping @MainActor @Sendable () -> Bool,
            isQuiet: @escaping @MainActor @Sendable (Range<Date>) -> Bool,
            listen: @escaping @MainActor @Sendable (Bool) -> Void,
            retained: @escaping @MainActor @Sendable (_ since: Date) -> [(start: Date, pcm: [Int16])],
            followWords:
                @escaping @MainActor @Sendable (
                    _ ask: UUID?, _ since: Date?, _ isContinuation: Bool, _ rehearOnce: Bool
                ) -> Void,
            keepSmartTurn: @escaping @Sendable ([(start: Date, pcm: [Int16])]) async -> Void,
            forgetSmartTurn: @escaping @Sendable () async -> Void,
            smartTurn:
                @escaping @Sendable (_ from: Date, _ to: Date) async -> (probability: Float?, latency: TimeInterval),
            verifiedWords: @escaping VerifiedWords,
            verdict:
                @escaping @Sendable (_ ogg: Data, _ from: Date, _ to: Date, _ isContinuation: Bool) async -> Verdict,
            heardLevel: @escaping @MainActor @Sendable (_ level: Double, _ at: Date) -> Void,
            heardWords: @escaping @MainActor @Sendable (HeyLifeLiveWords.Preview) -> Void,
            speechEnded: @escaping @MainActor @Sendable (_ wakeStart: Date, _ at: Date) -> Void,
            dismissHeld: @escaping @MainActor @Sendable (_ ask: UUID) -> Void,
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
            self.followWords = followWords
            self.keepSmartTurn = keepSmartTurn
            self.forgetSmartTurn = forgetSmartTurn
            self.smartTurn = smartTurn
            self.verifiedWords = verifiedWords
            self.verdict = verdict
            self.heardLevel = heardLevel
            self.heardWords = heardWords
            self.speechEnded = speechEnded
            self.dismissHeld = dismissHeld
            self.send = send
        }
    }

    private let needs: Needs

    public init(_ needs: Needs) { self.needs = needs }

    /// The newest ask moved: live words hear only its active, uncovered speech, and the level listener and Smart Turn
    /// stay armed through `joinsUntil`, whether or not something was sent or answered.
    public func follow(_ ask: HeyLifeState?) {
        if ask == nil || ask?.phase != .transcribing { cancelCheck() }
        let isListening = ask?.phase == .listening && ask?.sent == nil
        let rehearOnce = !isListening && ask?.needsPreviewRehear == true
        needs.followWords(
            (isListening || rehearOnce) ? ask?.id : nil, ask?.previewSince ?? ask?.wakes.first?.start,
            ask?.isContinuation == true, rehearOnce)
        guard let ask, ask.isHearing(at: needs.now()) else {
            needs.listen(false)
            speechEnd = nil
            silenceWatchdog?.cancel()
            silenceWatchdog = nil
            logTurnRecord()
            forgetSmartTurnAudio()
            return
        }
        needs.listen(true)
        seedSpeechEndIfNeeded(for: ask)
    }

    /// Ends a voice check under way: nothing of it is sent.
    public func cancelCheck() {
        verifyingTask?.cancel()
        verifyingTask = nil
    }

    /// Where the listening ask's speech ends, from its newest wake on: a new wake joining the ask starts it over.
    private var speechEnd: (wake: HeyLifeState.Wake, end: HeyLifeSpeechEnd)?
    /// How the newest wake's ask ended, logged once as `hey_life.turn_end`, and the wake it was logged for.
    private var turnRecord: HeyLifeTurnRecord?
    private var turnLogged: Date?
    /// Serialises audio writes and forgets into `SmartTurnRunner` so seeded chunks, live pages and forgets stay ordered.
    private var smartTurnKeep: Task<Void, Never>?

    private func keepSmartTurnAudio(_ chunks: [(start: Date, pcm: [Int16])]) {
        guard !chunks.isEmpty else { return }
        let previous = smartTurnKeep
        smartTurnKeep = Task { [needs] in
            await previous?.value
            await needs.keepSmartTurn(chunks)
        }
    }

    private func forgetSmartTurnAudio() {
        let previous = smartTurnKeep
        smartTurnKeep = Task { [needs] in
            await previous?.value
            await needs.forgetSmartTurn()
        }
    }

    /// Seeds `HeyLifeSpeechEnd`, `HeyLifeTurnRecord`, and `SmartTurnRunner` once per wake from the deduplicated
    /// retained tail (`retainedChunks(since: wake.start)`), including the triggering page. Loud speech from
    /// `wake.start` counts toward the plain 2 s cut only; Smart Turn's early 1 s cut requires `spoken` (0.5 s) of loud
    /// speech after `wake.end`.
    private static func activeWake(of ask: HeyLifeState) -> HeyLifeState.Wake? {
        if ask.speechCutoff != nil, let activeStart = ask.activeWakeStart,
            let matched = ask.wakes.first(where: { abs($0.start.timeIntervalSince(activeStart)) <= 0.5 })
        {
            return matched
        }
        return ask.wakes.last
    }

    private func seedSpeechEndIfNeeded(for ask: HeyLifeState) {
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
        let initialQuickAfter = max(wake.end, ask.speechCutoff ?? wake.end)
        speechEnd = (wake, HeyLifeSpeechEnd(after: initialAfter, quickAfter: initialQuickAfter))
        let decoded = needs.retained(initialAfter)
        guard !decoded.isEmpty else { return }
        keepSmartTurnAudio(decoded)
        let sampleRate = PendantAudio.sampleRate
        var lastSeedEnd: Date?
        for (start, pcm) in decoded {
            let frames = HeyLifeSpeechEnd.levels(of: pcm, sampleRate: sampleRate)
            let duration = Double(pcm.count) / Double(sampleRate)
            lastSeedEnd = max(lastSeedEnd ?? start, start.addingTimeInterval(duration))
            record(start: start, frames: frames, duration: duration, wake: wake)
            guard ask.phase == .listening, ask.sent == nil, speechEnd?.wake == wake, speechEnd?.end.ended == nil
            else { continue }
            if let end = speechEnd?.end.heard(start: start, levels: frames, duration: duration) {
                turnRecord?.ended(
                    speechEnd: end, decidedAt: end.addingTimeInterval(HeyLifeSpeechEnd.quiet), bySmartTurn: false)
                cut(ask: ask.id, wake: wake, at: end, isContinuation: ask.isContinuation == true)
            }
        }
        guard ask.phase == .listening, ask.sent == nil, speechEnd?.wake == wake, speechEnd?.end.ended == nil
        else { return }
        if let lastSeedEnd {
            armSilenceWatchdog(askId: ask.id, wake: wake, pageEnd: lastSeedEnd)
        }
        guard let asks = speechEnd?.end.asks, !asks.isEmpty,
            let armAfter = speechEnd?.end.after
        else { return }
        Task { await askSmartTurn(asks, askId: ask.id, wake: wake, armAfter: armAfter) }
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
                if isTranscribing && pastCut.count(where: { $0 >= HeyLifeState.speechLevel }) < 2 {
                    liveLevel = min(peak, HeyLifeState.speechLevel - 0.01)
                } else {
                    liveLevel = peak
                }
            } else if isTranscribing {
                liveLevel = min(level, HeyLifeState.speechLevel - 0.01)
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

    /// One live page while an ask is heard: once his speech after its newest wake ends (Smart Turn's quick end or the
    /// plain quiet, `HeyLifeSpeechEnd`), the ask says "Transcribing" and his words go at once (`SyncStore.speechEnded`).
    /// Listening again after an end, tap, verified send, or earlier answer re-arms Smart Turn for the continuation.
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
        // Each page's audio reaches Smart Turn in order, before any of its asks.
        keepSmartTurnAudio([(start: start, pcm: pcm)])
        record(start: start, frames: frames, duration: duration, wake: wake)
        guard ask.phase == .listening, ask.sent == nil else {
            silenceWatchdog?.cancel()
            silenceWatchdog = nil
            return
        }
        if let next = speechEnd?.end.next {
            speechEnd = (wake, next)
        }
        if let end = speechEnd?.end.heard(start: start, levels: frames, duration: duration) {
            turnRecord?.ended(
                speechEnd: end, decidedAt: end.addingTimeInterval(HeyLifeSpeechEnd.quiet), bySmartTurn: false)
            cut(ask: ask.id, wake: wake, at: end, isContinuation: ask.isContinuation == true)
            return
        }
        let pageEnd = start.addingTimeInterval(duration)
        armSilenceWatchdog(askId: ask.id, wake: wake, pageEnd: pageEnd)
        guard let asks = speechEnd?.end.asks, !asks.isEmpty, let armAfter = speechEnd?.end.after else { return }
        Task { await askSmartTurn(asks, askId: ask.id, wake: wake, armAfter: armAfter) }
    }

    /// Wall-clock watchdog when the pendant's firmware VAD stops sending BLE pages during silence: runs Smart Turn at
    /// `quickQuiet` + BLE margin, then falls back to plain `quiet`, always calling `cut(...)` + fast verification.
    private var silenceWatchdog: Task<Void, Never>?

    /// Minimum inactivity past the pendant's normal ~1.5 s BLE page cadence before assuming firmware VAD paused pages.
    private static let blePageCadenceMargin: TimeInterval = 1.8

    private func armSilenceWatchdog(askId: UUID, wake: HeyLifeState.Wake, pageEnd: Date) {
        silenceWatchdog?.cancel()
        silenceWatchdog = nil
        guard let current = speechEnd, current.wake == wake, current.end.ended == nil,
            let lastLoud = current.end.lastLoud,
            current.end.canEnd
        else { return }
        let armAfter = current.end.after
        let alreadyQuiet = max(0, pageEnd.timeIntervalSince(lastLoud))
        // Never fire before a normal 1.5 s live BLE page has had time to arrive and cancel this watchdog.
        let quickDelay = max(Self.blePageCadenceMargin, HeyLifeSpeechEnd.quickQuiet - alreadyQuiet)
        let quietDelay = max(
            quickDelay + (HeyLifeSpeechEnd.quiet - HeyLifeSpeechEnd.quickQuiet),
            HeyLifeSpeechEnd.quiet - alreadyQuiet + Self.blePageCadenceMargin)
        silenceWatchdog = Task { [weak self, needs] in
            do { try await needs.sleep(quickDelay) } catch { return }
            guard let self, !Task.isCancelled,
                let active = self.speechEnd, active.wake == wake, active.end.after == armAfter,
                active.end.ended == nil, active.end.lastLoud == lastLoud,
                let shown = needs.shown(), shown.id == askId,
                shown.phase == .listening, shown.sent == nil
            else { return }
            if active.end.canAskSmartTurn {
                await self.smartTurnKeep?.value
                let syntheticAsk = HeyLifeSpeechEnd.Ask(
                    at: lastLoud.addingTimeInterval(HeyLifeSpeechEnd.quickQuiet),
                    quiet: HeyLifeSpeechEnd.quickQuiet,
                    speechEnd: lastLoud)
                let answer = await needs.smartTurn(armAfter, pageEnd)
                guard !Task.isCancelled,
                    var arm = self.speechEnd?.end, self.speechEnd?.wake == wake, arm.after == armAfter,
                    arm.ended == nil, arm.lastLoud == lastLoud,
                    let stillShown = needs.shown(), stillShown.id == askId,
                    stillShown.phase == .listening, stillShown.sent == nil
                else { return }
                let end = answer.probability.flatMap { arm.decided(syntheticAsk, probability: $0) }
                self.speechEnd = (wake, arm)
                if self.turnRecord?.after == wake.end {
                    self.turnRecord?.answered(
                        syntheticAsk, probability: answer.probability, latency: answer.latency, ended: end != nil)
                }
                if let end {
                    self.cut(ask: askId, wake: wake, at: end, isContinuation: stillShown.isContinuation == true)
                    return
                }
            }
            let remaining = max(0, quietDelay - quickDelay)
            if remaining > 0 {
                do { try await needs.sleep(remaining) } catch { return }
            }
            guard !Task.isCancelled,
                var arm = self.speechEnd?.end, self.speechEnd?.wake == wake, arm.after == armAfter,
                arm.ended == nil, arm.lastLoud == lastLoud,
                let stillShown = needs.shown(), stillShown.id == askId,
                stillShown.phase == .listening, stillShown.sent == nil
            else { return }
            let quietAt = lastLoud.addingTimeInterval(HeyLifeSpeechEnd.quiet)
            guard let end = arm.silenceElapsed(to: quietAt) else { return }
            self.speechEnd = (wake, arm)
            self.turnRecord?.ended(speechEnd: end, decidedAt: quietAt, bySmartTurn: false)
            self.cut(ask: askId, wake: wake, at: end, isContinuation: stillShown.isContinuation == true)
        }
    }

    /// Asks Smart Turn, one quiet frame after another, whether his turn was complete; its first yes ends his speech.
    /// Not loaded or failing, it never answers yes and the plain quiet ends it.
    private func askSmartTurn(
        _ asks: [HeyLifeSpeechEnd.Ask], askId: UUID, wake: HeyLifeState.Wake, armAfter: Date
    ) async {
        await smartTurnKeep?.value
        for ask in asks {
            // A newer wake, a re-arm, an end already said, or his speech since: these asks are moot.
            guard speechEnd?.wake == wake, speechEnd?.end.after == armAfter, speechEnd?.end.ended == nil,
                speechEnd?.end.lastLoud == ask.speechEnd
            else { return }
            let answer = await needs.smartTurn(armAfter, ask.at)
            guard speechEnd?.wake == wake, speechEnd?.end.after == armAfter, var arm = speechEnd?.end,
                let shown = needs.shown(), shown.id == askId, shown.phase == .listening, shown.sent == nil
            else { return }
            let end = answer.probability.flatMap { arm.decided(ask, probability: $0) }
            speechEnd = (wake, arm)
            if turnRecord?.after == wake.end {
                turnRecord?.answered(ask, probability: answer.probability, latency: answer.latency, ended: end != nil)
            }
            guard let end else { continue }
            cut(ask: askId, wake: wake, at: end, isContinuation: shown.isContinuation == true)
            return
        }
    }

    /// In-flight speaker verification for the active wake cut: cancelled immediately if the ask is cancelled.
    private var verifyingTask: Task<Void, Never>?

    /// His speech after `wake` ended at `end`: moves the ask to "Transcribing", ends its fragment, and runs fast
    /// owner-voice verification for both initial wakes and continuations.
    private func cut(ask: UUID, wake: HeyLifeState.Wake, at end: Date, isContinuation: Bool) {
        silenceWatchdog?.cancel()
        silenceWatchdog = nil
        needs.speechEnded(wake.start, end)
        verifyingTask?.cancel()
        verifyingTask = Task { await sendVerifiedWords(ask: ask, speechEnd: end, isContinuation: isContinuation) }
    }

    /// How long his ask waits at its speech end for the paired computer's verdict before the pendant's ask stays his
    /// ask: a verdict (turns, then one embedding per turn) takes well under it.
    private static let verdictWait: Duration = .seconds(4)

    /// His speech ended (the owner's rulings of 21 Dec 2026: hands-free yes, ship live): everything heard since the wake
    /// goes once to the paired computer, which gives his words only when the wake phrase opens them and every turn
    /// is his voice (`POST /dictation/hey-life/verified`). Those words go as his ask with their exact submitted audio
    /// bounds (`LifeThread.sendHeyLifeWords(_:ask:speechEnd:audioStart:audioEnd:)`).
    private func sendVerifiedWords(ask: UUID, speechEnd: Date, isContinuation: Bool) async {
        let why = VerdictWhy()
        let verify: HeyLifeLiveWords.Verify = { [needs] ogg, from, to in
            let verdict = await needs.verdict(ogg, from, to, isContinuation)
            if let reason = verdict.why { why.set(reason) }
            return verdict.text
        }
        let localSkip = VerdictWhy()
        let verified = await needs.verifiedWords(ask, Self.verdictWait, { localSkip.set($0) }, verify)
        // Seconds and a reason only, never the words: live tuning of the verified send.
        let since = String(format: "%.1f", needs.now().timeIntervalSince(speechEnd))
        guard let verified else {
            let reason: String
            if let local = localSkip.value, local != "server_empty" {
                reason = local
            } else {
                reason = why.value ?? localSkip.value ?? "no_verdict"
            }
            needs.log("hey_life.auto_send_skipped", ["sinceSpeechEndS": since, "why": reason])
            if reason == "held" {
                // Mac dictation quiet range held this wake; batch upload will also hold it, so clear the composer.
                needs.dismissHeld(ask)
            }
            return
        }
        guard !Task.isCancelled,
            let current = needs.shown(),
            current.id == ask,
            current.phase == .transcribing
        else {
            needs.log("hey_life.auto_send_skipped", ["sinceSpeechEndS": since, "why": "resumed_speaking"])
            return
        }
        guard
            needs.send(verified, ask, speechEnd)
        else {
            needs.log("hey_life.auto_send_skipped", ["sinceSpeechEndS": since, "why": "not_waiting"])
            return
        }
        needs.log("hey_life.auto_sent", ["sinceSpeechEndS": since])
    }

    /// Feeds the page or seeded chunk to its wake's record: a new wake logs the last one's first.
    private func record(start: Date, frames: [Double], duration: TimeInterval, wake: HeyLifeState.Wake) {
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
        needs.heardWords(preview)
        guard liveWordsLogged != preview.ask, let shown = needs.shown(), shown.id == preview.ask,
            let wake = shown.wakes.first
        else { return }
        liveWordsLogged = preview.ask
        // Seconds only, never the words: the wake → first words time.
        needs.log(
            "hey_life.live_words", ["sinceWakeS": String(format: "%.1f", needs.now().timeIntervalSince(wake.end))])
    }
}

/// Why no words came of a voice check: a reason code only, never words (`hey_life.auto_send_skipped`).
private final class VerdictWhy: Sendable {
    private let why = Mutex<String?>(nil)
    var value: String? { why.withLock { $0 } }
    func set(_ value: String?) { why.withLock { $0 = value } }
}
