import Foundation
import Wire

// The thread's asks as `read_thread` gives them (`host/life-thread.ts`). Life works out each one's state; the phone
// stores none and adds only `queued`, the answer it holds for when Life is back.

/// An ask in the thread: an open card, or one closed (answered, sent, withdrawn) that his Undo may still reach.
public struct ThreadAsk: Decodable, Sendable, Equatable, Identifiable {
    public enum State: String, UnknownTolerant, Sendable {
        case needsYou = "needs_you"
        case later
        case underWay = "under_way"
        case waitingOnSomeone = "waiting_on_someone"
        case settled
        case outdated
        case unknown
    }

    /// A closed card: what it was, and what his Undo does.
    public struct Closed: Decodable, Sendable, Equatable {
        public struct Undo: Decodable, Sendable, Equatable {
            /// What the other side will see when it deletes a sent message, else nil.
            public let line: String?
        }
        public struct Withdrawn: Decodable, Sendable, Equatable {
            public let why: String?
            public let replacedBy: String?
        }
        /// That it was sent, and when.
        public struct Sent: Decodable, Sendable, Equatable {
            public let at: Date?
        }
        /// His answer: what he picked, his words and when.
        public struct Answer: Decodable, Sendable, Equatable {
            public let at: Date?
            public let note: String?
            public let options: [String]
        }
        /// "How am I doing?" on a closed card: his mark so far (nil: none yet). Absent when Life did not ask.
        public struct Rate: Decodable, Sendable, Equatable {
            public let mark: RatingMark?
        }
        public let title: String?
        public let ask: String?
        public let question: String?
        /// What raised it, as he saw it when he tapped (nil once a deletion reached its words).
        public let context: String?
        /// The card's options as offered (with their icon, so a Drop reads Dropped once the card itself is gone).
        public let options: [Decision.Option]?
        public let answer: Answer?
        public let rate: Rate?
        public let sent: Sent?
        public let undo: Undo?
        public let withdrawn: Withdrawn?
    }

    public let ref: String
    public let at: Date?
    public private(set) var state: State
    /// Until when his Later holds it.
    public let later: Date?
    /// The open card, while it can be answered.
    public let decision: Decision?
    /// Raw `pushId` preserved when an open decision failed to decode on this build, so notification cleanup never
    /// removes a delivered notification for an open decision it couldn't decode.
    public let rawPushId: String?
    public private(set) var closed: Closed?
    /// A closed card as he was asked it (its draft, context, options), so its page keeps the card's shape; nil on an
    /// open one, or from a Life before 7 Dec 2026.
    public let asked: Decision?

    public var id: String { ref }

    private enum CodingKeys: String, CodingKey { case ref, at, state, later, decision, isOpen }
    private struct PushIDOnly: Decodable { let pushId: String? }

    /// A notification's open card, until the next whole thread read.
    public init(decision: Decision) {
        (ref, at, state, later, self.decision, rawPushId, closed, asked) = (
            decision.ref, decision.at, .needsYou, nil, decision, decision.pushId, nil, nil
        )
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ref = try c.decode(String.self, forKey: .ref)
        at = try? c.decodeIfPresent(Date.self, forKey: .at)
        state = (try? c.decode(State.self, forKey: .state)) ?? .unknown
        later = try? c.decodeIfPresent(Date.self, forKey: .later)
        // A missing `isOpen` reads as open, so an ask is never dropped.
        let isOpen = try c.decodeIfPresent(Bool.self, forKey: .isOpen) ?? true
        let decodedDecision = isOpen ? try? c.decodeIfPresent(Decision.self, forKey: .decision) : nil
        decision = decodedDecision
        if let id = decodedDecision?.pushId {
            rawPushId = id
        } else if isOpen {
            rawPushId = (try? c.decodeIfPresent(PushIDOnly.self, forKey: .decision))?.pushId
        } else {
            rawPushId = nil
        }
        closed = isOpen ? nil : try? c.decodeIfPresent(Closed.self, forKey: .decision)
        asked = isOpen ? nil : try? c.decodeIfPresent(Decision.self, forKey: .decision)
    }

    /// The words of the ask: the card's title, open or closed.
    public var title: String { decision?.title ?? closed?.title ?? "" }
    public var question: String { decision?.question ?? closed?.question ?? "" }
    /// Whether he can answer it now.
    public var isAnswerable: Bool { state == .needsYou && decision != nil }
    /// The card's push ID while still open (`needs_you`), preserved even if this build could not decode its `Decision`.
    public var openPushId: String? { state == .needsYou ? (decision?.pushId ?? rawPushId) : nil }
    /// This ask as he left it once his answer (`request`, at `at`) went through: settled, in place, with what he
    /// picked and when, until Life's read says otherwise.
    public func answered(_ request: AnswerRequest, at: Date) -> Self {
        var ask = self
        ask.state = .settled
        ask.closed =
            closed
            ?? Closed(
                title: title, ask: nil, question: question, context: decision?.context, options: decision?.options,
                answer: .init(at: at, note: request.note, options: request.options),
                rate: nil,
                sent: decision?.options.contains { $0.outgoing == true && request.options.contains($0.id) } == true
                    ? Closed.Sent(at: at) : nil,
                undo: nil, withdrawn: nil)
        return ask
    }
    /// The newest card standing in for `ref`: each hand-edit's or redraft's `replacedBy`, followed while `ask` knows it.
    public static func latestRef(from ref: String, ask: (String) -> ThreadAsk?) -> String {
        var (current, seen) = (ref, Set([ref]))
        while let next = ask(current)?.closed?.withdrawn?.replacedBy, seen.insert(next).inserted, ask(next) != nil {
            current = next
        }
        return current
    }

    /// What his Undo does, when it has one.
    public var undoLine: String? { closed?.undo.map { $0.line ?? "" } }

    /// How its row's mark reads (`ChatLinkRow`): queued while his answer waits for Life; a tick once settled; a clock
    /// while put off to later; a plain dot when it needs him (no colour: it told him nothing, his word of 6 Dec 2026).
    public func marker(isQueued: Bool) -> AskMarker {
        if isQueued { return .queued }
        switch state {
        case .settled: return .settled
        case .underWay: return .underWay
        case .later: return .later
        case .outdated, .waitingOnSomeone: return .muted
        case .needsYou, .unknown: return .bullet
        }
    }
}

/// The mark before an ask's row (`ThreadAsk.marker`).
public enum AskMarker: Sendable, Equatable {
    case bullet, settled, underWay, muted
    /// His answer, taken while Life is out of reach: drawn as muted, said as queued.
    case queued
    /// Put off to later: settled's variant, muted with a clock and never struck through.
    case later
}

/// An entry of the thread as Life keeps it (`read_thread`'s `entry` items): his words and Life's answer, or a late reply of an
/// agent (no words of his; `follows` the entry of his ask it answers). The one source the thread is drawn from.
/// A photo or file that went with his ask (`files` of `ask_main_session` and `read_thread`): its bytes are Life's, read
/// by id (`GET /files/<id>`) while an entry of his thread shows it.
public struct ThreadFile: Codable, Sendable, Hashable, Identifiable {
    public let id: String
    public let name: String
    /// Its mime type (`image/jpeg`).
    public let type: String
    /// Nil once Life no longer holds the bytes; nil too in the phone's own copy before Life's record holds it.
    public var size: Int?

    public init(id: String, name: String, type: String, size: Int? = nil) {
        (self.id, self.name, self.type, self.size) = (id, name, type, size)
    }

    public var isImage: Bool { type.hasPrefix("image/") }
}

public struct ThreadWireEntry: Codable, Sendable, Equatable, Identifiable {
    /// A reaction on it: Life's on his words (`by` `life`), his on the answer (`by` `owner`).
    public struct Reaction: Codable, Sendable, Equatable {
        public let by: String
        public let with: String
        public let at: Date?
    }

    /// Work handed on from it: what kind, since when, how long that kind takes (a median of the last, ms), its agent's
    /// quiet line and the matter it works on.
    public struct Handed: Codable, Sendable, Equatable {
        /// `HandedKind` (`desk-store/desk-turn-reads.ts`): `HANDED_KINDS` and `project`.
        public enum Kind: String, UnknownTolerant, Codable, Sendable {
            case booking, lookup, other, project, redraft, reply, research
            case unknown
        }
        public let kind: Kind
        public let since: Date?
        public let estimateMs: Int?
        /// Whether an agent's turn still runs on it; nil in a copy the phone kept from before Life said it.
        public let running: Bool?
        /// What its agent says it does now, else nil.
        public let doing: String?
        /// The matter its work is on, else nil: the page its row opens.
        public let matter: String?

        /// Its row's title: what is being done, its agent's words, else its kind's; never his ask again.
        public var title: String {
            if let doing = doing?.trimmingCharacters(in: .whitespacesAndNewlines), !doing.isEmpty { return doing }
            return switch kind {
            case .booking: "Booking it"
            case .lookup: "Looking it up"
            case .research: "Researching it"
            case .reply: "Writing the reply"
            case .redraft: "Redrafting the message"
            case .project: "Working on the project"
            case .other, .unknown: "An agent is on it"
            }
        }
    }

    /// Life's number for the entry: what a reaction names.
    public let id: Int
    public var timeZone: String?
    public let at: Date
    public let words: String?
    public let answer: String?
    public let answeredAt: Date?
    public let error: String?
    public let follows: Int?
    public let handed: [Handed]
    public let reactions: [Reaction]
    public let refs: [String]
    public var files: [ThreadFile]? = nil
}

/// One page of `read_thread`: its asks and its entries.
public struct ThreadRead: Decodable, Sendable, Equatable, ParsedRead, NamesParties, VersionedRead {
    /// His opening screen as Life says it (`openingOf`, `host/life-thread.ts`): the greeting, then each part with its line
    /// and its asks' refs, in his inbox's order, an empty part left out. Only on the first page.
    public struct Opening: Decodable, Sendable, Equatable {
        public struct Part: Decodable, Sendable, Equatable {
            public let part: OpeningPart
            public let refs: [String]
            public let says: String
        }
        public let greeting: String
        public let parts: [Part]
    }

    /// Every ask of the page, the thread's then the opening screen's it does not hold (his steps, done or still on).
    public let asks: [ThreadAsk]
    public let entries: [ThreadWireEntry]
    public let earlier: String?
    public let version: String?
    public let opening: Opening?
    private let byRef: [String: ThreadAsk]

    private enum CodingKeys: String, CodingKey { case items, earlier, version, opening }
    private enum OpeningKeys: String, CodingKey { case asks }
    private struct Kind: Decodable { let kind: String }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        earlier = try c.decodeIfPresent(String.self, forKey: .earlier)
        version = try c.decodeIfPresent(String.self, forKey: .version)
        opening = try? c.decodeIfPresent(Opening.self, forKey: .opening)
        var asks: [ThreadAsk] = []
        var entries: [ThreadWireEntry] = []
        var items = try c.nestedUnkeyedContainer(forKey: .items)
        while !items.isAtEnd {
            let item = try items.superDecoder()
            switch (try? Kind(from: item))?.kind {
            case "ask": if let ask = try? ThreadAsk(from: item) { asks.append(ask) }
            case "entry": if let entry = try? ThreadWireEntry(from: item) { entries.append(entry) }
            default: break
            }
        }
        if let o = try? c.nestedContainer(keyedBy: OpeningKeys.self, forKey: .opening),
            var more = try? o.nestedUnkeyedContainer(forKey: .asks)
        {
            while !more.isAtEnd {
                if let ask = try? ThreadAsk(from: more.superDecoder()) { asks.append(ask) }
            }
        }
        (self.asks, self.entries) = (asks, entries)
        byRef = Dictionary(asks.map { ($0.ref, $0) }, uniquingKeysWith: { first, _ in first })
    }

    public var parties: [Party] { asks.flatMap { $0.decision?.parties ?? [] } }
    public func ask(_ ref: String) -> ThreadAsk? { byRef[ref] }
    /// What waits on him right now (the opening screen's `now` part), still answerable: the round button's count and the
    /// app's badge (his ask of 26 Nov 2026: the badge counts only what needs him now, never every open ask).
    public var nowAsks: [ThreadAsk] {
        (opening?.parts.first { $0.part == .now }?.refs ?? []).compactMap(ask).filter(\.isAnswerable)
    }
    /// The voices he can name now: they fold into one row of the opening screen's questions (`AskRow.voices`).
    public var voices: [ThreadAsk] { asks.filter { $0.isAnswerable && $0.decision?.group == .voice } }
}

/// His answers taken while Life was out of reach, kept to go in order when it is back: each with the key of its tap and
/// the Life it was decided for, so none is sent twice or to another Life. Persisted by the store.
public struct QueuedAnswers: Codable, Sendable, Equatable {
    public struct Entry: Codable, Sendable, Equatable {
        public let request: AnswerRequest
        public let key: String
        public let origin: URL
        public let clientID: String?
        public let at: Date

        public init(request: AnswerRequest, key: String, origin: URL, clientID: String? = nil, at: Date) {
            self.request = request
            self.key = key
            self.origin = origin
            self.clientID = clientID
            self.at = at
        }
    }

    public private(set) var entries: [Entry] = []

    public init() {}

    /// Entry by entry: one kept by an older build in a shape this one no longer sends (a string `edit`) is dropped
    /// alone, its card still in his inbox, never every answer he queued.
    public init(from decoder: any Decoder) throws {
        struct Kept: Decodable {
            let entry: Entry?
            init(from decoder: any Decoder) throws { entry = try? Entry(from: decoder) }
        }
        let c = try decoder.container(keyedBy: CodingKeys.self)
        entries = try c.decode([Kept].self, forKey: .entries).compactMap(\.entry)
    }

    private enum CodingKeys: String, CodingKey { case entries }

    public func holds(_ ref: String) -> Bool { entries.contains { $0.request.ref == ref } }

    /// A queued answer folds its card immediately, even before the row observes the change.
    public func threadScreen(open: String?) -> MainSessionScreen {
        MainSessionScreen(open: open.flatMap { holds($0) ? nil : $0 }, tab: "thread")
    }

    /// One answer per ask: a later one replaces the earlier.
    public mutating func add(_ request: AnswerRequest, key: String, origin: URL, clientID: String, at: Date) {
        entries.removeAll { $0.request.ref == request.ref }
        entries.append(Entry(request: request, key: key, origin: origin, clientID: clientID, at: at))
    }

    public mutating func remove(_ ref: String) { entries.removeAll { $0.request.ref == ref } }

    /// Forgets every answer: another Life.
    public mutating func clear() { entries = [] }
}

/// The full-screen page a `life:` ref opens, by its explicit `kind` when carried (e.g. an observation ref labeled
/// `matter` in `decision.lifeLinks`), else by its server grammar (`refs.ts`): evidence paths (`/thread`, `person:<id>/…`,
/// `msg:`, `file:`, `payments-days:`, `payment-slip:`) open `.evidence` directly via `fetch`, whole matters open
/// `.matter`, whole people open `.profile`, and everything else (including slash-containing ask refs like `fix:…/…`
/// and `move:…/…`) opens `.ask`. A `chat:` ref opens its chat page (`.chat`), whatever its `kind` or a held ask.
public enum LifeRefPage: Sendable, Equatable {
    case matter, profile, ask, evidence, chat

    public init(_ ref: String, kind: String? = nil, hasHeldAsk: Bool = false) {
        if ref.hasPrefix("chat:") {
            self = .chat
        } else if hasHeldAsk || kind == "decision" {
            self = .ask
        } else if Self.isEvidencePath(ref) || Self.isEvidenceKind(kind) {
            self = .evidence
        } else if !ref.contains("/"), kind == "matter" || ref.hasPrefix("matter_") {
            self = .matter
        } else if Self.isProfileRef(ref, kind: kind) {
            self = .profile
        } else {
            self = .ask
        }
    }

    /// Normalizes a profile ref for `ProfilePresentation` (`person:maya/now` -> `person:maya`,
    /// `org:acme/now` -> `person:acme`, `org:acme` -> `person:acme`), matching the server's `person:` directory ref.
    public static func profileRef(of ref: String) -> String {
        let base = ref.hasSuffix("/now") ? String(ref.dropLast("/now".count)) : ref
        if base.hasPrefix("org:") {
            return "person:" + base.dropFirst("org:".count)
        }
        return base
    }

    private static func isProfileRef(_ ref: String, kind: String?) -> Bool {
        if ref.hasPrefix("person:") || ref.hasPrefix("org:") {
            return !ref.contains("/") || ref.hasSuffix("/now")
        }
        return !ref.contains("/") && kind == "person"
    }

    private static func isEvidenceKind(_ kind: String?) -> Bool {
        switch kind {
        case "appointment", "conversation", "episode", "file", "message", "observation", "payments", "slip", "turn",
            "unit":
            true
        default:
            false
        }
    }

    private static func isEvidencePath(_ ref: String) -> Bool {
        if ref.hasPrefix("msg:") || ref.hasPrefix("file:") || ref.hasPrefix("payments-days:")
            || ref.hasPrefix("payment-slip:")
        {
            return true
        }
        guard let slash = ref.firstIndex(of: "/") else { return false }
        let head = ref[..<slash]
        let tail = ref[ref.index(after: slash)...]
        if tail == "thread" || tail.hasPrefix("thread/") || tail.hasPrefix("thread?") {
            return true
        }
        if head.hasPrefix("person:") || head.hasPrefix("org:") {
            return tail != "now"
        }
        return false
    }

    /// Whether tapping `ref` inside an answer opens a full-screen overlay instead of unfolding inline:
    /// whole matters, profiles, chat pages, held asks, and card refs (`dec_…`, even before the thread refresh lands).
    public static func opensFullScreenFromAnswer(_ ref: String, hasHeldAsk: Bool) -> Bool {
        let page = LifeRefPage(ref, hasHeldAsk: hasHeldAsk)
        return page == .matter || page == .profile || page == .chat || (page == .ask && (hasHeldAsk || ref.hasPrefix("dec_")))
    }
}
