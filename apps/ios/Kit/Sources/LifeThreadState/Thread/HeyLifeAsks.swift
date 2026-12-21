import Foundation
import Glance
import LifeWire

/// The one reducer of his "Hey Life" asks (`HeyLifeState`): pure, every input an event with its own time, so a replay
/// of the same events always lands in the same state.
///
/// - A state moves only on its own wake's events: an entry moves an ask only when its `wakeStart` is one of the ask's
///   wakes (an older entry landing after a newer wake leaves the newer wake as it is; audit F3).
/// - No timer claims "Listening": only a wake does, and the join gap ends it (`advance`).
/// - Every wake ends in an entry's outcome or an end reason; with no news at all, `noNews` once
///   `HeyLifeState.noNewsAfter` passed after its join window closed (a long monologue is not news missed).
/// - An entry only moves an ask forward: under way, then answered or ended; a stale read never takes one back.
public struct HeyLifeAsks: Equatable, Sendable {
    /// How far a returned wake start may sit from the one posted: the server keeps it to the millisecond.
    static let matchTolerance: TimeInterval = 0.5
    /// How many asks it keeps: the newest is the one shown.
    static let kept = 8

    private struct ActiveSpeechEnd: Equatable, Sendable {
        var ask: UUID
        var at: Date
    }

    /// His asks, oldest first.
    public private(set) var asks: [HeyLifeState] = []
    private var activeSpeechEnd: ActiveSpeechEnd?

    public init(asks: [HeyLifeState] = []) { self.asks = asks }

    /// The ask every surface shows: the newest.
    public var shown: HeyLifeState? { asks.last }

    /// A wake this phone posted. Inside the newest ask's join gap (Life would join that speech) it extends that ask,
    /// unless his tap already sent it (that ask is done); otherwise it starts a new one, with its own bubble.
    public mutating func heard(_ wake: HeyLifeState.Wake, joinGap: TimeInterval) {
        let joinsUntil = wake.end.addingTimeInterval(joinGap)
        if var last = asks.last, last.isBeforeEntry, last.sent == nil, wake.start <= last.joinsUntil {
            if !last.wakes.contains(where: { Self.isSame($0.start, wake.start) }) { last.wakes.append(wake) }
            last.joinsUntil = min(max(last.joinsUntil, joinsUntil), last.listensUntilAtMost)
            last.phase = .listening
            asks[asks.count - 1] = last
            activeSpeechEnd = nil
            return
        }
        guard !asks.contains(where: { $0.wakes.contains { Self.isSame($0.start, wake.start) } }) else { return }
        asks.append(HeyLifeState(wakes: [wake], joinsUntil: joinsUntil))
        asks = Array(asks.suffix(Self.kept))
        activeSpeechEnd = nil
    }

    /// Life's entries as read: each moves only the ask holding its wake start, and only forward. Any entry beats
    /// what the phone guessed (an entry's outcome beats a phone-local end); an answered or ended entry is never taken
    /// back to under way by an older copy of it (a cached push, a stale page).
    public mutating func received(_ entries: [ThreadWireEntry]) {
        for entry in entries {
            guard let start = entry.wakeStart,
                let index = asks.firstIndex(where: { $0.wakes.contains { Self.isSame($0.start, start) } })
            else { continue }
            let next = Self.phase(of: entry)
            if Self.rank(next) >= Self.rank(asks[index].phase) {
                asks[index].phase = next
                if next != .transcribing, activeSpeechEnd?.ask == asks[index].id { activeSpeechEnd = nil }
            }
        }
    }

    /// Life refused his tap on the wake that started at `wakeStart` because entry `entry` already has it (its spoken
    /// ask, or an earlier tap): the ask follows that entry, as its reads will say, so the Live Activity does too.
    public mutating func answering(entry: Int, wakeStart: Date) {
        guard let index = asks.lastIndex(where: { $0.wakes.contains { Self.isSame($0.start, wakeStart) } }),
            Self.rank(asks[index].phase) < Self.rank(.answering(entry: entry, step: nil))
        else { return }
        asks[index].phase = .answering(entry: entry, step: nil)
        if activeSpeechEnd?.ask == asks[index].id { activeSpeechEnd = nil }
    }

    /// How far along a phase is: before any entry, under way, then the entry's outcome.
    private static func rank(_ phase: HeyLifeState.Phase) -> Int {
        switch phase {
        case .listening, .transcribing, .ended: 0
        case .answering: 1
        case .answered, .entryEnded: 2
        }
    }

    /// The phone knows this wake's ask will get no answer now (`wakeStart`), or, without one, the ask still waiting
    /// on its entry. An ask Life already has an entry for keeps that entry's state.
    public mutating func ended(_ end: HeyLifeEnd, wakeStart: Date? = nil) {
        let index =
            wakeStart.map { start in asks.lastIndex { $0.wakes.contains { Self.isSame($0.start, start) } } }
            ?? asks.indices.last
        guard let index, asks[index].isBeforeEntry else { return }
        asks[index].phase = .ended(end)
        if activeSpeechEnd?.ask == asks[index].id { activeSpeechEnd = nil }
    }

    /// The pendant's live level at `at` (0 to 1), heard while the newest ask listens: the mark draws it, and from
    /// `HeyLifeState.speechLevel` on it counts as his speech, which keeps Life's join window open `joinGap` past it,
    /// never past `HeyLifeState.listensUntilAtMost`.
    ///
    /// Re-armed: an ask "Transcribing" because his speech ended (`speechEnded`), with no entry yet and Life's join window
    /// still open, listens again when he speaks on, so its next end cuts and posts again.
    public mutating func heard(level: Double, at: Date, joinGap: TimeInterval) {
        // A tapped ask is done: his tap sent it, so no sound re-arms it.
        guard var last = asks.last, last.sent == nil, at < last.joinsUntil else { return }
        let isSpeech = level >= HeyLifeState.speechLevel
        switch last.phase {
        case .listening: break
        case .transcribing where isSpeech:
            last.phase = .listening
            if activeSpeechEnd?.ask == last.id { activeSpeechEnd = nil }
        default: return
        }
        last.level = min(max(level, 0), 1)
        if isSpeech {
            last.joinsUntil = min(max(last.joinsUntil, at.addingTimeInterval(joinGap)), last.listensUntilAtMost)
        }
        asks[asks.count - 1] = last
    }

    /// The phone heard his speech end after the wake at `wakeStart` (`HeyLifeSpeechEnd`): if that ask still listens, it
    /// says "Transcribing" at once, not once Life's join gap closes (21 Dec 2026: "Listening" held 10 s after he
    /// stopped). Its join window stays as it is: speech within it still joins the ask on Life's side.
    public mutating func speechEnded(wakeStart: Date, at end: Date? = nil) {
        guard let index = asks.lastIndex(where: { $0.wakes.contains { Self.isSame($0.start, wakeStart) } }),
            asks[index].phase == .listening
        else { return }
        asks[index].phase = .transcribing
        activeSpeechEnd = end.map { ActiveSpeechEnd(ask: asks[index].id, at: $0) }
    }

    /// His words so far in the ask `ask`, as the paired computer previewed them: kept only while it has no entry or
    /// end (the entry then shows his real words). Empty words change nothing.
    public mutating func heard(words: String, ask: UUID) {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, let index = asks.firstIndex(where: { $0.id == ask }),
            asks[index].phase == .listening || asks[index].phase == .transcribing, asks[index].sent == nil
        else { return }
        asks[index].words = words
    }

    /// His tap sent the ask `ask` as `words` (`HeyLifeState.canSend`, which requires shown live words): they show and
    /// stop changing, and every surface says "Life is answering" until its entry, read by its wake start, moves it on.
    public mutating func sent(ask: UUID, words: String) {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, let index = asks.firstIndex(where: { $0.id == ask }), asks[index].canSend else { return }
        asks[index].sent = words
        asks[index].words = words
        asks[index].level = nil
        if activeSpeechEnd?.ask == ask { activeSpeechEnd = nil }
    }

    /// The paired computer verified `words` as his at `speechEnd`: allowed even before live preview words arrive,
    /// only while `ask` still waits on that exact active speech end with nothing sent yet.
    @discardableResult public mutating func sentVerified(ask: UUID, words: String, speechEnd: Date) -> Bool {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty,
            let index = asks.firstIndex(where: { $0.id == ask }),
            asks[index].phase == .transcribing,
            asks[index].sent == nil,
            activeSpeechEnd == ActiveSpeechEnd(ask: ask, at: speechEnd)
        else { return false }
        asks[index].sent = words
        asks[index].words = words
        asks[index].level = nil
        activeSpeechEnd = nil
        return true
    }

    /// What his question row says while the words his tap sent for the wake that started at `wakeStart` are not on
    /// their way (`held`; nil while they send): they show it, never Life answering. Only an ask his tap sent, before
    /// its entry.
    public mutating func sendHeld(_ held: String?, wakeStart: Date) {
        guard
            let index = asks.firstIndex(where: { ask in
                ask.sent != nil && ask.isBeforeEntry && ask.wakes.contains { Self.isSame($0.start, wakeStart) }
            })
        else { return }
        asks[index].sendHeld = held
    }

    /// What carried his words stopped while the newest ask still listened (the pendant's link, live listening): what
    /// he said after it reaches Life only once the pendant syncs. Once listening is over his words are already on
    /// the phone, so a later stop changes nothing.
    public mutating func interrupted(_ end: HeyLifeEnd) {
        guard let last = asks.indices.last, asks[last].phase == .listening else { return }
        asks[last].phase = .ended(end)
        if activeSpeechEnd?.ask == asks[last].id { activeSpeechEnd = nil }
    }

    /// The phone's uploads have failed `since` (`now`), sent only before `sentThrough`: once that lasted
    /// `HeyLifeEnd.holds`, the newest ask with no entry ends in `uploadFailed` when some of its words are among those
    /// not sent (`HeyLifeState.isUnsent`). One failed fragment is not enough.
    public mutating func uploadsFailing(sentThrough: Date?, since: Date, now: Date) {
        guard now.timeIntervalSince(since) >= HeyLifeEnd.holds, let last = asks.indices.last,
            asks[last].isBeforeEntry, asks[last].isUnsent(sentThrough: sentThrough)
        else { return }
        asks[last].phase = .ended(.uploadFailed)
        if activeSpeechEnd?.ask == asks[last].id { activeSpeechEnd = nil }
    }

    /// Life has been out of reach `since` (`now`): once that lasted `HeyLifeEnd.holds`, the newest ask with no entry
    /// ends offline or with the Mac not answering. One failed read is not enough.
    public mutating func outOfReach(isOffline: Bool, since: Date, now: Date) {
        guard now.timeIntervalSince(since) >= HeyLifeEnd.holds else { return }
        ended(isOffline ? .offline : .macNotAnswering)
    }

    /// Time passed: a closed join gap ends "Listening", and an ask with no news `HeyLifeState.noNewsAfter` past its
    /// join window ends in `noNews`.
    public mutating func advance(to now: Date) {
        for index in asks.indices where asks[index].isBeforeEntry {
            if now >= asks[index].joinsUntil.addingTimeInterval(HeyLifeState.noNewsAfter) {
                asks[index].phase = .ended(.noNews)
                if activeSpeechEnd?.ask == asks[index].id { activeSpeechEnd = nil }
            } else if now >= asks[index].joinsUntil {
                asks[index].phase = .transcribing
            }
        }
    }

    /// The next instant `advance` would change something, for the one wake-up its owner schedules.
    public var nextChange: Date? {
        asks.flatMap { ask -> [Date] in
            guard ask.isBeforeEntry else { return [] }
            let noNews = ask.joinsUntil.addingTimeInterval(HeyLifeState.noNewsAfter)
            return ask.phase == .listening ? [ask.joinsUntil, noNews] : [noNews]
        }.min()
    }

    static func isSame(_ a: Date, _ b: Date) -> Bool { abs(a.timeIntervalSince(b)) <= matchTolerance }

    /// What an entry says of its ask: answered, ended with its own line, or still under way with its latest step.
    static func phase(of entry: ThreadWireEntry) -> HeyLifeState.Phase {
        if let answer = words(entry.answer) {
            let first = words(answer.split(whereSeparator: \.isNewline).first.map(String.init))
            return .answered(entry: entry.id, firstLine: first)
        }
        if let error = words(entry.error) {
            return .entryEnded(entry: entry.id, line: error, canContinue: entry.canContinue == true)
        }
        let step = [entry.progress?.verb, entry.progress?.what].compactMap(words).joined(separator: " ")
        return .answering(entry: entry.id, step: words(step))
    }

    /// The words, trimmed; nil when there are none.
    private static func words(_ text: String?) -> String? {
        let words = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return words.isEmpty ? nil : words
    }
}
