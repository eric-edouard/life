import Foundation
import Wire

/// Whether his Life asks him before it answers someone else's Life (`PeerTrust`, `host/connector/peer-store.ts`).
public enum LifeTrust: String, UnknownTolerant, Codable, Sendable {
    case askFirst = "ask_first"
    case direct
    case unknown

    /// Its name on every screen.
    public var name: String { self == .direct ? "Answer directly" : "Ask me first" }

    /// What it does, under its name.
    public func words(_ name: String) -> String {
        self == .direct
            ? "Life answers \(name) at once. You can read it afterwards."
            : "You check every answer before \(name) gets it."
    }
}

/// Someone else's Life that can ask his, and be asked by his.
public struct ConnectedLife: Decodable, Sendable, Equatable, Identifiable {
    public let endpointId: String
    public let name: String
    public let trust: LifeTrust
    /// His instructions for its questions, in his words.
    public let rule: String?
    public let personRef: String?
    public let paused: Bool
    public let pairedAt: Date
    public let lastSeenAt: Date?

    public var id: String { endpointId }
    public var instructions: String? { rule.flatMap { $0.isEmpty ? nil : $0 } }

    /// Under its name in the list.
    public func standing(now: Date, calendar: Calendar = .current, locale: Locale = .current) -> String {
        if paused { return "Paused" }
        let how = trust == .direct ? "Answers directly" : "Asks you first"
        guard let lastSeenAt else { return how }
        let zone = calendar.timeZone
        let seen =
            calendar.isDate(lastSeenAt, inSameDayAs: now)
            ? SaidWords.time(lastSeenAt, locale: locale, timeZone: zone)
            : SaidWords.day(lastSeenAt, locale: locale, timeZone: zone)
        return "\(how). Last seen \(seen)"
    }
}

/// `read_connected_lives`: the Lives connected to his, and what they asked each other, oldest first.
public struct ConnectedLives: Decodable, Sendable, Equatable, ParsedRead, NamesParties {
    public struct Exchange: Decodable, Sendable, Equatable {
        public enum Kind: String, UnknownTolerant, Sendable {
            case ask, reply, declined
            case approvalCard = "approval_card"
            case unknown
        }
        public enum Direction: String, UnknownTolerant, Sendable { case inbound, outbound, unknown }

        public let kind: Kind
        public let peerId: String
        public let exchangeId: String
        public let at: Date
        public let direction: Direction?
        public let text: String?
        public let reason: String?
    }

    public let peers: [ConnectedLife]
    public let exchanges: [Exchange]

    public var parties: [Party] { [] }

    public subscript(id: String) -> ConnectedLife? { peers.first { $0.id == id } }
    public func life(of person: String) -> ConnectedLife? { peers.first { $0.personRef == person } }

    /// What `life` and his asked each other, newest first.
    public func questions(with life: String) -> [LifeQuestion] {
        let mine = exchanges.filter { $0.peerId == life }
        let events = Dictionary(grouping: mine, by: \.exchangeId)
        return mine.reversed().compactMap { ask in
            guard ask.kind == .ask, let words = ask.text else { return nil }
            return LifeQuestion(
                id: ask.exchangeId, words: words, at: ask.at, isTheirs: ask.direction == .inbound,
                events: events[ask.exchangeId] ?? [])
        }
    }
}

/// One question between two Lives, and how it ended.
public struct LifeQuestion: Identifiable, Equatable, Sendable {
    public enum End: Equatable, Sendable {
        case waiting
        /// Ready, on a card he has not answered.
        case waitingForHim
        /// `byHim`: he sent it from its card. Meaningless on an answer the other Life gave.
        case answered(String, byHim: Bool)
        /// `byHim`: his choice, else its card ran out or was taken back.
        case notShared(byHim: Bool)
        case notDelivered
    }

    public let id: String
    public let words: String
    public let at: Date
    /// The other Life asked his; else his asked theirs.
    public let isTheirs: Bool
    public let end: End

    init(id: String, words: String, at: Date, isTheirs: Bool, events: [ConnectedLives.Exchange]) {
        (self.id, self.words, self.at, self.isTheirs) = (id, words, at, isTheirs)
        let hadCard = events.contains { $0.kind == .approvalCard }
        if let reply = events.last(where: { $0.kind == .reply })?.text {
            end = .answered(reply, byHim: hadCard)
        } else if let declined = events.last(where: { $0.kind == .declined }) {
            // Life writes why it could not send (`peer-inbox.ts`); any other reason is how the card ended.
            let failed = declined.reason.map { $0.hasPrefix("send_failed") || $0 == "peer no longer active" } ?? false
            end = failed ? .notDelivered : .notShared(byHim: declined.reason == "answered")
        } else {
            end = hadCard ? .waitingForHim : .waiting
        }
    }
}

/// An invite Life made (`manage_connected_life`, `invite`): it works once, until `expiresAt`.
public struct ConnectedLifeInvite: Decodable, Equatable, Sendable, ParsedRead {
    /// How long one works (`PEER_INVITE_TTL_MS`).
    public static let seconds: TimeInterval = 5 * 60

    public let token: String
    public let expiresAt: Date

    /// The invite in what he scanned or pasted, whatever words were sent with it.
    public static func token(in text: String) -> String? {
        text.firstMatch(of: #/life-peer:[A-Za-z0-9_\-]+/#).map { String($0.output) }
    }

    /// Who made the invite in `token`, so he can check before joining; nil when it is no invite.
    public static func inviter(of token: String) -> String? {
        struct Payload: Decodable { let name: String }
        let prefix = "life-peer:"
        guard token.hasPrefix(prefix) else { return nil }
        var body = token.dropFirst(prefix.count)
            .replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        body += String(repeating: "=", count: (4 - body.count % 4) % 4)
        return Data(base64Encoded: body).flatMap { try? JSONDecoder().decode(Payload.self, from: $0).name }
    }
}

/// His change of a connected Life, or a new one (`manage_connected_life`).
public struct ConnectedLifeChange: Encodable, Equatable, Sendable {
    let action: String
    var name: String?
    var peer: String?
    var personRef: String?
    var rule: String?
    var token: String?
    var trust: LifeTrust?
    var confirmed: Bool?

    /// `name`: his own, as the other person will see it.
    public static func invite(name: String, person: String?) -> Self {
        .init(action: "invite", name: name, personRef: person)
    }
    public static func join(_ token: String, name: String, person: String?, trust: LifeTrust, rule: String) -> Self {
        .init(
            action: "join", name: name, personRef: person, rule: rule.isEmpty ? nil : rule, token: token, trust: trust)
    }
    /// An empty `rule` clears his instructions; nil leaves them.
    public static func trust(_ life: ConnectedLife, _ trust: LifeTrust, rule: String? = nil) -> Self {
        .init(action: "trust", peer: life.id, rule: rule, trust: trust)
    }
    public static func pause(_ life: ConnectedLife, _ pauses: Bool) -> Self {
        .init(action: pauses ? "pause" : "resume", peer: life.id)
    }
    /// After his "Are you sure?".
    public static func disconnect(_ life: ConnectedLife) -> Self {
        .init(action: "disconnect", peer: life.id, confirmed: true)
    }
}

/// The line the thread keeps of an answer Life gave someone's Life by itself.
public struct DirectAnswer: Equatable, Sendable {
    public let peerId: String?
    public let name: String
    public let asked: String?
    public let replied: String

    /// Structured wire metadata (`peer_direct`): immune to spoofing in untrusted peer questions.
    public init(_ wire: ThreadWireEntry.PeerDirect) {
        self.peerId = wire.peerId
        self.name = wire.peerName
        self.asked = wire.asked
        self.replied = wire.replied
    }

    /// Prefers structured `peerDirect` metadata when present; falls back to prose parsing for legacy SQLite rows.
    public init?(peerDirect: ThreadWireEntry.PeerDirect?, words: String?, answer: String?) {
        if let peerDirect {
            self.init(peerDirect)
            return
        }
        self.init(words: words, answer: answer)
    }

    /// Fallback parser for legacy `peer_direct` rows written before structured metadata was stored.
    public init?(words: String?, answer: String?) {
        let replyMark = "\n\nReplied: ", askMark = "\n\nAsked: "
        guard words?.isEmpty != false, let answer, answer.hasPrefix("Answered "),
            let headEnd = answer.range(of: "'s Life directly."),
            let reply = answer.range(of: replyMark, range: headEnd.upperBound..<answer.endIndex)
        else { return nil }
        let middle = answer[headEnd.upperBound..<reply.lowerBound]
        guard middle.isEmpty || middle.hasPrefix(askMark) else { return nil }
        peerId = nil
        name = String(answer[..<headEnd.lowerBound].dropFirst("Answered ".count))
        asked = middle.isEmpty ? nil : String(middle.dropFirst(askMark.count))
        replied = String(answer[reply.upperBound...])
        guard !name.isEmpty, !name.contains("\n") else { return nil }
    }
}

extension PeopleList {
    /// Who an invite's `name` most likely is: the same name, else the one person with that first name.
    public func party(named name: String) -> Party? {
        func same(_ one: String, _ other: String) -> Bool { one.localizedCaseInsensitiveCompare(other) == .orderedSame }
        let persons = people.map(\.party).filter { $0.kind == .person && !$0.isOwner }
        if let exact = persons.first(where: { same($0.name, name) }) { return exact }
        let first = persons.filter { $0.name.split(separator: " ").first.map { same(String($0), name) } ?? false }
        return first.count == 1 ? first[0] : nil
    }
}
