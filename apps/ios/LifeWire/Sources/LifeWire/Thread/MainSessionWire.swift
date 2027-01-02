import Foundation
import Wire

// The main session's wire (`records/main-session-wire.ts`): what the phone sends it and the lines and answer it gets back.

/// What is on his screen, as refs only: never text or pixels.
public struct MainSessionScreen: Codable, Sendable, Equatable {
    public var open: String?
    public var tab: String?
    /// The open item's title when he tells Life about it: Life reads "About <title>: " before his words as context, never his words.
    public var title: String?
    public var visible: [String]?

    public init(open: String? = nil, tab: String? = nil, title: String? = nil, visible: [String]? = nil) {
        (self.open, self.tab, self.title, self.visible) = (open, tab, title, visible)
    }
}

/// What changed on his phone since his last ask, from the server's closed lists (`PHONE_CHANGE_KEYS`,
/// `PHONE_CHANGE_VALUES`, `records/main-session-wire.ts`): a permission's state or a screen he opened. (His settings are
/// Life's own, `read_settings`.) The thread keeps one per key, the latest (`LifeThread.note`); it goes with his next
/// words, as data for Life's prompt, never his words.
public struct PhoneChange: Codable, Sendable, Equatable {
    public enum Key: String, Codable, Sendable {
        case location = "location", notifications = "notifications", microphone = "microphone"
        case bluetooth = "bluetooth", appleHealth = "apple_health"
        case opened = "opened"
    }
    public enum Value: String, Codable, Sendable {
        case allowed = "allowed", asked = "asked", notAsked = "not asked", half = "half", quiet = "quiet"
        case whileOpen = "while open", approximate = "approximate", off = "off"
        case settings = "settings", connection = "connection", diagnostics = "diagnostics", profile = "profile"
        case pendant = "pendant"
    }
    /// When, as an ISO instant.
    public let at: String
    public let key: Key
    public let value: Value

    public init(at: Date, key: Key, value: Value) {
        (self.at, self.key, self.value) = (at.formatted(.iso8601), key, value)
    }
}

/// His tap on a reminder, as the phone showed it (`ReminderAnswer`, `wire/main-session-wire.ts`): safe to send again, and a
/// late one changes no newer ring. A Later with no moment is an hour.
public struct ReminderAnswer: Codable, Sendable, Equatable {
    public enum Word: String, Codable, Sendable { case done, later, stop, undo }
    public let answer: Word
    /// The answer an Undo saw (Life never takes back a newer one), or when he said a Later.
    public let answeredAt: String?
    /// When a Later rings again (ISO).
    public let at: String?
    /// The time the ring was for, when this phone rang it by itself: Life may not have rung it yet.
    public let due: String?
    public let id: String
    public let revision: Int
    public let ring: Int

    public init(
        _ answer: Word, to reminder: ThreadWireEntry.Reminder, at: Date? = nil, due: Date? = nil, saidAt: Date = .now
    ) {
        self.at = at?.ISO8601Format()
        self.due = due?.formatted(.wire)
        // A Later says when he said it: kept on his phone, it reaches Life after its moment and still counts.
        answeredAt =
            switch answer {
            case .undo: reminder.answeredAt?.formatted(.wire)
            case .later where at != nil: saidAt.formatted(.wire)
            case .done, .later, .stop: nil
            }
        (self.answer, id, revision, ring) = (answer, reminder.id, reminder.revision, reminder.ring)
    }
}

/// What Life says back to his tap: whether it stands, and the reminder as it now is; none, it is gone.
public struct ReminderAnswered: Decodable, Sendable {
    public let done: Bool
    public let reminder: ThreadWireEntry.Reminder?
    public init(done: Bool, reminder: ThreadWireEntry.Reminder?) { (self.done, self.reminder) = (done, reminder) }
    public static func parsed(_ text: String) throws -> Self {
        try JSONDecoder.wire.decode(Self.self, from: Data(text.utf8))
    }
}

/// One call to `ask_life`: his words, or his Stop, or his reaction to one of Life's entries, or (none of them)
/// his presence on the screen; or that he opened the app on the thread.
public struct MainSessionRequest: Encodable, Sendable, Equatable {
    public struct Reaction: Encodable, Sendable, Equatable {
        public let entry: Int
        public let with: String
    }
    /// One handed work row to stop (`ask_life` with `stop: true` and `handed`).
    public struct HandedStop: Encodable, Sendable, Equatable {
        public let entry: Int
        public let kind: String
    }
    /// "That was me" on a refused wake: its entry, and the stretch of the recording he just heard.
    public struct ConfirmVoice: Encodable, Sendable, Equatable {
        public let entry: Int
        public let start, end: Double
    }
    /// Life's reply to stopping handed work (`{ done, outcome, why }`).
    public struct HandedStopResult: Decodable, Sendable, Equatable {
        public let done: Bool
        public let outcome: String?
        public let why: String?
    }
    /// How he entered his words in Ask Life's composer (omitted when unknown or from another surface).
    public enum Input: String, Codable, Sendable, Equatable {
        case typed, dictated
    }
    /// Only with a "Hey Life" wake's words: he explicitly tapped Send on the preview, so no intent screening is needed.
    public var byTap: Bool?
    /// Only with `stop: true` and `wakeStart`: why the wake was cancelled (`"spoken_cancelled"` surfaces a calm note).
    public var cancelReason: String?
    /// The version of Life's blocks this phone draws (`BLOCK_KINDS` in `AnswerBlocks.swift`).
    public var catalog: Int?
    /// That wake's request ended for good because he turned to something else: its message card waits for his Send.
    public var closed: Bool?
    /// His "That was me" on a refused wake, alone: Life learns the voice and runs the request in it, once.
    public var confirmVoice: ConfirmVoice?
    /// The interrupted ask his Continue takes up: his new words, never that ask sent again.
    public var continues: Int?
    /// The photos and files Life holds that go with his words, in his order.
    public var files: [File]?
    /// His tap in a notification on an answer to Life's question: nobody watches the chat, so its ending owes his phone
    /// a push, and a question that no longer waits refuses it.
    public var fromNotification: Bool?
    /// Only with `stop: true`: stops one handed work row by entry and kind.
    public var handed: HandedStop?
    /// How he entered his words in Ask Life's composer (`typed` or `dictated`).
    public var input: Input?
    /// Some kept words after his confirmed "Hey Life" greeting were not in a turn confirmed as his voice: its message card waits for his Send.
    public var isPartlyUnconfirmed: Bool?
    /// The matter his words are in the conversation of: told by code to its worker, no main session turn.
    public var matter: String?
    /// He opened the app on the thread, alone: Life may put its first message there.
    public var opened: Bool?
    /// What changed on his phone since his last ask: only with his words.
    public var phoneChanges: [PhoneChange]?
    public struct Press: Encodable, Sendable, Equatable {
        public struct Turn: Codable, Sendable, Equatable {
            public enum Speaker: String, Codable, Sendable { case owner, other, unsure }
            public let who: Speaker
            public let text: String

            public init(who: Speaker, text: String) { (self.who, self.text) = (who, text) }
        }

        public let id: String
        public let at: String
        /// Sent only when the pendant was confirmed paused at the press, with `turns: []`.
        public let isPaused: Bool?
        public let turns: [Turn]

        public init?(id: String, at: Date, turns: [Turn] = [], isPaused: Bool = false) {
            guard UUID(uuidString: id) != nil, (!isPaused || turns.isEmpty), turns.count <= 128,
                turns.reduce(0, { $0 + $1.text.utf16.count }) <= 8_000
            else { return nil }
            self.id = id
            self.at = MainSessionRequest.instant(at)
            self.isPaused = isPaused ? true : nil
            self.turns = turns
        }
    }

    public var press: Press?
    public static func press(_ press: Press, screen: MainSessionScreen) -> Self {
        Self(press: press, screen: screen)
    }

    public var react: Reaction?
    /// His tap on a reminder, alone.
    public var reminder: ReminderAnswer?
    /// This phone asking what to ring by itself, alone.
    public var ringing: PhoneRinging?
    public var screen: MainSessionScreen?
    /// Siri wrote the words down (`phone.siri`): his ask like any, its answer spoken.
    public var siri: Bool?
    public var stop: Bool?
    /// His words are what he tapped (a quick edit's label, an offer), so a redraft on them is `edit:tap`.
    public var tap: Bool?
    /// Captured audio start of a tapped or verified "Hey Life" ask (may precede `wakeStart` by pre-roll).
    public var speechStart: String?
    /// The "Hey Life" wake (its mark's start, ISO) whose live words these are: his tap on Send in its bubble.
    public var wakeStart: String?
    public var words: String?
    /// When he wrote his words (ISO): words written offline go later, and Life's prompt says both times.
    public var wroteAt: String?

    /// One file of `files`: Life's id, with the name and type it goes by in this ask.
    public struct File: Encodable, Sendable, Equatable {
        public let id, name, type: String
    }

    public static func ask(
        _ words: String, files: [ThreadFile] = [], screen: MainSessionScreen, tap: Bool = false,
        input: Input? = nil, wroteAt: Date,
        phoneChanges: [PhoneChange] = [],
        matter: String? = nil, continues: Int? = nil, wakeStart: Date? = nil, speechStart: Date? = nil,
        byTap: Bool = false, closed: Bool = false, isPartlyUnconfirmed: Bool = false, fromNotification: Bool = false
    ) -> Self {
        Self(
            byTap: wakeStart != nil && byTap ? true : nil,
            catalog: LifeBlock.catalog, closed: wakeStart != nil && closed ? true : nil, continues: continues,
            files: files.isEmpty ? nil : files.map { File(id: $0.id, name: $0.name, type: $0.type) },
            fromNotification: fromNotification ? true : nil,
            input: wakeStart == nil && !tap && !words.isEmpty ? input : nil,
            isPartlyUnconfirmed: wakeStart != nil && isPartlyUnconfirmed ? true : nil,
            matter: matter,
            phoneChanges: phoneChanges.isEmpty ? nil : phoneChanges,
            screen: screen,
            tap: tap ? true : nil,
            speechStart: wakeStart != nil ? speechStart.map(Self.instant) : nil,
            wakeStart: wakeStart.map(Self.instant), words: words.isEmpty ? nil : words,
            wroteAt: wakeStart != nil ? Self.instant(wroteAt) : wroteAt.formatted(.iso8601))
    }
    public static func siri(_ words: String) -> Self { Self(siri: true, words: words) }
    /// An instant to the millisecond, as Life keys a wake by it (`wakeStart`).
    static func instant(_ date: Date) -> String { date.formatted(.wire) }
    public static let stop = Self(stop: true)
    /// The Stop of a question's ask, whose key a later tap uses again: it ends only what he wrote up to `at`.
    public static func stop(at: Date) -> Self { Self(stop: true, wroteAt: instant(at)) }
    /// Stops one under-way handed work row by its thread entry and kind.
    public static func stopHanded(entry: Int, kind: ThreadWireEntry.Handed.Kind) -> Self {
        Self(handed: HandedStop(entry: entry, kind: kind.rawValue), stop: true)
    }

    /// Cancels an active "Hey Life" wake on the host so neither a racing verified send nor a later batch upload runs it.
    /// Carries the original cancellation instant (`at`) as `wroteAt` so offline retries never widen the cancelled span.
    /// With `speechStart`, only what he said from there to `at`, after the request he sent.
    public static func cancelWake(
        _ wakeStart: Date, at: Date, speechStart: Date? = nil, reason: String? = nil
    ) -> Self {
        Self(
            cancelReason: speechStart == nil ? reason : nil, stop: true,
            speechStart: speechStart.map(Self.instant), wakeStart: Self.instant(wakeStart),
            wroteAt: Self.instant(at))
    }
    public static func react(entry: Int, with: String) -> Self { Self(react: Reaction(entry: entry, with: with)) }
    public static func confirmVoice(entry: Int, start: Double, end: Double) -> Self {
        Self(confirmVoice: ConfirmVoice(entry: entry, start: start, end: end))
    }
    public static func reminder(_ answer: ReminderAnswer) -> Self { Self(reminder: answer) }
    public static func ringing(_ ringing: PhoneRinging) -> Self { Self(ringing: ringing) }
    public static let present = Self()
    public static let opened = Self(opened: true)
}

/// What the main session did on a turn, as its door recorded it (`MainSessionAct`, `records/main-session-wire.ts`).
public enum MainSessionAct: Equatable, Sendable {
    /// A confirmed change: `savedWords`, his words it kept; `what`, its writer's own line of it; `ref`, what it opens.
    case done(matter: String?, savedWords: String? = nil, what: String? = nil, ref: String? = nil)
    /// His word about an agent, or his words to it.
    case agent(name: String, told: String)
    /// A request asked as his own.
    case requestForOwner(String)
    /// A Life fix delegated from Ask Life.
    case fix
    /// A setting Life changed on his words: the phone reads `read_settings` again on receipt.
    case setting
    /// Life starts a live voice conversation on his explicit request in this turn.
    case liveVoice

    public init?(_ o: [String: Any]) {
        switch o["kind"] as? String {
        case "done":
            self = .done(
                matter: o["matter"] as? String, savedWords: o["savedWords"] as? String, what: o["what"] as? String,
                ref: o["ref"] as? String)
        case "agent":
            guard let name = o["agent"] as? String, let told = o["told"] as? String else { return nil }
            self = .agent(name: name, told: told)
        case "requestForOwner":
            guard let requestForOwner = o["requestForOwner"] as? String else { return nil };
            self = .requestForOwner(requestForOwner)
        case "fix": self = .fix
        case "setting": self = .setting
        case "liveVoice": self = .liveVoice
        default: return nil
        }
    }
}

/// Why an ask failed (`MainSessionAnswer`'s `code`): Life's agent service is off or did not answer, or the ask was
/// interrupted while Life worked on it (Continue takes it up, never the same words again; `blocked` holds Continue
/// during a known provider block with no alternative while still keeping the ask from raw resend).
public enum MainSessionErrorCode: String, Codable, Sendable, UnknownTolerant {
    case agentServiceOff = "agent_service_off", agentServiceUnreachable = "agent_service_unreachable"
    case interrupted, blocked, unknown
    /// His tap on a "Hey Life" bubble's Send for a wake Life already has an entry for (an earlier tap, or the spoken ask).
    case wakeAlreadyAsked = "wake_already_asked"
    /// His tap in a notification on an answer to a question of Life's that is no longer open.
    case questionClosed = "question_closed"
    /// A wake-word ask dismissed quietly by fast intent screening (spoken cancel or no request).
    case wakeDismissed = "wake_dismissed"
}

/// Fast intent and request-end reading returned by `read_hey_life_request_end`.
public struct HeyLifeRequestEndReply: Codable, Equatable, Sendable {
    public enum Intent: String, Codable, Equatable, Sendable, UnknownTolerant {
        case request
        case cancelled
        case noRequest = "no_request"
        case unknown
    }

    public let intent: Intent?
    public let last: Int?

    public init(intent: Intent? = nil, last: Int?) {
        self.intent = intent
        self.last = last
    }
}

/// Fixed next action for a classified Ask Life pre-prompt refusal (`FAILURE_ACTIONS`, `wire/main-session-wire.ts`).
public enum MainSessionFailureAction: String, Codable, Sendable, UnknownTolerant {
    case openAgentsSettings = "open_agents_settings"
    case openAIAccounts = "open_ai_accounts"
    /// No AI was ever set up for Ask Life. Never a pause, an outage or a sign-out.
    case setUpAI = "set_up_ai"
    case signInOnComputer = "sign_in_on_computer"
    case unknown
}

/// The call's end: Life's thread entry and Markdown, or why it failed.
