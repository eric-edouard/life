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

/// One call to `ask_main_session`: his words, or his Stop, or his reaction to one of Life's entries, or (none of them)
/// his presence on the screen.
public struct MainSessionRequest: Encodable, Sendable, Equatable {
    public struct Reaction: Encodable, Sendable, Equatable {
        public let entry: Int
        public let with: String
    }
    /// The version of Life's blocks this phone draws (`BLOCK_KINDS` in `AnswerBlocks.swift`).
    public var catalog: Int?
    /// The photos and files Life holds that go with his words, in his order.
    public var files: [File]?
    /// The matter his words are in the conversation of: told by code to its worker, no main session turn.
    public var matter: String?
    /// What changed on his phone since his last ask: only with his words.
    public var phoneChanges: [PhoneChange]?
    public var react: Reaction?
    public var screen: MainSessionScreen?
    public var stop: Bool?
    /// His words are what he tapped (a quick edit's label, a question's answer, an offer), so a redraft on them is `edit:tap`.
    public var tap: Bool?
    public var words: String?
    /// When he wrote his words (ISO): words written offline go later, and Life's prompt says both times.
    public var wroteAt: String?

    /// One file of `files`: Life's id, with the name and type it goes by in this ask.
    public struct File: Encodable, Sendable, Equatable {
        public let id, name, type: String
    }

    public static func ask(
        _ words: String, files: [ThreadFile] = [], screen: MainSessionScreen, tap: Bool = false, wroteAt: Date,
        phoneChanges: [PhoneChange] = [],
        matter: String? = nil
    ) -> Self {
        Self(
            catalog: LifeBlock.catalog,
            files: files.isEmpty ? nil : files.map { File(id: $0.id, name: $0.name, type: $0.type) }, matter: matter,
            phoneChanges: phoneChanges.isEmpty ? nil : phoneChanges,
            screen: screen,
            tap: tap ? true : nil, words: words, wroteAt: wroteAt.formatted(.iso8601))
    }
    public static let stop = Self(stop: true)
    public static func react(entry: Int, with: String) -> Self { Self(react: Reaction(entry: entry, with: with)) }
    public static let present = Self()
}

/// What the main session did on a turn, as its door recorded it (`MainSessionAct`, `records/main-session-wire.ts`).
public enum MainSessionAct: Equatable, Sendable {
    /// A correction, on a matter when it named one.
    case done(matter: String?)
    /// His word about an agent, or his words to it.
    case agent(name: String, told: String)
    /// A decision asked as his own.
    case decision(String)
    /// His complaint, received by the caretaker.
    case fix
    /// A setting Life changed on his words: the phone reads `read_settings` again on receipt.
    case setting

    init?(_ o: [String: Any]) {
        switch o["kind"] as? String {
        case "done": self = .done(matter: o["matter"] as? String)
        case "agent":
            guard let name = o["agent"] as? String, let told = o["told"] as? String else { return nil }
            self = .agent(name: name, told: told)
        case "decision": guard let decision = o["decision"] as? String else { return nil }; self = .decision(decision)
        case "fix": self = .fix
        case "setting": self = .setting
        default: return nil
        }
    }
}

/// A line the session streams before its answer. A `step` after words starts the answer again (it is the text after the
/// last tool call), so the blocks and words so far are dropped.
enum MainSessionLine: Equatable {
    /// Where his ask stands before anything thinks: Life has it, or it waits behind his last ask.
    case status(LiveAnswer.Stage)
    case thinking
    case step(verb: String, what: String)
    case words(String)
    /// A block Life checked: the words after it are a new stretch (the block itself shows in the settled answer).
    case block
    case reaction(String)

    init?(_ data: Data) {
        guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let kind = o["kind"] as? String
        else { return nil }
        switch kind {
        case "status":
            switch o["state"] as? String {
            case "received": self = .status(.received)
            case "queued": self = .status(.queued)
            default: return nil
            }
        case "thinking": self = .thinking
        case "step": self = .step(verb: o["verb"] as? String ?? "", what: o["what"] as? String ?? "")
        case "words": guard let text = o["text"] as? String else { return nil }; self = .words(text)
        case "reaction": guard let with = o["with"] as? String else { return nil }; self = .reaction(with)
        case "block": self = .block
        default: return nil
        }
    }
}

/// Why an ask failed, when the phone says it in its own words (`MainSessionAnswer`'s `code`): Life's desk is off, or
/// did not answer.
public enum MainSessionErrorCode: String, Codable, Sendable, UnknownTolerant {
    case deskOff = "desk_off", deskUnreachable = "desk_unreachable", unknown
}

/// The call's end: Life's thread entry and Markdown, or why it failed.
enum MainSessionResult: Equatable {
    case reply(entry: Int, text: String, refs: [String], reaction: String?, acts: [MainSessionAct])
    case error(what: String, entry: Int?, code: MainSessionErrorCode?)
    /// The server's replay of a key it has not answered yet: Life is still on it.
    case working

    init(_ text: String) {
        let o = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:]
        if o["kind"] == nil, o["entry"] is Int { self = .working; return }
        if o["kind"] as? String == "reply", let entry = o["entry"] as? Int {
            self = .reply(
                entry: entry, text: o["text"] as? String ?? "", refs: o["refs"] as? [String] ?? [],
                reaction: o["reaction"] as? String,
                acts: (o["acts"] as? [[String: Any]] ?? []).compactMap(MainSessionAct.init))
        } else {
            self = .error(
                what: o["what"] as? String ?? "Life did not say why.", entry: o["entry"] as? Int,
                code: (o["code"] as? String).map { MainSessionErrorCode(rawValue: $0) ?? .unknown })
        }
    }
}
