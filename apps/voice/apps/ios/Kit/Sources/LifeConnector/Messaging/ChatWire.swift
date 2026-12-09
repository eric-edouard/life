import Foundation
import Wire

// The Messaging tab's wire (spec §4): the Mac's chat reads as Life's server writes them (`host/chat-list.ts`,
// `host/chat-page.ts`, `host/http/tools/messaging-tools.ts`, `host/chat-changes.ts`), decoded as they come. Kit decides
// nothing here; the stores and screens read these. Every enum tolerates a value it does not know (`UnknownTolerant`),
// and `lifesEnumsAreTheServers` holds each to the server's.

/// A keyset position in one chat: a message's instant and its ref.
public struct ChatCursor: Decodable, Sendable, Equatable {
    public let at: Date
    public let id: MessageRef
}

/// A chat's or a person's picture: its own (`id`, read through `read_person_pictures`), else a group's members stacked
/// (at most 3, then how many more).
public enum ChatPicture: Decodable, Sendable, Equatable {
    case one(String)
    case stack([String], more: Int)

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

/// Whether a messaging network can be read and sent through now (glossary "network reach"), as `networkReachOf` maps
/// its integration's state. Mac asleep is never one: that is the phone's out of reach.
public struct NetworkReach: Decodable, Sendable, Equatable {
    public enum State: String, UnknownTolerant, Sendable {
        case ok, down
        case signedOut = "signed_out"
        case unknown
    }

    public let state: State
    /// Why it is not ok, in words.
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

/// One network on the chat list: its reach, its name in words, and the unread messages its chats hold (the filter
/// chips' number, never the badge); and what Settings → Messaging shows of it: his notify mark on it (nil: on, the
/// default), his two signals switches and which of them it takes at all.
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

    public init(readReceipts: Bool, typing: Bool) {
        (self.readReceipts, self.typing) = (readReceipts, typing)
    }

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
    var settingKey: String { "messaging.\(rawValue)" }
}

/// Life-only chat marks as a row shows them (glossary "chat marks"): never the network's.
public struct ChatMarks: Decodable, Sendable, Equatable {
    /// Its order among his pinned chats (1 the top), nil when not pinned.
    public internal(set) var pinned: Int?
    public internal(set) var mutedUntil: ChatMute?
    public internal(set) var archived: Bool
    public internal(set) var markedUnread: Bool
    /// How it notifies, its own pick; nil: it follows its person's, then its network's (§8.2).
    public internal(set) var notify: ChatNotify?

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

    /// One chat of a merged row (or of a merged page's `chat.merged`): its own unread, newest and newest incoming.
    public struct Member: Decodable, Sendable, Equatable {
        public let ref: ChatRef
        public let unread: Int
        public let last: ChatCursor
        public let lastIncoming: ChatCursor?
        /// Where he read it through (a merged page only, `read_chat_page`), nil on the list.
        public let mine: MessageRef?
        /// His read receipts switch for its network, and whether it takes one now; nil from an older Life.
        public let signals: ReadReceipts?
        public let takes: ReadReceipts?
    }

    /// A chat's open card, as its row previews it.
    public struct Draft: Decodable, Sendable, Equatable {
        public let decision: String
        public let by: ChatDraftBy
        public let preview: String
    }

    /// Nil on a merged row, which names its `person` and `merged` chats instead.
    public let ref: ChatRef?
    public let person: String?
    /// The newest chat's source on a merged row.
    public let source: String
    public let name: String
    public let picture: ChatPicture?
    public let isGroup: Bool
    /// How many people are in it, him included.
    public let members: Int
    public let last: Last
    /// Its newest message from someone else, for a receipt from the list.
    public let lastIncoming: ChatCursor?
    /// His read receipts switch for its network, and whether it takes one now (a merged row: its newest chat's, each
    /// member its own); nil from an older Life.
    public let signals: ReadReceipts?
    public let takes: ReadReceipts?
    public let marks: ChatMarks
    public let network: NetworkMarks
    public let merged: [Member]?
    public let unread: Int
    public let unreadFrom: UnreadFrom
    public let draft: Draft?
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
    /// Who reads it; nil from an older Life.
    public let owner: Owner?

    /// The owner as the list's caller: his languages (nil: not known, nothing translated) and whether this sign-in may
    /// send (a sign-in his phone proved over the Mac link).
    public struct Owner: Decodable, Sendable, Equatable {
        public let languages: [String]?
        public let sendsFromHere: Bool
    }
}

extension ChatList: ParsedRead, VersionedRead {}

/// What a chat can take (`ChatTakes`, `sources/contract.ts`): a file, mentions, reactions (any, or only these), replies.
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
    /// Its network shows his typing (`act_in_chat typing`); nil: an older Life's, never.
    public let typing: Bool?
    /// It takes his read receipt now (`act_in_chat read`); nil: an older Life's, never.
    public let readReceipts: Bool?
    /// Edit of his own message; nil: never.
    public let edit: Window?
    /// Unsend of his own message; nil: never.
    public let unsend: Window?

    public init(
        file: Bool, mentions: Bool, reaction: Reactions, reply: Bool, typing: Bool?, edit: Window? = nil,
        unsend: Window? = nil, readReceipts: Bool? = nil
    ) {
        (self.file, self.mentions, self.reaction, self.reply, self.typing, self.edit, self.unsend) =
            (file, mentions, reaction, reply, typing, edit, unsend)
        self.readReceipts = readReceipts
    }

    private enum Keys: String, CodingKey { case file, mentions, reaction, reply, typing, readReceipts, edit, unsend }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        file = try c.decode(Bool.self, forKey: .file)
        mentions = try c.decode(Bool.self, forKey: .mentions)
        reaction = try c.decode(Reactions.self, forKey: .reaction)
        reply = try c.decode(Bool.self, forKey: .reply)
        typing = try c.decodeIfPresent(Bool.self, forKey: .typing)
        readReceipts = try c.decodeIfPresent(Bool.self, forKey: .readReceipts)
        edit = try? c.decodeIfPresent(Window.self, forKey: .edit)
        unsend = try? c.decodeIfPresent(Window.self, forKey: .unsend)
    }
}

/// A chat page's head: one chat, or (merged) one person with each of their chats.
public struct ChatPageChat: Decodable, Sendable, Equatable {
    /// Nil on a merged page, which names its `person`.
    public let ref: ChatRef?
    public let person: String?
    public let name: String
    public let isGroup: Bool
    public let members: Int
    public let picture: ChatPicture?
    /// Its network's reach (a merged page: its newest chat's).
    public let networkReach: NetworkReach
    /// Its Life-only marks; a merged page's folded as its row's.
    public let marks: ChatMarks
    /// Nil on a merged page and where the source can't send.
    public let takes: ChatTakes?
    /// A merged page's chats, each with its own read point.
    public let merged: [ChatRow.Member]?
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

    /// A person and how they notify, his pick; `notify` nil: their network's.
    public struct PersonNotify: Decodable, Sendable, Equatable {
        public let person: String
        public let notify: ChatNotify?
    }
}

/// A message's file as a chat page serves it, fetched by its sealed `token` from `/chat-files` (glossary "chat file
/// token"); never a Mac path. `present` false: the source keeps it elsewhere (iCloud).
public struct ChatFile: Decodable, Sendable, Equatable {
    public enum Kind: String, UnknownTolerant, Sendable {
        case photo, video, voice, gif, sticker, file
        case unknown
    }

    public let token: String
    public let kind: Kind
    public let mime: String
    public let name: String?
    public let size: Int?
    public let width: Int?
    public let height: Int?
    public let present: Bool
}

/// A sticker, and the form the phone asks `/chat-files` for (`form`, §4.4): set from the file's own type on the Mac.
public struct Sticker: Decodable, Sendable, Equatable {
    public enum Format: String, UnknownTolerant, Sendable {
        /// PNG, WebP, GIF or APNG: `form=full`, decoded by ImageIO.
        case image
        /// A WebM sticker: `form=playable`, a looping mp4.
        case video
        /// `.tgs` or `.was`: `form=lottie`.
        case lottie
        /// Nothing the phone draws: its `alt` stands in.
        case unknown
    }

    public let format: Format
    public let animated: Bool
    /// The emoji it stands for, shown when it can't be drawn.
    public let alt: String?
    public let token: String
}

/// A call line in a chat: how long (nil while unknown), video or voice, missed.
public struct ChatCall: Decodable, Sendable, Equatable {
    public let seconds: Int?
    public let video: Bool
    public let missed: Bool
}

/// One emoji on a message (glossary "chat reaction"): how many put it, whether he did, and who ("You" for him).
public struct ChatReaction: Decodable, Sendable, Equatable {
    public let key: String
    public let count: Int
    public let mine: Bool
    public let names: [String]
}

/// The message one replies to: its shown text, its sender and kind, or gone ("Deleted").
public struct ReplyTo: Decodable, Sendable, Equatable {
    public let id: MessageRef
    public let gone: Bool
    public let senderName: String?
    public let kind: ChatMessage.Kind?
    /// Nil when its text was cut or it is gone.
    public let preview: String?

    private enum Keys: String, CodingKey { case id, gone, senderName, kind, preview }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        id = try c.decode(MessageRef.self, forKey: .id)
        gone = try c.decodeIfPresent(Bool.self, forKey: .gone) ?? false
        senderName = try c.decodeIfPresent(String.self, forKey: .senderName)
        kind = try c.decodeIfPresent(ChatMessage.Kind.self, forKey: .kind)
        preview = try c.decodeIfPresent(String.self, forKey: .preview)
    }
}

/// A link's preview on a message; `image` a chat file token.
public struct LinkPreview: Decodable, Sendable, Equatable {
    public let url: String?
    public let title: String?
    public let description: String?
    public let image: String?
}

/// A message as its chat page shows it (glossary "chat message"), his deletions already applied.
public struct ChatMessage: Decodable, Sendable, Equatable {
    public enum Kind: String, UnknownTolerant, Sendable {
        case text, photo, video, voice, sticker, gif, file, link, call, system
        case unknown
    }

    /// How far one of his messages went.
    public enum Delivery: String, UnknownTolerant, Sendable {
        case sent, delivered, read
        case unknown
    }

    /// Who wrote it, as Life knows them; nil for his own.
    public struct Sender: Decodable, Sendable, Equatable {
        public let ref: String?
        public let name: String
        public let picture: ChatPicture?
    }

    public struct Edited: Decodable, Sendable, Equatable {
        /// The newest version's edit time.
        public let at: Date
        /// How many versions there are (the texts: `read_message_versions`).
        public let versions: Int
        /// The edit time is when Life saw the version, not when it was made.
        public let approximate: Bool
    }

    /// Its sender deleted it for everyone, at `at`; its text is still what the archive kept.
    public struct Deleted: Decodable, Sendable, Equatable {
        public let at: Date
    }

    /// A voice note's transcript: `pending` until Life heard it, `unavailable` when the note isn't on the Mac. Its word
    /// times come on play (`read_voice_note_words`).
    public struct Voice: Decodable, Sendable, Equatable {
        public enum State: String, UnknownTolerant, Sendable {
            case pending, ready, unavailable
            case unknown
        }

        public let state: State
        public let transcript: String?
        /// Nil until Life measures it: the player reads it off the note.
        public let durationMs: Int64?
    }

    public let id: MessageRef
    /// Its own chat (on a merged page, one of the person's chats).
    public let chat: ChatRef
    public let at: Date
    public let fromMe: Bool
    public let sender: Sender?
    public let kind: Kind
    public let text: String
    public let edited: Edited?
    public let deleted: Deleted?
    public let replyTo: ReplyTo?
    public let reactions: [ChatReaction]
    public let files: [ChatFile]
    public let link: LinkPreview?
    public let sticker: Sticker?
    public let call: ChatCall?
    public let delivery: Delivery?
    /// The card whose send this message is: his composer's bubble for it stands in for it until it shows here.
    public let sentByCard: String?
    /// A voice note's words as Life heard them; nil for any other message.
    public let voice: Voice?
    /// His delete for me: shown only when "Show hidden messages" is on.
    public internal(set) var hidden: Bool
}

/// Where a chat was read through (glossary "read through"): his point (the later of the network's and Life's), and the
/// newest of his messages the other side read and received (1:1 only). Nil on a merged page, whose members carry theirs.
public struct ReadThrough: Decodable, Sendable, Equatable {
    public let mine: MessageRef?
    public let theirs: MessageRef?
    public let delivered: MessageRef?
}

/// `read_chat_page`: one chat's messages, or a person's chats merged, newest first.
public struct ChatPage: Decodable, Sendable, Equatable {
    /// A chat's open card, as its page draws it.
    public struct Draft: Decodable, Sendable, Equatable {
        public let decision: String
        public let by: ChatDraftBy
        public let bubbles: [String]
        public let onMessage: String?
        /// Each bubble in his language, when the chat's is translated for him.
        public let translations: [String]?
        /// Why his send of it stopped ("Ben wrote since"); nil: never tried, or going.
        public let notSent: String?
        /// The card whose stopped bubbles this one holds.
        public let remainderOf: String?
        /// Its answers, drawn under it with no `read_thread` (a cold launch, a remainder card no thread shows); nil
        /// from an older Life.
        public let options: [Decision.Option]?
        /// The matter his words on it go to while he changes it (its worker hears them); nil off a matter.
        public let matter: String?
        /// Its one emoji when it is a reaction, which has no words to change.
        public let reaction: String?

        /// Whether he can write its words himself: any draft with words, never a reaction.
        public var canHandEdit: Bool { reaction == nil && !bubbles.isEmpty }
        /// The id of the answer that sends it, as drafted or as he changed it.
        public var sendOption: String? { options?.first { $0.outgoing == true }?.id }
    }

    public let chat: ChatPageChat
    public let messages: [ChatMessage]
    /// Older and newer pages' cursors; nil where nothing is left that way.
    public let earlier: String?
    public let later: String?
    /// The archive's first message is on this page.
    public let isStart: Bool
    public let readThrough: ReadThrough
    public let draft: Draft?
}

extension ChatPage: ParsedRead {}

/// `search_chat_messages`: the chats named like the words (at most 5), then the messages holding them, newest first.
public struct ChatSearch: Decodable, Sendable, Equatable {
    public struct Chat: Decodable, Sendable, Equatable {
        public let ref: ChatRef
        public let name: String
        public let source: String
        public let picture: ChatPicture?
    }

    public struct Hit: Decodable, Sendable, Equatable {
        public struct Message: Decodable, Sendable, Equatable {
            public let id: MessageRef
            public let at: Date
            public let fromMe: Bool
            public let senderName: String?
            /// The matched words between `\u{2}` and `\u{3}` (`ChatSnippet.runsOf`).
            public let snippet: String
        }

        public let chat: Chat
        public let message: Message
    }

    public let chats: [Chat]
    public let hits: [Hit]
    public let earlier: String?
}

extension ChatSearch: ParsedRead {}

/// A search hit's snippet as runs: the matched words bold, everything else as written (a literal `<mark>` is text).
public enum ChatSnippet {
    public struct Run: Sendable, Equatable {
        public let text: String
        public let isMatch: Bool

        public init(_ text: String, isMatch: Bool) {
            self.text = text
            self.isMatch = isMatch
        }
    }

    /// `\u{2}` opens a match and `\u{3}` closes it (FTS5 `snippet()`); an unclosed match runs to the end.
    public static func runsOf(_ snippet: String) -> [Run] {
        var runs: [Run] = []
        var text = ""
        var isMatch = false
        for c in snippet {
            guard c == "\u{2}" || c == "\u{3}" else {
                text.append(c)
                continue
            }
            if !text.isEmpty { runs.append(Run(text, isMatch: isMatch)) }
            text = ""
            isMatch = c == "\u{2}"
        }
        if !text.isEmpty { runs.append(Run(text, isMatch: isMatch)) }
        return runs
    }
}

/// `read_message_versions`: an edited message's texts, oldest first, the last its current text.
public struct MessageVersions: Decodable, Sendable, Equatable {
    public struct Version: Decodable, Sendable, Equatable {
        public let at: Date
        public let text: String
    }

    public let versions: [Version]
}

extension MessageVersions: ParsedRead {}

/// How a chat, a person or a network notifies of a draft ready: as usual, quietly, or not at all.
public enum ChatNotify: String, UnknownTolerant, Encodable, Sendable {
    case on, quiet, off
    case unknown
}

/// One change of chat marks (`change_chat_marks`, `ChatMarksChange` in `records/chat-mark.ts`): exactly one scope, and
/// each field absent while untouched. Each applies to every chat listed but `readInLifeThrough`, which each chat carries;
/// `hide` and `unhide` take exactly one chat; a person or a network takes `notify` alone.
public struct ChatMarksChange: Encodable, Sendable, Equatable {
    public enum Scope: Sendable, Equatable {
        /// One chat, or every member chat of a merged row.
        case chats([Chat])
        /// A `person:` ref.
        case person(String)
        /// A network, by its source name.
        case source(String)
    }

    public struct Chat: Encodable, Sendable, Equatable {
        public let chat: ChatRef
        public let readInLifeThrough: MessageRef?

        public init(_ chat: ChatRef, readInLifeThrough: MessageRef? = nil) {
            self.chat = chat
            self.readInLifeThrough = readInLifeThrough
        }
    }

    /// A pin or a mute set, or cleared (`null` on the wire).
    public enum Edit<Value: Encodable & Sendable & Equatable>: Sendable, Equatable {
        case set(Value)
        case clear
    }

    public var scope: Scope
    public var pinned: Edit<Int>?
    public var mutedUntil: Edit<ChatMute>?
    public var archived: Bool?
    public var markedUnread: Bool?
    public var hide: [MessageRef]?
    public var unhide: [MessageRef]?
    /// A level set, or cleared back to the default (its person's, then its network's, then on).
    public var notify: Edit<ChatNotify>?

    public init(
        _ scope: Scope, pinned: Edit<Int>? = nil, mutedUntil: Edit<ChatMute>? = nil, archived: Bool? = nil,
        markedUnread: Bool? = nil, hide: [MessageRef]? = nil, unhide: [MessageRef]? = nil,
        notify: Edit<ChatNotify>? = nil
    ) {
        (self.scope, self.pinned, self.mutedUntil, self.archived) = (scope, pinned, mutedUntil, archived)
        (self.markedUnread, self.hide, self.unhide, self.notify) = (markedUnread, hide, unhide, notify)
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: Key.self)
        switch scope {
        case .chats(let chats): try container.encode(chats, forKey: .chats)
        case .person(let person): try container.encode(person, forKey: .person)
        case .source(let source): try container.encode(source, forKey: .source)
        }
        try Self.encode(pinned, .pinned, in: &container)
        try Self.encode(mutedUntil, .mutedUntil, in: &container)
        try container.encodeIfPresent(archived, forKey: .archived)
        try container.encodeIfPresent(markedUnread, forKey: .markedUnread)
        try container.encodeIfPresent(hide, forKey: .hide)
        try container.encodeIfPresent(unhide, forKey: .unhide)
        try Self.encode(notify, .notify, in: &container)
    }

    private static func encode<Value>(
        _ edit: Edit<Value>?, _ key: Key, in container: inout KeyedEncodingContainer<Key>
    ) throws {
        switch edit {
        case .set(let value): try container.encode(value, forKey: key)
        case .clear: try container.encodeNil(forKey: key)
        case nil: break
        }
    }

    private enum Key: String, CodingKey {
        case chats, person, source, pinned, mutedUntil, archived, markedUnread, hide, unhide, notify
    }
}

/// `change_chat_marks`' answer: each scope's Life-only marks as they now stand, each absent while unset.
public struct ChatMarksResult: Decodable, Sendable, Equatable {
    public struct Scope: Decodable, Sendable, Equatable {
        /// A `chat:`, `person:` or source name.
        public let scope: String
        public let pinned: Int?
        public let mutedUntil: ChatMute?
        public let archived: Bool?
        public let markedUnread: Bool?
        /// The read ids of his hidden messages.
        public let hidden: [String]?
        public let notify: ChatNotify?
    }

    public let marks: [Scope]
}

/// `change_setting`'s answer as the phone reads it: each setting changed, as Life now keeps it. A signal's value is by
/// source (absent: off); an answer without the signal's key (`{}` included) says nothing was kept.
public struct ChatSignalsResult: Decodable, Sendable, Equatable {
    struct Kept: Decodable, Sendable, Equatable {
        let key: String
        let value: [String: Bool]?
    }

    let settings: [Kept]

    public init(from decoder: Decoder) throws { settings = try [Kept](from: decoder) }

    /// Whether Life now keeps `signal` on in `source`'s chats; nil when the answer doesn't name the signal.
    public func isOn(_ signal: ChatSignal, source: String) -> Bool? {
        settings.first { $0.key == signal.settingKey }.map { $0.value?[source] ?? false }
    }
}

/// One `chat.changed` fact of the held poll (`events/poll`): a chat moved. Facts only; the phone re-reads what it shows.
public struct ChatChanged: Decodable, Sendable, Equatable {
    public enum Change: String, UnknownTolerant, Sendable {
        case message, edit, receipt, typing, marks, draft, networkReach
        /// The cursor can't be continued: read everything again.
        case reread
        case unknown
    }

    /// His read point as the other side moved it (a receipt).
    public struct Receipt: Decodable, Sendable, Equatable {
        public let theirs: MessageRef?
        public let delivered: MessageRef?
    }

    public let at: Date
    public let changes: [Change]
    /// Nil for a fact of no one chat (a network reach, a reread).
    public let chat: ChatRef?
    public let source: String?
    /// The chat's newest message, with `message`.
    public let newest: ChatCursor?
    /// With `receipt`.
    public let readThrough: Receipt?
    /// Who is typing now, with `typing` (empty: no one).
    public let typing: [String]?
}

/// The held poll's answer for `chat.changed`: its facts and the cursor to ask past them.
public struct ChatChangedPoll: Decodable, Sendable, Equatable {
    public struct Event: Decodable, Sendable, Equatable {
        public let data: ChatChanged
    }

    public let cursor: String
    public let events: [Event]
    /// More facts wait past `cursor`: poll again at once.
    public let hasMore: Bool
    public let nextPollMs: Int
}
