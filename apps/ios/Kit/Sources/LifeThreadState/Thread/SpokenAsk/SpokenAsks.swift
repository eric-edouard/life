import Foundation
import Glance
import LifeWire

/// What his × (or live spoken cancel) cancels on Life's side: a whole wake, or, once its request shows as sent, by him
/// or from the recording, only the `rest`: what he said from there on, never the request or its answer.
public struct HeyLifeCancel: Codable, Hashable, Sendable {
    public let wakeStart: Date
    public let rest: Date?
    public let reason: String?

    public init(wakeStart: Date, rest: Date?, reason: String? = nil) {
        self.wakeStart = wakeStart
        self.rest = rest
        self.reason = reason
    }
}

/// The one reducer of his "Hey Life" asks (`SpokenAskState`): pure, every input an event with its own time, so a replay
/// of the same events always lands in the same state.
///
/// - Active speech is kept separate from earlier submitted or answered entries under the same stable wake identity
///   (`SpokenAskState.id(wakeStart:)`), so an earlier answer never terminates newer speech or its Live Activity.
/// - Every preview snapshot and submitted tap/verified send is tracked by its captured audio interval `[start, end]`,
///   and incoming host entries reconcile strictly by root wake / entry ID and explicit `[speechStart, speechEnd]`
///   coverage — never by arrival order or string similarity. Missing coverage never clears newer speech.
/// - The level listener stays armed through `joinsUntil` while continued speech is accepted, independently of `sent`
///   and answer phase, so follow-up speech opens a fresh continuation interval and re-arms turn-end detection without
///   resubmitting or double-acting on earlier speech.
public struct SpokenAsks: Equatable, Sendable {
    /// How far a returned wake start or coverage boundary may sit from the phone's instant.
    static let matchTolerance = SpokenAskState.Wake.sameWithin
    /// How many asks it keeps: the newest is the one shown.
    static let kept = 8

    private struct SpeechInterval: Equatable, Sendable {
        var start: Date
        var end: Date
    }

    private struct PreviewSnapshot: Equatable, Sendable {
        var words: String
        var audioStart: Date
        var audioEnd: Date
    }

    private struct TrackedEntry: Equatable, Sendable {
        var entryId: Int?
        var localKey: String?
        var wakeStart: Date?
        var phase: SpokenAskState.Phase
        var words: String?
        var coverage: SpeechInterval?
        var isTapOrVerified: Bool
        var sendHeld: String?

        var isEnded: Bool {
            if case .entryEnded = phase { return true }
            return false
        }

        func isOfSameWake(as other: TrackedEntry) -> Bool {
            guard let wakeStart, let start = other.wakeStart else { return false }
            return SpokenAsks.isSame(wakeStart, start)
        }

        /// Life ended the recording's ask without running it, as far as the phone can tell: nothing to continue.
        var isRefusal: Bool {
            if case .entryEnded(_, _, canContinue: false) = phase { return !isTapOrVerified }
            return false
        }
    }

    private enum ActiveKind: Equatable, Sendable {
        case listening
        case transcribing
        case ended(HeyLifeEnd)
    }

    private struct ActiveSpeech: Equatable, Sendable {
        var kind: ActiveKind
        var wakeStart: Date?
        var startedAt: Date
        var lastSpeechAt: Date?
        var activeSpeechEnd: Date?
        var level: Double?
        var preview: PreviewSnapshot?
        var isContinuation: Bool
        var uncoveredAfter: Date?
        var needsPreviewRehear: Bool
        /// Live verification or its fallback, scoped to this cut.
        var checkWait: HeyLifeWait?
        /// What the screen says once `checkWait` is `needsSend`.
        var waitLine: String?
        /// The computer has this speech's audio, or said it is writing it down.
        var isOnComputer = false
    }

    private struct TrackedAsk: Equatable, Sendable {
        let id: UUID
        var wakes: [SpokenAskState.Wake]
        var joinsUntil: Date
        var entries: [TrackedEntry]
        var active: ActiveSpeech?
        var lastWords: String?
        var windowClosed = false
        /// Where the words he sent end, by his tap or hands-free. Life's own entry may cover less of them.
        private(set) var sentThrough: Date?

        mutating func noteSent(through end: Date) { sentThrough = max(sentThrough ?? end, end) }

        /// Where his request ended for good, when he turned to something else: nothing later joins this ask. Not
        /// `windowClosed`, which is also true once the listening time ran out on words he did say to Life.
        var closedAt: Date?

        /// The latest instant `joinsUntil` may reach, however many wakes join.
        var listensUntilAtMost: Date {
            (wakes.first?.start ?? joinsUntil).addingTimeInterval(SpokenAskState.longestListening)
        }

        /// The wake that what he says next, with no "Hey Life" of its own, follows: the last whose words went or that
        /// Life has an entry for, else the first.
        var followedWake: Date? {
            let sent = wakes.last { wake in
                entries.contains { $0.wakeStart.map { SpokenAsks.isSame($0, wake.start) } == true }
            }
            return (sent ?? wakes.first)?.start
        }

        /// Where the newer words start, once a request of this ask was sent or Life has its entry.
        var restStart: Date? { [sentThrough, active?.uncoveredAfter].compactMap(\.self).max() ?? active?.startedAt }

        var maxCoveredEnd: Date? {
            entries.compactMap { $0.coverage?.end }.max()
        }

        /// Whether his active words are a request his tap can send: a follow-up's never are (`SpokenAskState.canSend`).
        private var hasSendableWords: Bool { active.map { $0.preview != nil && !$0.isContinuation } ?? false }

        /// When the active speech stops being waited for; nil when nothing is, or when it waits for his tap.
        var waitsUntil: Date? {
            guard let active, active.kind == .listening || active.kind == .transcribing, active.checkWait != .needsSend
            else { return nil }
            if active.kind == .transcribing, active.checkWait == .recording, hasSendableWords {
                return (active.activeSpeechEnd ?? active.startedAt).addingTimeInterval(
                    SpokenAskState.recordingWaitLimit)
            }
            return joinsUntil.addingTimeInterval(SpokenAskState.noNewsAfter)
        }

        /// Nothing came in time: words he can send wait for his tap, anything else ends in `noNews`. The speech end
        /// stays, so a voice check answering late still sends them.
        mutating func stopWaiting() {
            guard hasSendableWords else {
                active?.kind = .ended(.noNews)
                active?.level = nil
                active?.activeSpeechEnd = nil
                return
            }
            // Life ran it, on an entry that says nothing of the audio it covers: that entry's row shows his words.
            if entries.contains(where: { $0.entryId != nil && isOfActiveWake($0) && !$0.isRefusal }) {
                active = nil
            } else {
                waitForTap(saying: active?.waitLine)
            }
        }

        private mutating func waitForTap(saying line: String?) {
            active?.kind = .transcribing
            active?.level = nil
            active?.checkWait = .needsSend
            active?.waitLine = line
        }

        private func isOfActiveWake(_ entry: TrackedEntry) -> Bool {
            guard let wake = active?.wakeStart, let start = entry.wakeStart else { return false }
            return SpokenAsks.isSame(wake, start)
        }

        /// Life ended the wake he waits on, so no recording will start it: with no words on screen its entry shows at
        /// once, and words stay, ready for his tap under Life's own line. False while a later wake may still start, or
        /// when the request did run (its row shows it).
        mutating func settleOnEndedEntry() -> Bool {
            guard let active, active.kind == .transcribing, !active.isContinuation,
                let ended = entries.last(where: { $0.isEnded && isOfActiveWake($0) }),
                case .entryEnded(_, let line, _) = ended.phase
            else { return false }
            let covered = maxCoveredEnd ?? .distantPast
            let isWaitingOnAnother = wakes.contains { wake in
                wake.start > covered.addingTimeInterval(SpokenAsks.matchTolerance)
                    && !entries.contains { entry in
                        entry.isEnded && entry.wakeStart.map { SpokenAsks.isSame($0, wake.start) } == true
                    }
            }
            guard !isWaitingOnAnother else { return false }
            if active.preview == nil {
                self.active = nil
            } else if ended.isRefusal {
                waitForTap(saying: line)
            } else {
                return false
            }
            windowClosed = true
            return true
        }

        /// Whether Life will still accept un-woken continued speech inside `joinsUntil`.
        var acceptsContinuation: Bool {
            if windowClosed { return false }
            if case .ended(let end)? = active?.kind, end.isFinal { return false }
            if entries.contains(where: { entry in
                if case .entryEnded = entry.phase { return true }
                return false
            }) {
                return false
            }
            if entries.contains(where: { $0.sendHeld != nil && $0.entryId == nil }) {
                return false
            }
            return true
        }

        func projected() -> SpokenAskState {
            let cutoff = maxCoveredEnd
            if let active {
                let phase: SpokenAskState.Phase =
                    switch active.kind {
                    case .listening: .listening
                    case .transcribing: .transcribing
                    case .ended(let end): .ended(end)
                    }
                let accepts: Bool =
                    switch active.kind {
                    case .listening: acceptsContinuation
                    case .transcribing: acceptsContinuation
                    case .ended: false
                    }
                var state = SpokenAskState(
                    id: id, wakes: wakes, phase: phase, joinsUntil: joinsUntil,
                    level: active.kind == .listening ? active.level : nil,
                    asked: nil, words: active.preview?.words)
                state.isContinuation = active.isContinuation ? true : nil
                state.acceptsContinuation = accepts
                state.activeStartedAt = active.startedAt
                state.activeWakeStart = active.wakeStart
                state.previewSince = active.wakeStart ?? active.uncoveredAfter ?? wakes.first?.start
                state.needsPreviewRehear = active.needsPreviewRehear ? true : nil
                state.speechCutoff = cutoff
                if active.kind == .transcribing {
                    state.waitingOn = active.checkWait ?? (active.isOnComputer ? nil : .sending)
                    if state.waitingOn == .needsSend { state.waitLine = active.waitLine }
                }
                return state
            }
            if let local = entries.last(where: { $0.entryId == nil && $0.isTapOrVerified }) {
                var state = SpokenAskState(
                    id: id, wakes: wakes, phase: .transcribing, joinsUntil: joinsUntil,
                    level: nil, asked: nil, words: local.words)
                state.sent = local.words
                state.sendHeld = local.sendHeld
                state.acceptsContinuation = acceptsContinuation
                state.speechCutoff = cutoff
                return state
            }
            if let best = authoritativeEntry() {
                var state = SpokenAskState(
                    id: id, wakes: wakes, phase: best.phase, joinsUntil: joinsUntil,
                    level: nil, asked: best.words, words: lastWords)
                state.acceptsContinuation = acceptsContinuation
                state.speechCutoff = cutoff
                return state
            }
            return SpokenAskState(id: id, wakes: wakes, phase: .transcribing, joinsUntil: joinsUntil)
        }

        /// The entry to present when no uncovered active speech exists: an answering entry beats an older finished one;
        /// otherwise the entry covering the latest speech interval (tie-broken by entry ID) wins.
        private func authoritativeEntry() -> TrackedEntry? {
            let answering = entries.filter {
                if case .answering = $0.phase { return true }
                return false
            }
            // What he sent by his tap after Life ended the recording's ask stands over that end.
            let standing = entries.filter { entry in
                !entry.isRefusal || !entries.contains { $0.isTapOrVerified && $0.isOfSameWake(as: entry) }
            }
            let pool = answering.isEmpty ? standing : answering
            return pool.max { lhs, rhs in
                let lEnd = lhs.coverage?.end ?? .distantPast
                let rEnd = rhs.coverage?.end ?? .distantPast
                if lEnd != rEnd { return lEnd < rEnd }
                return (lhs.entryId ?? 0) < (rhs.entryId ?? 0)
            }
        }
    }

    private var tracked: [TrackedAsk] = []
    /// His asks, oldest first.
    public private(set) var asks: [SpokenAskState] = []
    /// How each wake ended, once a wake, in the order they did (the newest few).
    public private(set) var endings: [HeyLifeWakeEnding] = []

    public init(asks: [SpokenAskState] = []) {
        self.tracked = asks.map { state in
            let activeWake =
                state.isContinuation == true ? nil : (state.activeWakeStart ?? state.wakes.first?.start)
            let active: ActiveSpeech? =
                switch state.phase {
                case .listening where state.sent == nil:
                    ActiveSpeech(
                        kind: .listening,
                        wakeStart: activeWake,
                        startedAt: state.activeStartedAt ?? state.wakes.first?.start ?? state.joinsUntil,
                        lastSpeechAt: nil, activeSpeechEnd: nil, level: state.level,
                        preview: state.words.map {
                            PreviewSnapshot(
                                words: $0, audioStart: state.wakes.first?.start ?? state.joinsUntil,
                                audioEnd: state.wakes.first?.end ?? state.joinsUntil)
                        },
                        isContinuation: state.isContinuation == true, uncoveredAfter: state.previewSince,
                        needsPreviewRehear: state.needsPreviewRehear == true)
                case .transcribing where state.sent == nil:
                    ActiveSpeech(
                        kind: .transcribing,
                        wakeStart: activeWake,
                        startedAt: state.activeStartedAt ?? state.wakes.first?.start ?? state.joinsUntil,
                        lastSpeechAt: nil, activeSpeechEnd: nil, level: nil,
                        preview: state.words.map {
                            PreviewSnapshot(
                                words: $0, audioStart: state.wakes.first?.start ?? state.joinsUntil,
                                audioEnd: state.wakes.first?.end ?? state.joinsUntil)
                        },
                        isContinuation: state.isContinuation == true, uncoveredAfter: state.previewSince,
                        needsPreviewRehear: state.needsPreviewRehear == true,
                        checkWait: state.waitingOn == .recording || state.waitingOn == .needsSend
                            ? state.waitingOn : nil,
                        waitLine: state.waitLine,
                        isOnComputer: state.waitingOn == nil)
                case .ended(let end):
                    ActiveSpeech(
                        kind: .ended(end),
                        wakeStart: activeWake,
                        startedAt: state.activeStartedAt ?? state.wakes.first?.start ?? state.joinsUntil,
                        lastSpeechAt: nil, activeSpeechEnd: nil, level: nil, preview: nil,
                        isContinuation: state.isContinuation == true, uncoveredAfter: state.previewSince,
                        needsPreviewRehear: false)
                default:
                    nil
                }
            let entries: [TrackedEntry] =
                if let sent = state.sent {
                    [
                        TrackedEntry(
                            entryId: nil, localKey: nil,
                            wakeStart: state.activeWakeStart ?? state.wakes.first?.start,
                            phase: .transcribing, words: sent, coverage: nil,
                            isTapOrVerified: true, sendHeld: state.sendHeld)
                    ]
                } else if state.hasEntry {
                    [
                        TrackedEntry(
                            entryId: Self.entryID(of: state.phase), localKey: nil,
                            wakeStart: state.wakes.first?.start, phase: state.phase,
                            words: state.asked, coverage: nil, isTapOrVerified: false, sendHeld: nil)
                    ]
                } else {
                    []
                }
            return TrackedAsk(
                id: state.id, wakes: state.wakes, joinsUntil: state.joinsUntil, entries: entries, active: active,
                lastWords: state.words, windowClosed: state.acceptsContinuation == false)
        }
        rebuildProjected()
    }

    /// The ask every surface shows: the newest.
    public var shown: SpokenAskState? { asks.last }

    /// The wake a follow-up of `ask` is sent under (`TrackedAsk.followedWake`).
    public func followedWake(of ask: UUID) -> Date? { tracked.first { $0.id == ask }?.followedWake }

    /// The active preview snapshot's exact captured bounds and owning wake key for `ask`, if sendable (`canSend`).
    public func sendablePreviewBounds(for ask: UUID) -> (words: String, wakeStart: Date, start: Date, end: Date)? {
        guard let item = tracked.first(where: { $0.id == ask }),
            let active = item.active, !active.isContinuation,
            let activeWake = active.wakeStart,
            active.kind == .listening || active.kind == .transcribing,
            !item.entries.contains(where: {
                $0.isTapOrVerified && $0.wakeStart.map { Self.isSame($0, activeWake) } == true
            }),
            let preview = active.preview
        else { return nil }
        return (preview.words, activeWake, preview.audioStart, preview.audioEnd)
    }

    /// A wake this phone posted. Inside the newest ask's join gap with no prior submission or entry, it extends that
    /// ask while preserving each wake separately, unless its request closed; otherwise it opens a new ask with its own
    /// stable wake identity.
    public mutating func heard(_ wake: SpokenAskState.Wake, joinGap: TimeInterval) {
        let joinsUntil = wake.end.addingTimeInterval(joinGap)
        if var last = tracked.last, last.entries.isEmpty, var active = last.active,
            active.kind == .listening || active.kind == .transcribing,
            wake.start <= last.joinsUntil, last.closedAt == nil
        {
            if !last.wakes.contains(where: { Self.isSame($0.start, wake.start) }) {
                last.wakes.append(wake)
                noteEnding(of: wake, why: "joined")
                active.isOnComputer = false
            }
            last.joinsUntil = min(max(last.joinsUntil, joinsUntil), last.listensUntilAtMost)
            last.windowClosed = false
            active.kind = .listening
            active.activeSpeechEnd = nil
            active.checkWait = nil
            last.active = active
            tracked[tracked.count - 1] = last
            rebuildProjected()
            return
        }
        guard !tracked.contains(where: { $0.wakes.contains { Self.isSame($0.start, wake.start) } }) else { return }
        let ask = TrackedAsk(
            id: SpokenAskState.id(wakeStart: wake.start), wakes: [wake], joinsUntil: joinsUntil, entries: [],
            active: ActiveSpeech(
                kind: .listening, wakeStart: wake.start, startedAt: wake.start, lastSpeechAt: nil,
                activeSpeechEnd: nil, level: nil, preview: nil, isContinuation: false, uncoveredAfter: nil,
                needsPreviewRehear: false),
            lastWords: nil)
        tracked.append(ask)
        for evicted in tracked.dropLast(Self.kept) { noteEnding(of: evicted, why: "evicted") }
        tracked = Array(tracked.suffix(Self.kept))
        rebuildProjected()
    }

    /// Life's entries as read: matched by entry ID for updates, local key, or root wake start; reconciled strictly by
    /// explicit `[speechStart, speechEnd]` coverage. Missing coverage never clears newer speech; an older result never
    /// settles a newer wake or active continuation.
    public mutating func received(_ entries: [ThreadWireEntry]) {
        for entry in entries {
            guard let index = matchAskIndex(for: entry) else { continue }
            reconcile(entry, into: &tracked[index])
        }
        rebuildProjected()
    }

    /// Life refused his tap on `wakeStart` because entry `entry` already holds it: binds that tap's tracked entry to
    /// `entry` without clearing newer uncovered speech.
    public mutating func answering(entry: Int, wakeStart: Date, localKey: String? = nil) {
        guard let index = tracked.lastIndex(where: { $0.wakes.contains { Self.isSame($0.start, wakeStart) } }) else {
            return
        }
        let targetPhase = SpokenAskState.Phase.answering(entry: entry, step: nil)
        // The entry is here already (the pendant's ask): the send Life refused gets no id of its own, so it goes.
        if let localKey, tracked[index].entries.contains(where: { $0.entryId == entry }) {
            tracked[index].entries.removeAll { $0.entryId == nil && $0.localKey == localKey }
        }
        if let eIdx = tracked[index].entries.firstIndex(where: {
            $0.entryId == entry || (localKey != nil && $0.localKey == localKey)
                || (localKey == nil && $0.isTapOrVerified && $0.entryId == nil)
        }) {
            tracked[index].entries[eIdx].entryId = entry
            tracked[index].entries[eIdx].sendHeld = nil
            if Self.rank(targetPhase) > Self.rank(tracked[index].entries[eIdx].phase) {
                tracked[index].entries[eIdx].phase = targetPhase
            }
        } else {
            tracked[index].entries.append(
                TrackedEntry(
                    entryId: entry, localKey: localKey, wakeStart: wakeStart, phase: targetPhase, words: nil,
                    coverage: nil, isTapOrVerified: false, sendHeld: nil))
            if let active = tracked[index].active,
                !active.isContinuation && active.preview == nil && tracked[index].wakes.count == 1
                    && active.lastSpeechAt == nil && tracked[index].entries.count == 1
            {
                tracked[index].active = nil
            }
        }
        rebuildProjected()
    }

    /// Direct completion of a local tap or verified ask stream for `localKey` under `wakeStart`: updates only that
    /// exact tracked entry without clearing newer active speech.
    public mutating func delivered(
        entry: Int, localKey: String, wakeStart: Date, answer: String?, error: String?, canContinue: Bool
    ) {
        guard
            let index = tracked.lastIndex(where: {
                $0.entries.contains { $0.localKey == localKey }
                    || $0.wakes.contains { Self.isSame($0.start, wakeStart) }
            }),
            let eIdx = tracked[index].entries.firstIndex(where: { $0.localKey == localKey })
        else { return }
        let next: SpokenAskState.Phase
        if let text = Self.words(answer) {
            next = .answered(entry: entry, firstLine: Self.firstLine(text))
        } else if let err = Self.words(error) {
            next = .entryEnded(entry: entry, line: err, canContinue: canContinue)
        } else {
            next = .answering(entry: entry, step: nil)
        }
        tracked[index].entries[eIdx].entryId = entry
        tracked[index].entries[eIdx].sendHeld = nil
        if Self.rank(next) >= Self.rank(tracked[index].entries[eIdx].phase) {
            tracked[index].entries[eIdx].phase = next
        }
        rebuildProjected()
    }

    /// The phone knows this wake's ask will get no answer now (`wakeStart`), or, without one, the newest ask's active
    /// speech interval. Never overrides an already-entered host entry.
    public mutating func ended(_ end: HeyLifeEnd, wakeStart: Date? = nil) {
        let index =
            wakeStart.map { start in tracked.lastIndex { $0.wakes.contains { Self.isSame($0.start, start) } } }
            ?? tracked.indices.last
        guard let index, var active = tracked[index].active,
            active.kind == .listening || active.kind == .transcribing,
            // A delay never takes back words that wait for his tap.
            active.checkWait != .needsSend || end.isFinal
        else { return }
        active.kind = .ended(end)
        active.level = nil
        active.activeSpeechEnd = nil
        tracked[index].active = active
        if end.isFinal { tracked[index].windowClosed = true }
        rebuildProjected()
    }

    /// The pendant's live level at `at` (0 to 1), heard while `joinsUntil` is open: updates the meter while listening,
    /// re-arms `.transcribing` on loud speech, and opens a fresh continuation speech interval after a prior tap,
    /// verified send, or accepted answer whenever continued speech is still accepted.
    public mutating func heard(level: Double, at: Date, joinGap: TimeInterval) {
        guard var last = tracked.last, at < last.joinsUntil else { return }
        let isSpeech = level >= SpokenAskState.speechLevel
        let clamped = min(max(level, 0), 1)
        if var active = last.active {
            switch active.kind {
            case .listening:
                active.level = clamped
                if isSpeech {
                    // The computer lacks these new words, whatever it already had.
                    active.isOnComputer = false
                    active.lastSpeechAt = max(active.lastSpeechAt ?? at, at)
                    last.joinsUntil = min(max(last.joinsUntil, at.addingTimeInterval(joinGap)), last.listensUntilAtMost)
                }
                last.active = active
            case .transcribing where isSpeech:
                guard last.acceptsContinuation else { return }
                active.kind = .listening
                active.activeSpeechEnd = nil
                (active.checkWait, active.isOnComputer) = (nil, false)
                active.level = clamped
                active.lastSpeechAt = max(active.lastSpeechAt ?? at, at)
                last.joinsUntil = min(max(last.joinsUntil, at.addingTimeInterval(joinGap)), last.listensUntilAtMost)
                last.active = active
            default:
                return
            }
        } else {
            guard isSpeech, last.acceptsContinuation else { return }
            let cutoff = last.maxCoveredEnd
            if let cutoff, at <= cutoff { return }
            last.joinsUntil = min(max(last.joinsUntil, at.addingTimeInterval(joinGap)), last.listensUntilAtMost)
            last.active = ActiveSpeech(
                kind: .listening, wakeStart: nil, startedAt: at, lastSpeechAt: at, activeSpeechEnd: nil,
                level: clamped, preview: nil, isContinuation: true, uncoveredAfter: cutoff, needsPreviewRehear: false)
        }
        tracked[tracked.count - 1] = last
        rebuildProjected()
    }

    /// The phone heard his speech end after the wake at `wakeStart`: moves its active listening interval to
    /// `.transcribing` at once. Its join window stays open so follow-up speech still re-arms cleanly, unless he turned
    /// to something else there: `request`, his request's words, then closes the ask on them.
    public mutating func speechEnded(wakeStart: Date, at end: Date? = nil, request: String? = nil) {
        guard let index = tracked.lastIndex(where: { $0.wakes.contains { Self.isSame($0.start, wakeStart) } }),
            var active = tracked[index].active, active.kind == .listening
        else { return }
        if let end, let covered = tracked[index].maxCoveredEnd, end <= covered { return }
        if active.uncoveredAfter != nil, let activeWake = active.wakeStart, !Self.isSame(activeWake, wakeStart) {
            return
        }
        active.kind = .transcribing
        active.level = nil
        active.activeSpeechEnd = end
        if let end {
            // What was loud after it is no speech of this ask (a page's instant is when it came, past what it holds).
            active.lastSpeechAt = active.lastSpeechAt.map { min($0, end) }
            if let request {
                active.preview = PreviewSnapshot(
                    words: request, audioStart: min(active.preview?.audioStart ?? wakeStart, end), audioEnd: end)
                tracked[index].lastWords = request
                tracked[index].closedAt = end
                tracked[index].windowClosed = true
            }
        }
        tracked[index].active = active
        rebuildProjected()
    }

    /// The voice check of `ask`'s speech began or ended; `reason` is the code it gave for leaving it to the recording.
    /// Told before `speechEnded`, so no other words show between.
    public mutating func checking(ask: UUID, _ wait: HeyLifeWait?, _ speechEnd: Date, _ reason: String? = nil) {
        guard let index = tracked.firstIndex(where: { $0.id == ask }), let active = tracked[index].active,
            wait == .confirming
                || (active.kind == .transcribing && active.activeSpeechEnd == speechEnd
                    && active.checkWait != .needsSend)
        else { return }
        tracked[index].active?.checkWait = wait
        tracked[index].active?.waitLine = HeyLifePresentation.recordingWaitLine(reason)
        // Life may have ended the wake while he still spoke: no recording is coming.
        if wait == .recording { _ = tracked[index].settleOnEndedEntry() }
        rebuildProjected()
    }

    /// His computer says it is writing `ask`'s recording down.
    public mutating func computerTranscribing(ask: UUID) {
        guard let index = tracked.firstIndex(where: { $0.id == ask }), tracked[index].active?.kind == .transcribing
        else { return }
        tracked[index].active?.isOnComputer = true
        rebuildProjected()
    }

    /// The phone's uploads reached the computer through `sentThrough`.
    public mutating func uploaded(through sentThrough: Date) {
        guard let last = tracked.indices.last, let active = tracked[last].active, active.kind == .transcribing,
            sentThrough >= (active.activeSpeechEnd ?? tracked[last].joinsUntil).addingTimeInterval(-Self.matchTolerance)
        else { return }
        tracked[last].active?.isOnComputer = true
        rebuildProjected()
    }

    /// A silent preview re-hear confirmed there is no uncovered speech past `since`: drop the pending transcribing
    /// tail so the already-covered host entry shows immediately instead of waiting `noNewsAfter`.
    public mutating func rehearFoundNoSpeech(ask: UUID, since: Date?) {
        guard let index = tracked.firstIndex(where: { $0.id == ask }),
            let active = tracked[index].active,
            active.needsPreviewRehear,
            active.kind == .transcribing,
            active.preview == nil,
            !tracked[index].entries.isEmpty
        else { return }
        let coveredEnd = tracked[index].maxCoveredEnd ?? .distantPast
        let hasUncoveredWake = tracked[index].wakes.contains {
            $0.start > coveredEnd.addingTimeInterval(Self.matchTolerance)
        }
        guard !hasUncoveredWake else { return }
        if let since, let expected = active.wakeStart ?? active.uncoveredAfter, !Self.isSame(since, expected) {
            return
        }
        tracked[index].active = nil
        rebuildProjected()
    }

    /// His × on `ask`: dismisses its ended notice, or stops what is still listening or being confirmed. Returns every
    /// wake cancel the host must record (all joined wakes for a whole-ask cancel, or the single `rest` span once a
    /// request already shows as sent), or empty for a notice.
    @discardableResult
    public mutating func cancel(ask: UUID) -> [HeyLifeCancel] {
        guard let index = tracked.firstIndex(where: { $0.id == ask }),
            let active = tracked[index].active
        else { return [] }
        let onHost: [HeyLifeCancel] =
            switch active.kind {
            case .listening, .transcribing:
                if active.isContinuation {
                    (active.wakeStart ?? tracked[index].followedWake).map {
                        [HeyLifeCancel(wakeStart: $0, rest: tracked[index].restStart)]
                    } ?? []
                } else {
                    Self.wholeAskCancels(of: tracked[index], activeWake: active.wakeStart, reason: nil)
                }
            case .ended:
                []
            }
        if tracked[index].entries.isEmpty {
            noteEnding(of: tracked[index], why: "cancelled")
            tracked.remove(at: index)
        } else {
            tracked[index].active = nil
            tracked[index].windowClosed = true
        }
        rebuildProjected()
        return onHost
    }

    /// Two consecutive live readings confirmed he cancelled `ask` in speech: ends the ask calmly as `.spokenCancelled`
    /// and returns every wake cancel to propagate to the host with `reason: "spoken_cancelled"`.
    @discardableResult
    public mutating func spokenCancelled(ask: UUID) -> [HeyLifeCancel] {
        guard let index = tracked.firstIndex(where: { $0.id == ask }),
            var active = tracked[index].active,
            !active.isContinuation,
            active.kind == .listening || active.kind == .transcribing
        else { return [] }
        let cancels = Self.wholeAskCancels(
            of: tracked[index], activeWake: active.wakeStart, reason: "spoken_cancelled")
        active.kind = .ended(.spokenCancelled)
        active.level = nil
        active.activeSpeechEnd = nil
        active.checkWait = nil
        tracked[index].active = active
        tracked[index].windowClosed = true
        rebuildProjected()
        return cancels
    }

    /// Every uncovered wake of `item` (or `activeWake` if `wakes` is empty) as a whole-wake cancel.
    private static func wholeAskCancels(
        of item: TrackedAsk, activeWake: Date?, reason: String?
    ) -> [HeyLifeCancel] {
        let coveredEnd = item.maxCoveredEnd
        let uncovered = item.wakes.filter { wake in
            guard let coveredEnd else { return true }
            return wake.start > coveredEnd.addingTimeInterval(Self.matchTolerance)
        }
        let starts: [Date]
        if !uncovered.isEmpty {
            starts = uncovered.map(\.start)
        } else if let wake = activeWake ?? item.followedWake {
            starts = [wake]
        } else {
            starts = []
        }
        // Stamp `reason` (visible quiet row) only on the primary wake; joined wakes stay invisible tombstones so one
        // spoken-cancelled ask never creates duplicate visible thread rows.
        return starts.enumerated().map { index, start in
            HeyLifeCancel(wakeStart: start, rest: nil, reason: index == 0 ? reason : nil)
        }
    }

    /// Quietly clears a `.transcribing` wake that starts nothing: `held` by a quiet range, or `no_wake`, the paired
    /// computer hearing no "Hey Life" in it. No error card, and no cancel: a recording that holds one still opens its ask.
    public mutating func dismiss(ask: UUID, why: String) {
        guard let index = tracked.firstIndex(where: { $0.id == ask }),
            let active = tracked[index].active,
            active.kind == .transcribing
        else { return }
        if tracked[index].entries.isEmpty {
            noteEnding(of: tracked[index], why: why)
            tracked.remove(at: index)
        } else {
            tracked[index].active = nil
            tracked[index].windowClosed = true
        }
        rebuildProjected()
    }

    /// Live preview words for `ask` with the exact captured audio bounds `[start, end]` of the snapshot that produced
    /// them. Ignores already-covered or out-of-order snapshots; replaces corrections in place for the active interval.
    public mutating func heard(words: String, start: Date, end: Date, ask: UUID) {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, end >= start,
            let index = tracked.firstIndex(where: { $0.id == ask }),
            tracked[index].closedAt == nil,
            var active = tracked[index].active,
            active.kind == .listening || active.kind == .transcribing
        else { return }
        if let coveredEnd = tracked[index].maxCoveredEnd,
            end <= coveredEnd.addingTimeInterval(Self.matchTolerance)
        {
            return
        }
        if let uncoveredAfter = active.uncoveredAfter,
            start < uncoveredAfter.addingTimeInterval(-Self.matchTolerance)
        {
            return
        }
        if let existing = active.preview, end < existing.audioEnd.addingTimeInterval(-Self.matchTolerance) {
            return
        }
        active.preview = PreviewSnapshot(words: words, audioStart: start, audioEnd: end)
        active.needsPreviewRehear = false
        tracked[index].active = active
        tracked[index].lastWords = words
        rebuildProjected()
    }

    /// Whether one of his asks sent, or is, the thread's row with this `key` or this `entry`.
    func holds(key: String, entry: Int?, in ask: UUID? = nil) -> Bool {
        tracked.contains { item in
            (ask == nil || item.id == ask)
                && item.entries.contains {
                    ($0.entryId != nil && $0.entryId == entry) || (!key.isEmpty && $0.localKey == key)
                }
        }
    }

    /// Whether the request of `ask` ended for good because he turned to something else.
    public func isClosed(ask: UUID) -> Bool { tracked.first { $0.id == ask }?.closedAt != nil }

    /// His tap sent the active woken utterance of `ask` as `words`: records its owning wake key and exact preview audio
    /// bounds `[start, end]` as submitted without stopping follow-up hearing within `joinsUntil`. Retains any speech
    /// already heard after `end` (or a later joined wake) as the next active interval. Returns the submitted wake key
    /// and bounds, or nil when not sendable.
    @discardableResult
    public mutating func sent(
        ask: UUID, words: String, localKey: String? = nil
    ) -> (wakeStart: Date, start: Date, end: Date)? {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty,
            let index = tracked.firstIndex(where: { $0.id == ask }),
            let active = tracked[index].active, !active.isContinuation,
            let activeWake = active.wakeStart,
            active.kind == .listening || active.kind == .transcribing,
            !tracked[index].entries.contains(where: {
                $0.isTapOrVerified && $0.wakeStart.map { Self.isSame($0, activeWake) } == true
            }),
            let preview = active.preview
        else { return nil }
        let coverage = SpeechInterval(start: preview.audioStart, end: preview.audioEnd)
        tracked[index].entries.append(
            TrackedEntry(
                entryId: nil, localKey: localKey, wakeStart: activeWake, phase: .transcribing, words: words,
                coverage: coverage, isTapOrVerified: true, sendHeld: nil))
        tracked[index].lastWords = words
        tracked[index].noteSent(through: coverage.end)
        let uncoveredWake = tracked[index].wakes.first {
            $0.start > coverage.end.addingTimeInterval(Self.matchTolerance)
        }
        // Words that waited for his tap are all he sends: nothing else of that speech is still on its way.
        let hasLaterSpeech =
            (active.checkWait != .needsSend
                && (active.lastSpeechAt ?? .distantPast) > coverage.end.addingTimeInterval(Self.matchTolerance))
            || uncoveredWake != nil
        if hasLaterSpeech {
            var next = active
            next.preview = nil
            next.activeSpeechEnd = nil
            next.checkWait = nil
            next.wakeStart = uncoveredWake?.start
            next.startedAt = max(active.startedAt, uncoveredWake?.start ?? coverage.end)
            next.uncoveredAfter = coverage.end
            next.isContinuation = uncoveredWake == nil
            next.needsPreviewRehear = true
            tracked[index].active = next
        } else {
            tracked[index].active = nil
        }
        rebuildProjected()
        return (activeWake, coverage.start, coverage.end)
    }

    /// The paired computer verified `words` as his at `speechEnd` with exact submitted audio bounds `[audioStart, audioEnd]`:
    /// allowed even before live preview words arrive, only once per active wake on the matching active speech end. Keeps
    /// hearing armed through `joinsUntil` for any follow-up speech or later joined wake.
    @discardableResult
    public mutating func sentVerified(
        ask: UUID, words: String, speechEnd: Date, audioStart: Date? = nil, audioEnd: Date? = nil,
        localKey: String? = nil
    ) -> Bool {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty,
            let index = tracked.firstIndex(where: { $0.id == ask }),
            let active = tracked[index].active, !active.isContinuation,
            let activeWake = active.wakeStart,
            active.kind == .transcribing,
            active.activeSpeechEnd == speechEnd,
            !tracked[index].entries.contains(where: {
                $0.isTapOrVerified && $0.wakeStart.map { Self.isSame($0, activeWake) } == true
            })
        else { return false }
        let start = audioStart ?? activeWake
        let end = max(start, audioEnd ?? speechEnd)
        tracked[index].entries.append(
            TrackedEntry(
                entryId: nil, localKey: localKey, wakeStart: activeWake, phase: .transcribing, words: words,
                coverage: SpeechInterval(start: start, end: end), isTapOrVerified: true, sendHeld: nil))
        tracked[index].lastWords = words
        tracked[index].noteSent(through: end)
        let uncoveredWake = tracked[index].wakes.first {
            $0.start > end.addingTimeInterval(Self.matchTolerance)
        }
        let hasLaterSpeech =
            (active.lastSpeechAt ?? .distantPast) > end.addingTimeInterval(Self.matchTolerance)
            || uncoveredWake != nil
        if hasLaterSpeech {
            var next = active
            next.preview = nil
            next.activeSpeechEnd = nil
            next.checkWait = nil
            next.wakeStart = uncoveredWake?.start
            next.startedAt = max(active.startedAt, uncoveredWake?.start ?? end)
            next.uncoveredAfter = end
            next.isContinuation = uncoveredWake == nil
            next.needsPreviewRehear = true
            tracked[index].active = next
        } else {
            tracked[index].active = nil
        }
        rebuildProjected()
        return true
    }

    /// Owner-verified follow-up speech for an active continuation interval (`isContinuation == true`, no second wake
    /// phrase): clears `.transcribing` and records speech coverage so the batch path doesn't double-send it.
    public mutating func sentVerifiedContinuation(
        ask: UUID, words: String, speechEnd: Date, audioStart: Date, audioEnd: Date, localKey: String? = nil
    ) -> Bool {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty,
            let index = tracked.firstIndex(where: { $0.id == ask }),
            let active = tracked[index].active, active.isContinuation,
            active.kind == .transcribing,
            active.activeSpeechEnd == speechEnd
        else { return false }
        let end = max(audioStart, audioEnd)
        tracked[index].entries.append(
            TrackedEntry(
                entryId: nil, localKey: localKey, wakeStart: nil, phase: .transcribing, words: words,
                coverage: SpeechInterval(start: audioStart, end: end), isTapOrVerified: true, sendHeld: nil))
        tracked[index].lastWords = words
        tracked[index].noteSent(through: end)
        tracked[index].active = nil
        rebuildProjected()
        return true
    }

    /// What his question row says while the words his tap/verified send submitted for `wakeStart` are not on their way
    /// (`held`; nil while sending). Updates only that exact local submission, never clearing newer active speech.
    public mutating func sendHeld(_ held: String?, wakeStart: Date, localKey: String? = nil) {
        guard
            let index = tracked.firstIndex(where: { ask in
                ask.wakes.contains { Self.isSame($0.start, wakeStart) }
            }),
            let eIdx = tracked[index].entries.firstIndex(where: { entry in
                entry.isTapOrVerified && entry.entryId == nil
                    && (localKey == nil || entry.localKey == localKey)
            })
        else { return }
        tracked[index].entries[eIdx].sendHeld = held
        rebuildProjected()
    }

    /// What carried his words stopped while the newest ask still listened.
    public mutating func interrupted(_ end: HeyLifeEnd) {
        guard let last = tracked.indices.last, var active = tracked[last].active, active.kind == .listening else {
            return
        }
        active.kind = .ended(end)
        active.level = nil
        active.activeSpeechEnd = nil
        tracked[last].active = active
        rebuildProjected()
    }

    /// The phone's uploads have failed `since` (`now`), sent only before `sentThrough`. A failure from before the newest
    /// wake counts from that wake: it may not have been retried since.
    public mutating func uploadsFailing(sentThrough: Date?, since: Date, now: Date) {
        guard let last = tracked.indices.last, let wake = tracked[last].wakes.last,
            now.timeIntervalSince(max(since, wake.start)) >= HeyLifeEnd.holds,
            var active = tracked[last].active, active.kind == .listening || active.kind == .transcribing,
            active.checkWait != .needsSend,
            (sentThrough ?? .distantPast) < tracked[last].joinsUntil
        else { return }
        active.kind = .ended(.uploadFailed)
        active.level = nil
        active.activeSpeechEnd = nil
        tracked[last].active = active
        rebuildProjected()
    }

    /// Life has been out of reach `since` (`now`), as last tried at `triedAt`: a try from before the newest wake says
    /// nothing of it, as his computer may be back.
    public mutating func outOfReach(reach: AskedAsk.Reach, since: Date, triedAt: Date, now: Date) {
        guard now.timeIntervalSince(since) >= HeyLifeEnd.holds,
            let wake = tracked.last?.wakes.last, triedAt >= wake.start
        else { return }
        let end: HeyLifeEnd =
            switch reach {
            case .offline: .offline
            case .unknownPhone: .unknownPhone
            case .computerNotAnswering, .here: .macNotAnswering
            }
        ended(end)
    }

    /// Time passed: a closed join gap ends "Listening" and stops accepting un-woken continuations, and speech waited
    /// for long enough (`TrackedAsk.waitsUntil`) waits for his tap when it has words to send, else ends in `noNews`.
    public mutating func advance(to now: Date) {
        var changed = false
        for index in tracked.indices {
            if !tracked[index].windowClosed, now >= tracked[index].joinsUntil {
                tracked[index].windowClosed = true
                changed = true
            }
            guard var active = tracked[index].active,
                active.kind == .listening || active.kind == .transcribing
            else { continue }
            if let until = tracked[index].waitsUntil, now >= until {
                tracked[index].stopWaiting()
                changed = true
            } else if now >= tracked[index].joinsUntil, active.kind == .listening {
                if active.isContinuation && active.preview == nil && !tracked[index].entries.isEmpty {
                    tracked[index].active = nil
                } else {
                    active.kind = .transcribing
                    active.level = nil
                    tracked[index].active = active
                }
                changed = true
            }
        }
        if changed { rebuildProjected() }
    }

    /// The next instant `advance` would change something, for the one wake-up its owner schedules.
    public var nextChange: Date? {
        tracked.flatMap { ask -> [Date] in
            var dates: [Date] = []
            if let active = ask.active, active.kind == .listening || active.kind == .transcribing {
                if let until = ask.waitsUntil { dates.append(until) }
                if active.kind == .listening || !ask.windowClosed { dates.append(ask.joinsUntil) }
            } else if !ask.windowClosed && ask.acceptsContinuation {
                dates.append(ask.joinsUntil)
            }
            return dates
        }.min()
    }

    private mutating func rebuildProjected() {
        asks = tracked.map { $0.projected() }
        for ask in asks where ask.isFinal {
            guard let wake = ask.wakes.first else { continue }
            let why =
                switch ask.phase {
                case .answered: "answered"
                case .entryEnded: "entry_ended"
                case .ended(let end): "\(end)"
                case .listening, .transcribing, .answering: "open"
                }
            noteEnding(of: wake, why: why)
        }
    }

    /// Forgets every ask: another Life is paired.
    public mutating func startOver() {
        for ask in tracked { noteEnding(of: ask, why: "unpaired") }
        tracked = []
        rebuildProjected()
    }

    /// An ask that goes with its wake still open: why it goes, or what already delayed it.
    private mutating func noteEnding(of ask: TrackedAsk, why: String) {
        guard let wake = ask.wakes.first else { return }
        if case .ended(let end)? = ask.active?.kind {
            noteEnding(of: wake, why: "\(end)")
        } else {
            noteEnding(of: wake, why: why)
        }
    }

    private mutating func noteEnding(of wake: SpokenAskState.Wake, why: String) {
        guard !endings.contains(where: { Self.isSame($0.wake.start, wake.start) }) else { return }
        endings = (endings + [HeyLifeWakeEnding(wake: wake, why: why)]).suffix(Self.kept * 8)
    }

    private func matchAskIndex(for entry: ThreadWireEntry) -> Int? {
        if let idx = tracked.firstIndex(where: { $0.entries.contains { $0.entryId == entry.id } }) {
            return idx
        }
        if let key = entry.askKey,
            let idx = tracked.firstIndex(where: { $0.entries.contains { $0.localKey == key } })
        {
            return idx
        }
        if let start = entry.wakeStart,
            let idx = tracked.firstIndex(where: { $0.wakes.contains { Self.isSame($0.start, start) } })
        {
            return idx
        }
        return nil
    }

    private func reconcile(_ entry: ThreadWireEntry, into ask: inout TrackedAsk) {
        let nextPhase = Self.phase(of: entry)
        let incomingCoverage: SpeechInterval? =
            if let start = entry.speechStart, let end = entry.speechEnd, end >= start {
                SpeechInterval(start: start, end: end)
            } else {
                nil
            }
        let entryWords = Self.words(entry.words)

        let matchedIndex: Int? =
            ask.entries.firstIndex(where: { $0.entryId == entry.id })
            ?? (entry.askKey.flatMap { key in ask.entries.firstIndex(where: { $0.localKey == key }) })
            ?? (incomingCoverage.flatMap { coverage in
                ask.entries.firstIndex { existing in
                    existing.entryId == nil && existing.isTapOrVerified
                        && (entry.askKey == nil || existing.localKey == nil || existing.localKey == entry.askKey)
                        && existing.coverage.map { local in
                            coverage.start <= local.end.addingTimeInterval(Self.matchTolerance)
                                && coverage.end >= local.start.addingTimeInterval(-Self.matchTolerance)
                        } == true
                }
            })

        if let eIdx = matchedIndex {
            ask.entries[eIdx].entryId = entry.id
            ask.entries[eIdx].sendHeld = nil
            if let entryWords { ask.entries[eIdx].words = entryWords }
            if let incomingCoverage { ask.entries[eIdx].coverage = incomingCoverage }
            if Self.rank(nextPhase) >= Self.rank(ask.entries[eIdx].phase) {
                ask.entries[eIdx].phase = nextPhase
            }
        } else {
            ask.entries.append(
                TrackedEntry(
                    entryId: entry.id, localKey: entry.askKey, wakeStart: entry.wakeStart, phase: nextPhase,
                    words: entryWords, coverage: incomingCoverage, isTapOrVerified: false, sendHeld: nil))
        }

        guard var active = ask.active else { return }

        // A server-recorded quiet entry for a wake already ended locally as `.spokenCancelled` replaces the local notice
        // cleanly without double-surfacing (even when the server entry carries no audio coverage).
        if case .ended(.spokenCancelled) = active.kind, case .entryEnded = nextPhase {
            ask.active = nil
            return
        }

        if case .entryEnded = nextPhase, ask.settleOnEndedEntry() { return }

        // Life started the request these words wait to be sent for: they go with it, whatever it says it covers.
        if active.checkWait == .needsSend, !active.isContinuation, Self.rank(nextPhase) > 0,
            let activeWake = active.wakeStart, entry.wakeStart.map({ Self.isSame($0, activeWake) }) == true,
            !ask.entries.contains(where: { $0.entryId == entry.id && $0.isRefusal }),
            !ask.wakes.contains(where: {
                $0.start > max(activeWake, ask.maxCoveredEnd ?? activeWake).addingTimeInterval(Self.matchTolerance)
            })
        {
            ask.active = nil
            return
        }

        guard let coverage = incomingCoverage else {
            // Missing coverage cannot clear newer speech, ranged preview snapshots, continuations, or extra wakes.
            let isBareInitialWake =
                !active.isContinuation && active.preview == nil && ask.wakes.count == 1
                && active.lastSpeechAt == nil && ask.entries.count == 1
            if isBareInitialWake {
                ask.active = nil
            }
            return
        }

        let tolerance = Self.matchTolerance
        let coveredEnd = ask.maxCoveredEnd ?? coverage.end
        let uncoveredWake = ask.wakes.first { $0.start > coveredEnd.addingTimeInterval(tolerance) }
        // If active speech started strictly after the covered end, retain it untouched.
        if active.startedAt > coveredEnd.addingTimeInterval(tolerance) {
            return
        }

        // Use actual speech evidence (loudness, speech end, uncovered wake, or words transcribed strictly after
        // `coveredEnd`), never trailing silence folded into a straddling preview snapshot's `audioEnd`.
        let speechEvidenceEnd = max(
            active.lastSpeechAt ?? .distantPast,
            active.activeSpeechEnd ?? .distantPast)
        let hasPostCoveragePreview =
            active.preview.map {
                $0.audioStart >= coveredEnd.addingTimeInterval(-tolerance)
                    && $0.audioEnd > coveredEnd.addingTimeInterval(tolerance)
            } ?? false
        let hasUncoveredTail =
            speechEvidenceEnd > coveredEnd.addingTimeInterval(tolerance)
            || hasPostCoveragePreview
            || uncoveredWake != nil

        if !hasUncoveredTail {
            ask.active = nil
            return
        }

        // Partial coverage: retain strictly newer preview words, or clear straddling preview and request re-hear.
        if let preview = active.preview {
            if preview.audioStart >= coveredEnd.addingTimeInterval(-tolerance) {
                // Strictly after covered interval: retain tentative words in place.
            } else if preview.audioEnd > coveredEnd.addingTimeInterval(tolerance) {
                // Straddling snapshot: drop duplicated prefix and re-hear only uncovered audio.
                active.preview = nil
                active.needsPreviewRehear = true
            } else {
                active.preview = nil
            }
        }
        active.wakeStart = uncoveredWake?.start
        active.startedAt = max(active.startedAt, uncoveredWake?.start ?? coveredEnd)
        active.uncoveredAfter = max(active.uncoveredAfter ?? .distantPast, coveredEnd)
        active.isContinuation = uncoveredWake == nil
        if let speechEnd = active.activeSpeechEnd, speechEnd <= coveredEnd.addingTimeInterval(tolerance) {
            active.activeSpeechEnd = nil
            active.checkWait = nil
        }
        // What is left has no words his tap can send: its recording is waited for again.
        if active.checkWait == .needsSend, active.preview == nil || active.isContinuation {
            active.checkWait = .recording
        }
        ask.active = active
    }

    /// How far along a phase is: before any entry, under way, then the entry's outcome.
    private static func rank(_ phase: SpokenAskState.Phase) -> Int {
        switch phase {
        case .listening, .transcribing, .ended: 0
        case .answering: 1
        case .answered, .entryEnded: 2
        }
    }

    private static func entryID(of phase: SpokenAskState.Phase) -> Int? {
        switch phase {
        case .answering(let id, _), .answered(let id, _), .entryEnded(let id, _, _): id
        case .listening, .transcribing, .ended: nil
        }
    }

    static func isSame(_ a: Date, _ b: Date) -> Bool { SpokenAskState.Wake.isSame(a, b) }

    /// What an entry says of its ask: answered, ended with its own line, or still under way with its latest step.
    static func phase(of entry: ThreadWireEntry) -> SpokenAskState.Phase {
        if let answer = words(entry.answer) {
            return .answered(entry: entry.id, firstLine: firstLine(answer))
        }
        if let error = words(entry.error) {
            return .entryEnded(entry: entry.id, line: error, canContinue: entry.canContinue == true)
        }
        let step = [entry.progress?.verb, entry.progress?.what].compactMap(words).joined(separator: " ")
        return .answering(entry: entry.id, step: words(step))
    }

    /// An answer's first line as he reads it, without Markdown's marks or a link's address, never code or a table: his
    /// computer sends the same (`firstLineOf`, `live-activities.ts`).
    static func firstLine(_ answer: String) -> String? {
        let parsed: AttributedString
        do { parsed = try AttributedString(markdown: answer) } catch {
            return words(answer.split(whereSeparator: \.isNewline).first.map(String.init))
        }
        for (block, range) in parsed.runs[\.presentationIntent] where block.map(isProse) ?? true {
            var line = ""
            for run in parsed[range].runs {
                if let mark = run.inlinePresentationIntent, !mark.isDisjoint(with: [.softBreak, .lineBreak]) { break }
                line += String(parsed[run.range].characters)
            }
            // A picture without a description is only this mark.
            if let said = words(line.replacing("\u{FFFC}", with: "")) { return said }
        }
        return nil
    }

    private static func isProse(_ block: PresentationIntent) -> Bool {
        block.components.allSatisfy { component in
            switch component.kind {
            case .codeBlock, .table, .tableHeaderRow, .tableRow, .tableCell, .thematicBreak: false
            default: true
            }
        }
    }

    /// The words, trimmed; nil when there are none.
    private static func words(_ text: String?) -> String? {
        let words = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return words.isEmpty ? nil : words
    }
}
