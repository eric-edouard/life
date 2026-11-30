import Foundation

// The main session's wire (`records/main-session-wire.ts`): what the phone sends it and the lines and answer it gets back.

/// What is on his screen, as refs only: never text or pixels.
public struct MainSessionScreen: Codable, Sendable, Equatable {
    public var open: String?
    public var tab: String?
    public var visible: [String]?

    public init(open: String? = nil, tab: String? = nil, visible: [String]? = nil) {
        (self.open, self.tab, self.visible) = (open, tab, visible)
    }
}

/// What changed on his phone since his last ask, from the server's closed lists (`PHONE_CHANGE_KEYS`,
/// `PHONE_CHANGE_VALUES`, `records/main-session-wire.ts`): a permission's state, a phone-only setting, a screen he
/// opened. The thread keeps one per key, the latest (`LifeThread.note`); it goes with his next words, as data for Life's
/// prompt, never his words.
public struct PhoneChange: Codable, Sendable, Equatable {
    public enum Key: String, Codable, Sendable {
        case location = "location", notifications = "notifications", microphone = "microphone"
        case bluetooth = "bluetooth", appleHealth = "apple_health"
        case threadLayout = "thread_layout", appearance = "appearance", faceIDBeforeSend = "face_id_before_send"
        case opened = "opened"
    }
    public enum Value: String, Codable, Sendable {
        case allowed = "allowed", asked = "asked", notAsked = "not asked", half = "half", quiet = "quiet"
        case whileOpen = "while open", approximate = "approximate", off = "off", on = "on"
        case threaded = "threaded", pager = "pager", mix = "mix", auto = "auto", dark = "dark", light = "light"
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

    public static func ask(
        _ words: String, screen: MainSessionScreen, tap: Bool = false, wroteAt: Date, phoneChanges: [PhoneChange] = []
    ) -> Self {
        Self(
            catalog: LifeBlock.catalog, phoneChanges: phoneChanges.isEmpty ? nil : phoneChanges, screen: screen,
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
    /// A card asked as his own.
    case card(String)
    /// His complaint, received by the caretaker.
    case fix

    init?(_ o: [String: Any]) {
        switch o["kind"] as? String {
        case "done": self = .done(matter: o["matter"] as? String)
        case "agent":
            guard let name = o["agent"] as? String, let told = o["told"] as? String else { return nil }
            self = .agent(name: name, told: told)
        case "card": guard let card = o["card"] as? String else { return nil }; self = .card(card)
        case "fix": self = .fix
        default: return nil
        }
    }
}

/// A line the session streams before its answer. A `step` after words starts the answer again (it is the text after the
/// last tool call), so the blocks and words so far are dropped.
enum MainSessionLine: Equatable {
    case thinking
    case step(verb: String, what: String)
    case words(String)
    case block(LifeBlock, key: String)
    case reaction(String)

    init?(_ data: Data) {
        guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let kind = o["kind"] as? String
        else { return nil }
        switch kind {
        case "thinking": self = .thinking
        case "step": self = .step(verb: o["verb"] as? String ?? "", what: o["what"] as? String ?? "")
        case "words": guard let text = o["text"] as? String else { return nil }; self = .words(text)
        case "reaction": guard let with = o["with"] as? String else { return nil }; self = .reaction(with)
        case "block":
            guard let type = o["type"] as? String, let body = o["block"],
                JSONSerialization.isValidJSONObject(body) || body is String,
                let json = try? JSONSerialization.data(withJSONObject: body),
                let block = LifeBlock(kind: type, json: json), let key = LifeBlock.key(kind: type, json: json)
            else { return nil }
            self = .block(block, key: key)
        default: return nil
        }
    }
}

/// The call's end: Life's thread entry and Markdown, or why it failed.
enum MainSessionResult: Equatable {
    case reply(entry: Int, text: String, refs: [String], reaction: String?, acts: [MainSessionAct])
    case error(what: String, entry: Int?)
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
            self = .error(what: o["what"] as? String ?? "Life did not say why.", entry: o["entry"] as? Int)
        }
    }
}
