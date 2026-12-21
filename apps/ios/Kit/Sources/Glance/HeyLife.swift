import Foundation

/// One "Hey Life" ask as his phone follows it, from the wake to Life's answer or why none came. A plain value, so every
/// surface (the thread's bubble, the listening toast, later the Live Activity) draws the same thing from it through
/// `HeyLifePresentation`. `LifeThreadState`'s `HeyLifeAsks` is its one reducer.
public struct HeyLifeState: Codable, Hashable, Sendable, Identifiable {
    /// One wake mark this phone posted: when "Hey Life" began and when its detector fired. `start` is the key Life
    /// gives back on the ask's thread entry (`wakeStart`), so only that entry moves this ask on.
    public struct Wake: Codable, Hashable, Sendable {
        public var start: Date
        public var end: Date

        public init(start: Date, end: Date) {
            self.start = start
            self.end = end
        }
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

    public let id: UUID
    /// This ask's wakes, oldest first: a wake inside Life's join gap extends the ask instead of starting another.
    public var wakes: [Wake]
    public var phase: Phase
    /// Until when more speech joins this ask: Life's join gap (`askJoinGapMs`) past his last speech the phone heard,
    /// or past its last wake's end when the phone heard none since.
    public var joinsUntil: Date
    /// The pendant's live loudness while listening, 0 to 1, as the mark's bars draw it; nil when the phone has none.
    public var level: Double?

    /// From this live level on, the phone counts what the pendant hears as his speech: Life joins speech within its
    /// join gap of his last, so the window stays open while he talks. A guess from loudness alone (no voice check).
    public static let speechLevel: Double = 0.3

    public init(
        id: UUID = UUID(), wakes: [Wake], phase: Phase = .listening, joinsUntil: Date, level: Double? = nil
    ) {
        self.id = id
        self.wakes = wakes
        self.phase = phase
        self.joinsUntil = joinsUntil
        self.level = level
    }

    /// Whether Life has no entry for it yet: the bubble stands in for the entry only then.
    public var isBeforeEntry: Bool {
        switch phase {
        case .listening, .transcribing: true
        case .answering, .answered, .entryEnded, .ended: false
        }
    }

    /// Whether Life has an entry for it: that entry's own row then shows it in the thread.
    public var hasEntry: Bool {
        switch phase {
        case .answering, .answered, .entryEnded: true
        case .listening, .transcribing, .ended: false
        }
    }

    /// When a surface with no clock of its own (the Live Activity's `staleDate`) should say no news came: the same
    /// bound as the reducer's `noNews`. Nil once it has news or an end.
    public var staleAt: Date? { isBeforeEntry ? joinsUntil.addingTimeInterval(Self.noNewsAfter) : nil }

    /// As a surface shows it once that bound passed with no news it heard of (ActivityKit's `isStale`): ended in
    /// `noNews`. A state with news or an end shows as it is.
    public func shown(isStale: Bool) -> HeyLifeState {
        guard isStale, isBeforeEntry else { return self }
        var shown = self
        shown.phase = .ended(.noNews)
        return shown
    }
}

/// Why a wake ended with no answer, as only the phone can know it. An ended entry shows its own line instead
/// (`HeyLifeState.Phase.entryEnded`), so no copy of Life's reasons lives here. Phone-local: never on a wire.
public enum HeyLifeEnd: Codable, Hashable, Sendable, CaseIterable {
    case pendantDropped
    case liveLost
    case offline
    case macNotAnswering
    case macAsleep
    case uploadFailed
    case transcriptionOff
    case wakeRefused
    case noNews
}

/// What every surface draws for a `HeyLifeState`: one exhaustive mapping, so a new state fails to compile until each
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
    /// Where a tap on any surface opens Life (`life://open?screen=`, `LinkAction`): his ask's entry once Life has one,
    /// else the action's screen, else the thread.
    public let link: URL

    public init(_ state: HeyLifeState) {
        let entry: Int?
        switch state.phase {
        case .listening:
            (title, subline, glyph, action, word) = (
                Self.listening, "You can keep talking.", .listening, nil, "Listening"
            )
            entry = nil
        case .transcribing:
            (title, subline, glyph, action, word) = ("Transcribing…", nil, .transcribing, nil, "Transcribing")
            entry = nil
        case .answering(let id, let step):
            (title, subline, glyph, action, word) = ("Life is answering", step, .answering, nil, "Answering")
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
        link = Self.link(entry: entry, action: action)
    }

    /// The owner's words for a wake just heard (21 Dec 2026): the notification's title, and the listening line.
    public static let heard = "Hey Life request heard"
    public static let listening = "Life is listening…"

    static func link(entry: Int?, action: Action?) -> URL {
        let screen =
            switch (entry, action) {
            case (let entry?, _): "entry/\(entry)"
            case (nil, .openPendant?): "pendant"
            case (nil, .turnOnTranscription?): "settings/transcription"
            case (nil, .continueAsk(let entry)?), (nil, .openAnswer(let entry)?): "entry/\(entry)"
            case (nil, nil): "thread"
            }
        return URL(string: "life://open?screen=\(screen)")!
    }

    /// What happened and what follows, in his words: no apology, no dashes.
    static func line(_ end: HeyLifeEnd) -> String {
        switch end {
        case .pendantDropped: "Your pendant disconnected while you were talking. Life will hear it once it syncs."
        case .liveLost: "Live listening stopped. Life will hear it once your pendant syncs."
        case .offline: "You’re offline. Life will hear this when you’re back."
        case .macNotAnswering: "Your computer isn’t answering. Life will hear this when it’s back."
        case .macAsleep: "Your computer is asleep. Life will hear this when it wakes."
        case .uploadFailed: "This phone couldn’t send your words. It will try again."
        case .transcriptionOff: "Transcription is off, so Life can’t hear requests."
        case .wakeRefused: "Hey Life is off on your computer."
        case .noNews: "Life hasn’t heard back from your computer about this."
        }
    }

    static func action(_ end: HeyLifeEnd) -> Action? {
        switch end {
        case .pendantDropped: .openPendant
        case .transcriptionOff: .turnOnTranscription
        case .liveLost, .offline, .macNotAnswering, .macAsleep, .uploadFailed, .wakeRefused, .noNews: nil
        }
    }
}
