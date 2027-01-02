import CryptoKit
import Foundation

/// One "Hey Life" ask as his phone follows it, from the wake to Life's answer or why none came. A plain value, so every
/// surface (the thread's bubble, the listening toast, later the Live Activity) draws the same thing from it through
/// `HeyLifePresentation`. `LifeThreadState`'s `SpokenAsks` is its one reducer.
public struct SpokenAskState: Codable, Hashable, Sendable, Identifiable {
    /// One wake mark this phone posted: when "Hey Life" began and when its detector fired. `start` is the key Life
    /// gives back on the ask's thread entry (`wakeStart`), so only that entry moves this ask on.
    public struct Wake: Codable, Hashable, Sendable {
        public var start: Date
        public var end: Date

        public init(start: Date, end: Date) {
            self.start = start
            self.end = end
        }

        /// How far apart two starts of one wake may sit: Life gives it back a moment off, through its own coding.
        public static let sameWithin: TimeInterval = 0.5
        public static func isSame(_ a: Date, _ b: Date) -> Bool { abs(a.timeIntervalSince(b)) <= sameWithin }
    }

    /// Where the ask is: the five states the owner named (21 Dec 2026), the last two split by who knows why it ended.
    public enum Phase: Codable, Hashable, Sendable {
        /// Life still joins more of his speech to this ask (until `joinsUntil`).
        case listening
        /// No more speech joins; his words are being written down and no entry is in Life yet.
        case transcribing
        /// His ask's entry is in Life with no answer yet, with its latest grounded step when it has one.
        case answering(entry: Int, step: String?)
        /// Life answered: the answer's first line.
        case answered(entry: Int, firstLine: String?)
        /// The entry ended without an answer: its own line, and whether Continue is offered.
        case entryEnded(entry: Int, line: String, canContinue: Bool)
        /// No answer will come of this wake, for a reason only the phone knows.
        case ended(HeyLifeEnd)
    }

    /// How long an ask waits with no entry for it, once its join window closed, before the phone says it heard nothing
    /// back (`noNews`).
    public static let noNewsAfter: TimeInterval = 180
    /// How long words on screen wait for the recording past his speech's end before they wait for his tap instead. Life
    /// heard 38 of 43 wakes' recordings within 31.5 s (2 Jan 2027); a later one still starts his request.
    public static let recordingWaitLimit: TimeInterval = 30
    /// How long "Life is answering" holds with no newer step before a surface with no clock of its own (a suspended
    /// app's Live Activity) stops claiming it: a step pushes it on again.
    public static let answeringStaleAfter: TimeInterval = 10 * 60
    /// The longest one ask listens past its first wake's start, however long the pendant keeps hearing sound or more
    /// wakes join it: noise never holds "Listening" open. The voice server counts the same (`askStart`).
    public static let longestListening: TimeInterval = 120

    public let id: UUID
    /// This ask's wakes, oldest first: a wake inside Life's join gap extends the ask instead of starting another.
    public var wakes: [Wake]
    public var phase: Phase
    /// Until when more speech joins this ask: Life's join gap (`askJoinGapMs`) past his last speech the phone heard,
    /// or past its last wake's end when the phone heard none since.
    public var joinsUntil: Date
    /// The pendant's live loudness while listening, 0 to 1, as the mark's bars draw it; nil when the phone has none.
    public var level: Double?
    /// The words he asked, once Life has them: the Mac pushes them with "Life is answering" (the owner's ruling of
    /// 21 Dec 2026), and its line shows them until a step replaces them.
    public var asked: String?
    /// His words so far, as the paired computer previews them while he speaks: shown only until Life's entry has his
    /// real words. Phone-local: never on a wire or in a push, so a state the Mac pushes (which has none) is merged
    /// with the phone's, never put in place of it, or his words would blank.
    public var words: String?
    /// The live words he sent by his tap on Send (`LifeThread.sendHeyLifeWords`), before Life's entry for them is
    /// read: every surface says "Life is answering" with them at once. Phone-local, like `words`.
    public var sent: String?
    /// What his question row says while his sent words are not on their way (waiting for a connection, failed,
    /// stopped): every surface says the same, never that Life is answering them. Nil while they are sending.
    public var sendHeld: String?
    /// What `transcribing` really waits on, as only this phone knows it; nil: his computer has his words and writes them
    /// down, which is also all a state it pushes can mean. Phone-local, like `words`.
    public var waitingOn: HeyLifeWait?
    /// Why his words wait for his tap, in his words, while `waitingOn` is `needsSend`. Phone-local, like `words`.
    public var waitLine: String?
    /// True when this state presents an active continuation speech interval after an earlier interval of the same wake
    /// was already submitted or entered. Phone-local (omitted from push payloads).
    public var isContinuation: Bool?
    /// Whether continued speech within `joinsUntil` is currently accepted (`false` after a refusal or final end; nil
    /// defaults to accepted while listening). Phone-local (omitted from push payloads).
    public var acceptsContinuation: Bool?
    /// Start instant of the active uncovered speech interval, if any. Phone-local (omitted from push payloads).
    public var activeStartedAt: Date?
    /// Wake start owning the active uncovered speech interval, if woken (nil for un-woken continuations).
    /// Phone-local (omitted from push payloads).
    public var activeWakeStart: Date?
    /// Capture start cutoff for live preview hearing (`uncoveredAfter` for a continuation, else first wake start).
    /// Phone-local (omitted from push payloads).
    public var previewSince: Date?
    /// True when a straddling preview snapshot was cleared while transcribing and uncovered audio should be re-heard
    /// once. Phone-local (omitted from push payloads).
    public var needsPreviewRehear: Bool?
    /// Latest covered or submitted audio end instant in this wake, so nothing re-cuts already-submitted audio.
    /// Phone-local (omitted from push payloads).
    public var speechCutoff: Date?

    /// From this live level on, the phone counts what the pendant hears as his speech: Life joins speech within its
    /// join gap of his last, so the window stays open while he talks. While an ask is heard, `HeyLifeVoice` puts a frame on the side
    /// of it that a voice check says; the loudness alone is a guess.
    public static let speechLevel: Double = 0.42

    public init(
        id: UUID? = nil, wakes: [Wake], phase: Phase = .listening, joinsUntil: Date, level: Double? = nil,
        asked: String? = nil, words: String? = nil
    ) {
        self.id = id ?? wakes.first.map { Self.id(wakeStart: $0.start) } ?? UUID()
        self.wakes = wakes
        self.phase = phase
        self.joinsUntil = joinsUntil
        self.level = level
        self.asked = asked
        self.words = words
    }

    /// One id per ask, the same from the phone and the Mac (`@life/push-relay/apns-request` `activityIdOf`): a UUID
    /// drawn from its first wake's start in whole milliseconds, so a pushed Live Activity and the phone's own are known
    /// as one.
    public static func id(wakeStart: Date) -> UUID {
        let ms = Int64((wakeStart.timeIntervalSince1970 * 1000).rounded(.down))
        var bytes = Array(SHA256.hash(data: Data("hey-life:\(ms)".utf8)).prefix(16))
        bytes[6] = 0x40 | (bytes[6] & 0x0F)
        bytes[8] = 0x80 | (bytes[8] & 0x3F)
        return UUID(
            uuid: (
                bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8], bytes[9],
                bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
            ))
    }

    /// Whether Life has no entry for it yet: the bubble stands in for the entry only then.
    public var isBeforeEntry: Bool {
        switch phase {
        case .listening, .transcribing: true
        case .answering, .answered, .entryEnded, .ended: false
        }
    }

    /// Whether the phone still keeps the level listener armed for this ask at `now`: stays armed
    /// through `joinsUntil` independently of `sent` and answer phase while continued speech is accepted, so follow-up
    /// speech after a verified send, tap, or early answer is heard and cut cleanly.
    public func isHearing(at now: Date) -> Bool {
        guard now < joinsUntil, acceptsContinuation != false else { return false }
        switch phase {
        case .listening, .transcribing, .answering, .answered: return true
        case .entryEnded: return acceptsContinuation == true
        case .ended: return false
        }
    }

    /// Whether his tap may send its live words now: words shown on the initial wake utterance, nothing sent, and no
    /// entry or end yet. Unanchored continuations go through the ordinary verified spoken path.
    public var canSend: Bool {
        sent == nil && isContinuation != true && words != nil && (phase == .listening || phase == .transcribing)
    }

    /// Whether his tap may stop listening and cancel this ask before Life has an entry for it.
    public var canCancel: Bool {
        sent == nil && (phase == .listening || phase == .transcribing)
    }

    /// Whether Life has an entry for it: that entry's own row then shows it in the thread.
    public var hasEntry: Bool { entry != nil }

    /// Life's entry for it, once it has one.
    public var entry: Int? {
        switch phase {
        case .answering(let entry, _), .answered(let entry, _), .entryEnded(let entry, _, _): entry
        case .listening, .transcribing, .ended: nil
        }
    }

    /// Whether nothing Life or the phone may still learn changes it: an answer, an ended entry, or a final end.
    public var isFinal: Bool {
        switch phase {
        case .answered, .entryEnded: true
        case .ended(let end): end.isFinal
        case .listening, .transcribing, .answering: false
        }
    }

    /// Whether the away-from-thread toast says it now: any state with no entry, an end only until that end was toasted
    /// once (`endToasted`, the ask whose end was), so leaving the thread again never repeats it.
    public func isToasted(endToasted: UUID?) -> Bool {
        if case .ended = phase { return id != endToasted }
        if waitingOn == .needsSend, id == endToasted { return false }
        return isBeforeEntry && sent == nil
    }

    /// When the Live Activity showing it goes even if nothing moves it on (a suspended app, a Mac that never says):
    /// `HeyLifeActivityStep.endStays` past when it turns stale, or past `now` for a delay.
    public func activityEndsAt(now: Date) -> Date {
        (staleAt(now: now) ?? now).addingTimeInterval(HeyLifeActivityStep.endStays)
    }

    /// Whether some of the words this ask joins may not have reached the Mac yet: the phone's uploads went through
    /// only before `sentThrough` (none yet: nil), short of this ask's join window.
    public func isUnsent(sentThrough: Date?) -> Bool { (sentThrough ?? .distantPast) < joinsUntil }

    /// When a surface with no clock of its own (the Live Activity's `staleDate`, set `now`) stops trusting it: before
    /// an entry the reducer's `noNews` bound, while answering `answeringStaleAfter` past the latest step heard. Nil for
    /// an outcome or an end.
    public func staleAt(now: Date) -> Date? {
        switch phase {
        case .listening, .transcribing: joinsUntil.addingTimeInterval(Self.noNewsAfter)
        case .answering: now.addingTimeInterval(Self.answeringStaleAfter)
        case .answered, .entryEnded, .ended: nil
        }
    }

    /// As a surface shows it once that bound passed with no news it heard of (ActivityKit's `isStale`): an ask with
    /// no entry ended in `noNews`; one answering says the phone heard nothing more, still opening its entry. Anything
    /// else shows as it is.
    public func shown(isStale: Bool) -> SpokenAskState {
        // His words waiting for his tap are as true late as they were on time.
        guard isStale, waitingOn != .needsSend || phase != .transcribing else { return self }
        var shown = self
        switch phase {
        case .listening, .transcribing: shown.phase = .ended(.noNews)
        case .answering(let entry, _):
            shown.phase = .entryEnded(entry: entry, line: HeyLifePresentation.line(.noNews), canContinue: false)
        case .answered, .entryEnded, .ended: return self
        }
        return shown
    }
}

/// What an ask that says no more of his speech is waiting on before it is written down.
public enum HeyLifeWait: String, Codable, Hashable, Sendable {
    /// The paired computer's voice check of this ask is in flight.
    case confirming
    case recording
    /// No check is in flight, and the pendant's audio has not reached the computer yet.
    case sending
    /// Nothing is waited for any more: his words stay, ready for his tap on Send (`SpokenAskState.waitLine` says why).
    case needsSend = "needs_send"
}

/// Why a wake ended with no answer, as only the phone can know it. An ended entry shows its own line instead
/// (`SpokenAskState.Phase.entryEnded`), so no copy of Life's reasons lives here. Phone-local: never on a wire.
public enum HeyLifeEnd: Codable, Hashable, Sendable, CaseIterable {
    case pendantDropped
    case liveLost
    case offline
    case macNotAnswering
    case unknownPhone
    case uploadFailed
    case transcriptionOff
    case wakeRefused
    case noNews
    case spokenCancelled

    /// How long a delay the phone sees (Life out of reach, uploads failing) must last before an ask
    /// says so: one failed read or fragment is not a delay.
    public static let holds: TimeInterval = 20

    /// Whether no answer can come of the wake any more. The others only delay it: his words reach Life once the
    /// pendant syncs or the phone is back online, so an entry may still move the ask on.
    public var isFinal: Bool {
        switch self {
        case .transcriptionOff, .wakeRefused, .noNews, .spokenCancelled: true
        case .pendantDropped, .liveLost, .offline, .macNotAnswering, .unknownPhone, .uploadFailed: false
        }
    }
}

/// How one wake ended on this phone, logged once a wake as `hey_life.ended`: a code and instants, never words.
public struct HeyLifeWakeEnding: Equatable, Sendable {
    public let wake: SpokenAskState.Wake
    public let why: String

    public init(wake: SpokenAskState.Wake, why: String) {
        self.wake = wake
        self.why = why
    }

    public func fields(at now: Date) -> [String: String] {
        [
            "start_ms": "\(Int64((wake.start.timeIntervalSince1970 * 1000).rounded()))",
            "end_ms": "\(Int64((wake.end.timeIntervalSince1970 * 1000).rounded()))",
            "sinceWakeS": String(format: "%.1f", now.timeIntervalSince(wake.end)),
            "why": why,
        ]
    }
}

/// What the Live Activity does with an ask's newest state (`SpokenAskState.activityStep`).
public enum HeyLifeActivityStep: Equatable, Sendable {
    /// Nothing worth an update: the same state, or only its level or window moved within `levelEvery` (new words
    /// always go, so the last ones heard are never held back).
    case skip
    case update
    /// Its last state, kept on the Lock Screen `stays` or until he swipes it away.
    case end(stays: TimeInterval)

    /// How long an answer stays on the Lock Screen, and a final end.
    public static let answerStays: TimeInterval = 5 * 60
    public static let endStays: TimeInterval = 15 * 60
    /// The least time between two updates of one phase that only its level or window moved: about the pendant's pace.
    public static let levelEvery: TimeInterval = 0.8
}

extension SpokenAskState {
    /// What the activity showing `last` (sent `lastAt`) does now with this state: a phase change always updates, a
    /// level at most every `levelEvery`; an answer or ended entry stays nonterminal while follow-up speech can still
    /// join (`isHearing(at: now)`) and ends once that window closes; a delay (`HeyLifeEnd.isFinal` false) only updates
    /// it, so a later entry still moves it on.
    public func activityStep(after last: SpokenAskState?, at lastAt: Date?, now: Date) -> HeyLifeActivityStep {
        let hearingNow = isHearing(at: now)
        let isFinalClosing: Bool =
            switch phase {
            case .answered, .entryEnded:
                !hearingNow && (lastAt.map { last?.isHearing(at: $0) == true } ?? false)
            default:
                false
            }
        if let last, !isFinalClosing {
            if last == self { return .skip }
            if last.phase == phase, last.waitingOn == waitingOn, last.waitLine == waitLine,
                last.words == words, last.sent == sent,
                last.sendHeld == sendHeld,
                last.isContinuation == isContinuation, last.acceptsContinuation == acceptsContinuation,
                let lastAt,
                now.timeIntervalSince(lastAt) < HeyLifeActivityStep.levelEvery
            {
                return .skip
            }
        }
        switch phase {
        case .listening, .transcribing, .answering: return .update
        case .answered: return hearingNow ? .update : .end(stays: HeyLifeActivityStep.answerStays)
        case .entryEnded: return hearingNow ? .update : .end(stays: HeyLifeActivityStep.endStays)
        case .ended(let end): return end.isFinal ? .end(stays: HeyLifeActivityStep.endStays) : .update
        }
    }
}

/// What every surface draws for a `SpokenAskState`: one exhaustive mapping, so a new state fails to compile until each
/// surface has its words.
public struct HeyLifePresentation: Hashable, Sendable {
    /// The one mark that carries the ask, by state; each surface draws its own.
    public enum Glyph: Hashable, Sendable {
        case listening, transcribing, answering, answered, ended
    }

    /// The one thing a tap on it does, beyond opening the thread.
    public enum Action: Hashable, Sendable {
        case openPendant
        case turnOnTranscription
        case continueAsk(entry: Int)
        case openAnswer(entry: Int)

        /// Its pill's word.
        public var label: String {
            switch self {
            case .openPendant: "Open pendant"
            case .turnOnTranscription: "Turn on"
            case .continueAsk: "Continue"
            case .openAnswer: "Open"
            }
        }
    }

    public let title: String
    public let subline: String?
    public let glyph: Glyph
    public let action: Action?
    /// The state in one word, where only one fits (the Dynamic Island's compact side).
    public let word: String
    /// The live level the mark's bars draw while listening; nil otherwise.
    public let level: Double?
    /// His words so far while no entry has them (listening, transcribing); nil otherwise.
    public let words: String?
    /// Where a tap on any surface opens Life (`life://open?screen=`, `LinkAction`): his ask's entry once Life has one,
    /// else the action's screen, else the thread.
    public let link: URL

    public init(_ state: SpokenAskState) {
        let entry: Int?
        switch state.phase {
        case .listening where state.sent != nil, .transcribing where state.sent != nil:
            // His tap sent the live words: Life has them, its entry not read yet; held (offline, failed, stopped),
            // every surface says what his row says.
            (title, subline, glyph, action, word) =
                if let held = state.sendHeld {
                    (held, state.sent.map { "“\($0)”" }, .transcribing, nil, "Waiting")
                } else {
                    ("Life is answering", state.sent.map { "“\($0)”" }, .answering, nil, "Answering")
                }
            entry = nil
        case .listening:
            (title, subline, glyph, action, word) = (
                "Listening…", nil, .listening, nil, "Listening"
            )
            entry = nil
        case .transcribing where state.waitingOn == .needsSend:
            (title, subline, glyph, action, word) = (
                state.waitLine ?? "Couldn’t confirm this automatically.", nil, .ended, nil, "Tap Send"
            )
            entry = nil
        case .transcribing:
            let (label, compact) =
                switch state.waitingOn {
                case .recording: ("Waiting for the recording…", "Waiting")
                case .confirming: ("Confirming it’s you…", "Confirming")
                case .sending: ("Sending it to your computer…", "Sending")
                case nil, .needsSend: ("Transcribing…", "Transcribing")
                }
            (title, subline, glyph, action, word) = (label, nil, .transcribing, nil, compact)
            entry = nil
        case .answering(let id, let step):
            (title, subline, glyph, action, word) = (
                "Life is answering", step ?? state.asked.map { "“\($0)”" }, .answering, nil, "Answering"
            )
            entry = id
        case .answered(let id, let firstLine):
            (title, subline, glyph, action, word) = (
                "Life answered you", firstLine, .answered, .openAnswer(entry: id), "Answered"
            )
            entry = id
        case .entryEnded(let id, let line, let canContinue):
            (title, subline, glyph, action, word) = (
                line, nil, .ended, canContinue ? .continueAsk(entry: id) : nil, "Ended"
            )
            entry = id
        case .ended(let end):
            (title, subline, glyph, action, word) = (Self.line(end), nil, .ended, Self.action(end), "Ended")
            entry = nil
        }
        level = glyph == .listening ? state.level : nil
        words = state.isBeforeEntry && state.sent == nil ? state.words : nil
        link = Self.link(entry: entry, action: action)
    }

    /// The owner's words for a wake just heard (21 Dec 2026): the notification's title, and the listening line.
    public static let heard = "Hey Life request heard"
    public static let listening = "Life is listening…"
    public static let spokenCancelledLine = "Hey Life was heard, but you cancelled it."
    public static let spokenNoRequestLine = "Hey Life was heard, with no request for Life."

    /// True when `line` is one of Life's calm wake-dismissal explanations (never styled or sounded as an error).
    public static func isCalmWakeDismissal(_ line: String) -> Bool {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed == spokenCancelledLine || trimmed == spokenNoRequestLine
    }

    static func link(entry: Int?, action: Action?) -> URL {
        let screen =
            switch (entry, action) {
            case (let entry?, _): "entry/\(entry)"
            case (nil, .openPendant?): "pendant"
            case (nil, .turnOnTranscription?): "settings/transcription"
            case (nil, .continueAsk(let entry)?), (nil, .openAnswer(let entry)?): "entry/\(entry)"
            case (nil, nil): "thread"
            }
        var components = URLComponents()
        components.scheme = "life"
        components.host = "open"
        components.queryItems = [URLQueryItem(name: "screen", value: screen)]
        return components.url ?? URL(filePath: "/")
    }

    /// What happened and what follows, in his words: no apology, no dashes.
    static func line(_ end: HeyLifeEnd) -> String {
        switch end {
        case .pendantDropped: "Your pendant disconnected while you were talking. Life will hear it once it syncs."
        case .liveLost: "Live listening stopped. Life will hear it once your pendant syncs."
        case .offline: "You’re offline. Life will hear this when you’re back."
        case .macNotAnswering: "Your computer isn’t answering. Life will hear this when it’s back."
        case .unknownPhone: "Your computer doesn’t know this phone. Open Life."
        case .uploadFailed: "This phone couldn’t send your words. It will try again."
        case .transcriptionOff: "Transcription is off, so Life can’t hear requests."
        case .wakeRefused: "Hey Life is off on your computer."
        case .noNews: "Life hasn’t heard back from your computer about this."
        case .spokenCancelled: spokenCancelledLine
        }
    }

    /// Why words still wait once `SpokenAskState.recordingWaitLimit` passed, from the code the voice check gave for not
    /// sending them (`hey_life.auto_send_skipped`).
    public static func recordingWaitLine(_ why: String?) -> String {
        switch why {
        case "not_his", "unsure_voice": "Couldn’t confirm your voice."
        case "short_greeting": "Request was too short to confirm."
        case "timeout", "request_failed": "Your computer didn’t answer in time."
        case "language": "Waiting for full transcription took too long."
        case "no_speech", "no_clean_sample", "words_outside_turns": "Couldn’t hear that clearly enough."
        case let why? where why.hasPrefix("packet_gap_"): "Some audio was dropped."
        default: "Your recording hasn’t arrived yet."
        }
    }

    static func action(_ end: HeyLifeEnd) -> Action? {
        switch end {
        case .pendantDropped: .openPendant
        case .transcriptionOff: .turnOnTranscription
        case .liveLost, .offline, .macNotAnswering, .unknownPhone, .uploadFailed, .wakeRefused, .noNews,
            .spokenCancelled:
            nil
        }
    }
}
