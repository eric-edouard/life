import Foundation
import Wire

/// Structured tiered search result returned by `search_phone` (`Tier`).
public struct PhoneSearchReply: Decodable, Equatable, Sendable {
    public enum Tier: String, CaseIterable, UnknownTolerant, Sendable {
        case fast, memory, meaning, deep, unknown
    }

    public var tier: Tier
    public var hits: [PhoneSearchHit]
    public var notices: [String]?
    /// His words as his memory spells them, when it holds none typed so: what a kind without them was looked through for.
    public var spelled: String?

    public init(tier: Tier, hits: [PhoneSearchHit], notices: [String]? = nil, spelled: String? = nil) {
        self.tier = tier
        self.hits = hits
        self.notices = notices
        self.spelled = spelled
    }

    public static func parsed(_ text: String) throws -> Self {
        try JSONDecoder.wire.decode(Self.self, from: Data(text.utf8))
    }
}

public struct PhoneSearchHit: Decodable, Equatable, Identifiable, Sendable {
    public enum Kind: String, CaseIterable, UnknownTolerant, Sendable {
        case lifeTurn = "life_turn"
        case mail, matter, note, photo, project
        case screen
        case transcript
        case unknown
    }

    public var id: String
    public var kind: Kind
    public var title: String
    public var snippet: String
    public var at: String
    public var appName: String?
    public var screenRef: String?
    public var turnId: Int?
    public var conversationId: String?
    public var firstTurn: Int?
    public var lastTurn: Int?
    /// A matter that is over.
    public var isClosed: Bool?
    /// Who a mail is from, or to ("To Sam Ode"), and their ref when Life knows them.
    public var who: String?
    public var personRef: String?
    /// What it is one of: a mail's thread, a note's versions. Two hits of one group are one result.
    public var group: String?

    public init(
        id: String, kind: Kind, title: String, snippet: String, at: String,
        appName: String? = nil, screenRef: String? = nil,
        turnId: Int? = nil, conversationId: String? = nil, firstTurn: Int? = nil, lastTurn: Int? = nil,
        isClosed: Bool? = nil, who: String? = nil, personRef: String? = nil, group: String? = nil
    ) {
        self.id = id
        self.kind = kind
        self.title = title
        self.snippet = snippet
        self.at = at
        self.appName = appName
        self.screenRef = screenRef
        self.turnId = turnId
        self.conversationId = conversationId
        self.firstTurn = firstTurn
        self.lastTurn = lastTurn
        self.isClosed = isClosed
        self.who = who
        self.personRef = personRef
        self.group = group
    }
}

/// Structured chat search reply returned by `search_chat_messages`.
public struct ChatMessageSearchReply: Decodable, Equatable, Sendable {
    public struct ChatHead: Decodable, Equatable, Sendable {
        public var ref: String
        public var source: String
        public var name: String
        public var partyKind: Party.Kind?
        public var picture: ChatPicture?

        public init(
            ref: String, source: String, name: String, partyKind: Party.Kind? = nil, picture: ChatPicture? = nil
        ) {
            self.ref = ref
            self.source = source
            self.name = name
            self.partyKind = partyKind
            self.picture = picture
        }
    }

    public struct HitMessage: Decodable, Equatable, Sendable {
        public var id: String
        public var at: String
        public var fromMe: Bool
        public var senderName: String?
        public var snippet: String

        public init(id: String, at: String, fromMe: Bool, senderName: String? = nil, snippet: String) {
            self.id = id
            self.at = at
            self.fromMe = fromMe
            self.senderName = senderName
            self.snippet = snippet
        }
    }

    public struct Hit: Decodable, Equatable, Sendable {
        public var chat: ChatHead
        public var message: HitMessage

        public init(chat: ChatHead, message: HitMessage) {
            self.chat = chat
            self.message = message
        }
    }

    public var chats: [ChatHead]
    public var hits: [Hit]
    public var earlier: String?

    public init(chats: [ChatHead] = [], hits: [Hit] = [], earlier: String? = nil) {
        self.chats = chats
        self.hits = hits
        self.earlier = earlier
    }

    public static func parsed(_ text: String) throws -> Self {
        try JSONDecoder.wire.decode(Self.self, from: Data(text.utf8))
    }
}
