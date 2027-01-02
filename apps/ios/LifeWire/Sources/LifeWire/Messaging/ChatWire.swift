import Foundation
import Wire

/// Messaging reads tolerate unknown enum values. See `lifesEnumsAreTheServers`.

public struct ChatCursor: Decodable, Sendable, Equatable {
    public let at: Date
    public let id: MessageRef
}

/// One picture or a stack of up to three, plus the remaining count.
public enum ChatPicture: Decodable, Sendable, Equatable {
    case one(String)
    case stack([String], more: Int)

    /// A participant stack never identifies the conversation itself.
    public var oneID: String? { if case .one(let id) = self { id } else { nil } }

    /// Every picture id referenced by this avatar (single or group stack).
    public var ids: [String] {
        switch self {
        case .one(let id): [id]
        case .stack(let stack, more: _): stack
        }
    }

    private enum Keys: String, CodingKey { case id, stack, more }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        if let id = try c.decodeIfPresent(String.self, forKey: .id) {
            self = .one(id)
        } else {
            self = .stack(
                try c.decode([String].self, forKey: .stack), more: try c.decodeIfPresent(Int.self, forKey: .more) ?? 0)
        }
    }
}

/// Muted until an instant, or for good (`"always"`).
public enum ChatMute: Codable, Sendable, Equatable {
    case until(Date)
    case always

    public init(from decoder: any Decoder) throws {
        let text = try decoder.singleValueContainer().decode(String.self)
        if text == "always" {
            self = .always
        } else if let date = Date(wire: text) {
            self = .until(date)
        } else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: text))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .always: try container.encode("always")
        case .until(let date): try container.encode(date.formatted(.iso8601))
        }
    }
}

/// Network reach is separate from reachability of the Mac.
public struct NetworkReach: Decodable, Sendable, Equatable {
    public enum State: String, UnknownTolerant, Sendable {
        case ready = "ready", connecting = "connecting", down = "down"
        case signedOut = "signed_out"
        case unknown
    }

    public let state: State
    public let why: String?
    /// It still reads while it can't send (a bridge down over a readable store).
    public let reads: Bool

    private enum Keys: String, CodingKey { case state, why, reads }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        state = try c.decode(State.self, forKey: .state)
        why = try c.decodeIfPresent(String.self, forKey: .why)
        reads = try c.decodeIfPresent(Bool.self, forKey: .reads) ?? false
    }
}

/// Network unread counts drive filter chips, separately from the tab badge.
public struct ListedReach: Decodable, Sendable, Equatable {
    public let source: String
    public let label: String
    public let unread: Int
    public let reach: NetworkReach
    public let notify: ChatNotify?
    public let signals: ChatSignals
    public let takes: ChatSignals

    private enum Keys: String, CodingKey { case source, label, unread, notify, signals, takes }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        source = try c.decode(String.self, forKey: .source)
        label = try c.decode(String.self, forKey: .label)
        unread = try c.decode(Int.self, forKey: .unread)
        reach = try NetworkReach(from: decoder)
        notify = try c.decodeIfPresent(ChatNotify.self, forKey: .notify)
        signals = try c.decode(ChatSignals.self, forKey: .signals)
        takes = try c.decode(ChatSignals.self, forKey: .takes)
    }
}

/// His two chat signals on one network, read receipts and typing (glossary "chat signals"): whether he lets each go out
/// (`signals`, off until he turns it on), or whether the network carries it at all (`takes`).
public struct ChatSignals: Decodable, Sendable, Equatable {
    public let readReceipts: Bool
    public let typing: Bool

    public subscript(_ signal: ChatSignal) -> Bool {
        switch signal {
        case .readReceipts: readReceipts
        case .typing: typing
        }
    }
}

/// A row's or member's read receipts alone (§4.1 "Receipts from the list"): his switch (`signals`) or whether its chat
/// takes one now (`takes`).
public struct ReadReceipts: Decodable, Sendable, Equatable {
    public let readReceipts: Bool
}

/// One of his chat signals, as `change_setting`'s `messaging` names it.
public enum ChatSignal: String, Sendable, Hashable, CaseIterable {
    case readReceipts, typing

    /// Its setting's key (`change_setting`, `read_settings`).
    public var settingKey: String { "messaging.\(rawValue)" }
}

/// Life-only chat marks as a row shows them (glossary "chat marks"): never the network's.
public struct ChatMarks: Decodable, Sendable, Equatable {
    /// Its order among his pinned chats (1 the top), nil when not pinned.
    public var pinned: Int?
    public var mutedUntil: ChatMute?
    public var archived: Bool
    public var markedUnread: Bool
    /// How it notifies, its own pick; nil: it follows its person's, then its network's (§8.2).
    public var notify: ChatNotify?
    /// Whether this chat is hidden in Life (V10 reversible visibility; absent when not hidden).
    public var hiddenInLife: Bool

    public init(
        pinned: Int? = nil, mutedUntil: ChatMute? = nil, archived: Bool = false, markedUnread: Bool = false,
        notify: ChatNotify? = nil, hiddenInLife: Bool = false
    ) {
        (self.pinned, self.mutedUntil, self.archived, self.markedUnread, self.notify, self.hiddenInLife) =
            (pinned, mutedUntil, archived, markedUnread, notify, hiddenInLife)
    }

    private enum CodingKeys: String, CodingKey {
        case pinned, mutedUntil, archived, markedUnread, notify, hiddenInLife
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pinned = try c.decodeIfPresent(Int.self, forKey: .pinned)
        mutedUntil = try c.decodeIfPresent(ChatMute.self, forKey: .mutedUntil)
        archived = try c.decode(Bool.self, forKey: .archived)
        markedUnread = try c.decode(Bool.self, forKey: .markedUnread)
        notify = try c.decodeIfPresent(ChatNotify.self, forKey: .notify)
        hiddenInLife = try c.decodeIfPresent(Bool.self, forKey: .hiddenInLife) ?? false
    }

    /// Whether it is muted at `now`: always, or until a time still ahead.
    public func isMuted(at now: Date) -> Bool {
        switch mutedUntil {
        case .always: true
        case .until(let end): end > now
        case nil: false
        }
    }
}

/// The network's own marks on a chat; nil where its reader can't see one, never false as a fact.
public struct NetworkMarks: Decodable, Sendable, Equatable {
    public let pinned: Double?
    public let mutedUntil: ChatMute?
    public let archived: Bool?
    public let markedUnread: Bool?
}

/// Which bound `unread` came from: the network's read point, Life's, or his own reply.
public enum UnreadFrom: String, UnknownTolerant, Sendable {
    case network, life
    case hisReply = "his reply"
    case unknown
}

/// Who wrote a chat's open card.
public enum ChatDraftBy: String, UnknownTolerant, Sendable {
    case agent
    case unknown
}

/// A chat row (glossary): one chat, or (merged) one person's 1:1 chats, as `read_chat_list` gives it.
public struct ChatRow: Decodable, Sendable, Equatable {
    /// Its newest message as the list shows it.
    public struct Last: Decodable, Sendable, Equatable {
        public let id: MessageRef
        public let at: Date
        public let fromMe: Bool
        public let senderName: String?
        public let kind: ChatMessage.Kind
        /// Its shown text cut at 120 characters, or its kind's word ("Photo").
        public let preview: String
        /// Its sender deleted it for everyone.
        public let deleted: Bool
    }

    /// One chat of a merged row: its own unread, newest and newest incoming.
    public struct Member: Decodable, Sendable, Equatable {
        public let ref: ChatRef
        public let unread: Int
        public let last: ChatCursor
        public let lastIncoming: ChatCursor?
        /// His read receipts switch for its network, and whether it takes one now.
        public let signals: ReadReceipts
        public let takes: ReadReceipts
    }

    /// A chat's draft, as its row previews it: an agent's open card.
    public struct Draft: Decodable, Sendable, Equatable {
        public let by: ChatDraftBy
        public let preview: String
        /// Its card.
        public let requestForOwner: String
    }

    /// Someone's reaction to a message of his, newer than `last`.
    public struct Reaction: Decodable, Sendable, Equatable {
        public let at: Date
        public let key: String
        public let senderName: String?
        public let onMessage: MessageRef
    }

    /// Nil on a merged row, which names its `person` and `merged` chats instead.
    public let ref: ChatRef?
    public let person: String?
    /// The newest chat's source on a merged row.
    public let source: String
    public let name: String
    /// What its face shows a 1:1's party as; nil: a group or no one known.
    public let partyKind: Party.Kind?
    public let picture: ChatPicture?
    public let isGroup: Bool
    /// How many people are in it, him included.
    public let members: Int
    public let last: Last
    /// Its newest message from someone else, for a receipt from the list.
    public let lastIncoming: ChatCursor?
    /// His read receipts switch for its network, and whether it takes one now (a merged row: its newest chat's, each
    /// member its own).
    public let signals: ReadReceipts
    public let takes: ReadReceipts
    public let marks: ChatMarks
    public let network: NetworkMarks
    public let open: ChatOpen?
    public let merged: [Member]?
    /// The chat filters that keep it out of his list, each with why; none for a listed row and one he archived.
    @DefaultEmpty public var caught: [ChatFilterMatch]
    public let unread: Int
    public let unreadFrom: UnreadFrom
    public let draft: Draft?
    /// What its row says in place of its last message while nothing newer came.
    public let reaction: Reaction?
}

/// Why one chat filter keeps a chat out of his list, in the model's words.
public struct ChatFilterMatch: Decodable, Sendable, Equatable {
    /// The filter's id.
    public let filter: String
    public let why: String
}

/// A chat filter as the list gives it: how many chats it keeps out now, and how many chats it has still to be asked about.
public struct ListedChatFilter: Decodable, Sendable, Equatable {
    public let id: String
    public let on: Bool
    public let words: String
    public let caught: Int
    public let toRead: Int
}

/// `read_chat_list`: a page of chat rows in list order. `unreadChats` is the Messaging tab's badge and `archivedCount`
/// the "Archived (N)" row's N (of the networks asked), both over every listed chat, never this page's.
public struct ChatList: Decodable, Sendable, Equatable {
    public let version: String?
    public let networkReach: [ListedReach]
    public let chats: [ChatRow]
    /// The next page's cursor; nil at the end.
    public let earlier: String?
    public let unreadChats: Int
    public let archivedCount: Int
    /// His chat filters (Settings’ Chat filters) and what each does now; none when absent.
    @DefaultEmpty public var filters: [ListedChatFilter]
    /// Who reads it.
    public let owner: Owner

    /// The owner as the list's caller: his languages (nil: not known, nothing translated) and whether this sign-in may
    /// send (a sign-in his phone proved over the Mac link).
    public struct Owner: Decodable, Sendable, Equatable {
        public let languages: [String]?
        public let translateInto: String?
        public let sendsFromHere: Bool
    }
}

extension ChatList: ParsedRead, VersionedRead {}

/// What a chat can take (`ChatTakes`, `sources/shared/chat-contract.ts`): a file, mentions, reactions (any, or only these), replies.
public struct ChatTakes: Decodable, Sendable, Equatable {
    public enum Reactions: Decodable, Sendable, Equatable {
        case any
        case none
        case only([String])

        public init(from decoder: any Decoder) throws {
            let c = try decoder.singleValueContainer()
            if let isAny = try? c.decode(Bool.self) {
                self = isAny ? .any : .none
            } else {
                self = .only(try c.decode([String].self))
            }
        }
    }

    /// How long after its send (and how many times) one of his messages may still change: Edit's and Unsend's window.
    /// The wire's `false` (never) decodes as nil.
    public struct Window: Decodable, Sendable, Equatable {
        /// Seconds after its send; nil: no limit.
        public let maxAgeS: Int?
        /// Edits a message takes; nil: no limit.
        public let maxCount: Int?

        public init(maxAgeS: Int?, maxCount: Int? = nil) { (self.maxAgeS, self.maxCount) = (maxAgeS, maxCount) }

        /// Whether a message sent at `sent` is still inside it at `now`.
        public func isOpen(sentAt sent: Date, now: Date) -> Bool {
            maxAgeS.map { now.timeIntervalSince(sent) <= Double($0) } ?? true
        }
    }

    public let file: Bool
    public let mentions: Bool
    public let reaction: Reactions
    public let reply: Bool
    /// Its network shows his typing (`act_in_chat typing`).
    public let typing: Bool
    /// It takes his read receipt now (`act_in_chat read`).
    public let readReceipts: Bool
    /// Edit of his own message; nil: never.
    public let edit: Window?
    /// Unsend of his own message; nil: never.
    public let unsend: Window?
    /// Rich-text formatting features the chat renders (`com.beeper.room_features.formatting`); nil when plain or unknown.
    public let formatting: [String]?

    public init(
        file: Bool, mentions: Bool, reaction: Reactions, reply: Bool, typing: Bool, edit: Window? = nil,
        unsend: Window? = nil, readReceipts: Bool = false, formatting: [String]? = nil
    ) {
        (self.file, self.mentions, self.reaction, self.reply, self.typing, self.edit, self.unsend) =
            (file, mentions, reaction, reply, typing, edit, unsend)
        self.readReceipts = readReceipts
        self.formatting = formatting
    }

    private enum Keys: String, CodingKey {
        case file, mentions, reaction, reply, typing, readReceipts, edit, unsend, formatting
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        file = try c.decode(Bool.self, forKey: .file)
        mentions = try c.decode(Bool.self, forKey: .mentions)
        reaction = try c.decode(Reactions.self, forKey: .reaction)
        reply = try c.decode(Bool.self, forKey: .reply)
        typing = try c.decode(Bool.self, forKey: .typing)
        readReceipts = try c.decode(Bool.self, forKey: .readReceipts)
        edit = try? c.decodeIfPresent(Window.self, forKey: .edit)
        unsend = try? c.decodeIfPresent(Window.self, forKey: .unsend)
        formatting = try? c.decodeIfPresent([String].self, forKey: .formatting)
    }
}

/// A chat page's head: one chat, or (merged) one person with each of their chats.
public struct ChatPageChat: Decodable, Sendable, Equatable {
    /// Nil on a merged page, which names its `person`.
    public let ref: ChatRef?
    public let person: String?
    public let name: String
    public let isGroup: Bool
    public let memberNames: [String]?
    /// Read-only group member roster with Life party refs & pictures when resolved; nil on 1:1 chats or older servers.
    public let participants: [Participant]?
    public let members: Int
    /// What its face shows a 1:1's party as; nil: a group or no one known.
    public let partyKind: Party.Kind?
    public let picture: ChatPicture?
    /// Its network's reach (a merged page: its newest chat's).
    public let networkReach: NetworkReach
    /// Its Life-only marks; a merged page's folded as its row's.
    public let marks: ChatMarks
    /// Nil on a merged page and where the source can't send.
    public let takes: ChatTakes?
    /// A merged page's chats, each with its own read point.
    public let merged: [Member]?
    /// A merged page's chats he can send through, newest first.
    public let sendVia: [ChatRef]?
    /// The chat's languages as Life knows them (BCP 47; the person's, or a group's most common), most likely first.
    public let languages: [String]?
    /// What his phone sends beside his messages here; nil: nothing.
    public let signals: ChatSignals?
    /// The chat in its own app ("Open in WhatsApp"); nil where none opens.
    public let open: ChatOpen?
    /// A 1:1's person (a merged page's own) and his notify mark on them; nil for a group or no one known.
    public let personNotify: PersonNotify?
    /// Quiet annotations attached to this chat by enabled plugins; nil when none.
    public let annotations: [PluginAnnotation]?

    /// One member of a group chat, with their Life party ref and picture when resolved.
    public struct Participant: Decodable, Sendable, Equatable, Identifiable {
        public let name: String
        public let ref: String?
        public let kind: Party.Kind?
        public let picture: Party.Picture?

        public var id: String { ref ?? name }

        public init(name: String, ref: String? = nil, kind: Party.Kind? = nil, picture: Party.Picture? = nil) {
            self.name = name
            self.ref = ref
            self.kind = kind
            self.picture = picture
        }
    }

    /// One member of a merged page, with the capabilities and signals of its own chat.
    public struct Member: Decodable, Sendable, Equatable {
        public let ref: ChatRef
        public let unread: Int
        public let last: ChatCursor
        public let lastIncoming: ChatCursor?
        public let mine: MessageRef?
        public let signals: ChatSignals?
        public let takes: ChatTakes?
        /// This chat in its own app, as the page's `open`; nil where none opens.
        public let open: ChatOpen?

        public var receipt: ChatAct? {
            ChatAct.read(lastIncoming?.id, in: ref, isOn: signals?.readReceipts, isTaken: takes?.readReceipts)
        }
    }

    /// A person and how they notify, his pick; `notify` nil: their network's.
    public struct PersonNotify: Decodable, Sendable, Equatable {
        public let person: String
        public let notify: ChatNotify?
        public let hiddenInLife: Bool?

        public init(person: String, notify: ChatNotify?, hiddenInLife: Bool? = nil) {
            (self.person, self.notify, self.hiddenInLife) = (person, notify, hiddenInLife)
        }
    }
}
