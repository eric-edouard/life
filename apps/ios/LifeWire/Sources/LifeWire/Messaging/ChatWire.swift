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

/// A call in a chat: how long in seconds (nil while unknown), video or voice, missed/unanswered.
public struct ChatCall: Decodable, Sendable, Equatable {
    public let seconds: Int?
    public let video: Bool
    public let missed: Bool

    public init(seconds: Int?, video: Bool, missed: Bool) {
        (self.seconds, self.video, self.missed) = (seconds, video, missed)
    }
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

/// A quiet, read-only annotation attached to an entity by an owner-installed plugin.
public struct PluginAnnotation: Codable, Hashable, Sendable {
    public enum Tone: String, Codable, Hashable, Sendable, UnknownTolerant {
        case neutral, info, caution, warning, unknown
    }

    /// Optional 1-tap action that proposes an approval card via `POST /plugins/propose-action`.
    public struct Action: Codable, Hashable, Sendable {
        /// Arbitrary JSON value preserved verbatim for `params`.
        public enum ParamValue: Codable, Hashable, Sendable {
            case string(String)
            case int(Int)
            case double(Double)
            case bool(Bool)
            case array([ParamValue])
            case object([String: ParamValue])
            case null

            public init(from decoder: any Decoder) throws {
                let c = try decoder.singleValueContainer()
                if c.decodeNil() {
                    self = .null
                } else if let b = try? c.decode(Bool.self) {
                    self = .bool(b)
                } else if let i = try? c.decode(Int.self) {
                    self = .int(i)
                } else if let d = try? c.decode(Double.self) {
                    self = .double(d)
                } else if let s = try? c.decode(String.self) {
                    self = .string(s)
                } else if let a = try? c.decode([ParamValue].self) {
                    self = .array(a)
                } else if let o = try? c.decode([String: ParamValue].self) {
                    self = .object(o)
                } else {
                    self = .null
                }
            }

            public func encode(to encoder: any Encoder) throws {
                var c = encoder.singleValueContainer()
                switch self {
                case .string(let v): try c.encode(v)
                case .int(let v): try c.encode(v)
                case .double(let v): try c.encode(v)
                case .bool(let v): try c.encode(v)
                case .array(let v): try c.encode(v)
                case .object(let v): try c.encode(v)
                case .null: try c.encodeNil()
                }
            }
        }

        public let action: String
        public let label: String
        public let params: [String: ParamValue]?

        public init(action: String, label: String, params: [String: ParamValue]? = nil) {
            (self.action, self.label, self.params) = (action, label, params)
        }
    }

    public let pluginId: String
    public let label: String
    public let tone: Tone
    public let symbol: String?
    public let detail: String?
    public let action: Action?

    public init(
        pluginId: String, label: String, tone: Tone = .neutral, symbol: String? = nil, detail: String? = nil,
        action: Action? = nil
    ) {
        (self.pluginId, self.label, self.tone, self.symbol, self.detail, self.action) =
            (pluginId, label, tone, symbol, detail, action)
    }
}

/// Response from `POST /plugins/propose-action` after submitting an owner approval card.
public struct PluginActionProposalResponse: Decodable, Hashable, Sendable {
    public let id: String
    public let ok: Bool
    public let title: String?

    public init(id: String, ok: Bool, title: String? = nil) {
        (self.id, self.ok, self.title) = (id, ok, title)
    }
}

/// A message as its chat page shows it (glossary "chat message"), his deletions already applied.
public struct ChatMessage: Decodable, Sendable, Equatable, RunItem {
    public var senderRef: String { fromMe ? "me" : sender?.ref ?? sender?.name ?? "" }
    public var isOwner: Bool { fromMe }
    /// The wire gives a chat message no zone: its day is the phone's.
    public var timeZone: String? { nil }

    public enum Kind: String, UnknownTolerant, Sendable {
        case text, photo, video, voice, sticker, gif, file, link, call, system
        case unknown
    }

    public enum Delivery: String, UnknownTolerant, Sendable {
        case sent, delivered, read
        case unknown
    }

    /// Who wrote it, as Life knows them; nil for his own.
    public struct Sender: Decodable, Sendable, Equatable {
        public let ref: String?
        public let name: String
        /// Nil: no one known.
        public let partyKind: Party.Kind?
        public let picture: ChatPicture?
    }

    public struct Edited: Decodable, Sendable, Equatable {
        public let at: Date
        public let versions: Int
        /// The edit time is when Life saw the version, not when it was made.
        public let approximate: Bool
    }

    /// Its sender deleted it for everyone, at `at`; its text is still what the archive kept.
    public struct Deleted: Decodable, Sendable, Equatable {
        public let at: Date
    }

    /// A voice note's transcript: `pending` until Life heard it, `unavailable` when the note isn't on the Mac. Its word
    /// times come on play (`read_voice_note_transcript`).
    public struct Voice: Decodable, Sendable, Equatable {
        public enum State: String, UnknownTolerant, Sendable {
            /// Its words are coming.
            case pending
            case ready
            /// Heard, and nobody speaks in it.
            case noSpeech = "no_speech"
            /// It can't be written down; Life won't try again.
            case failed
            /// Its recording isn't on his computer.
            case unavailable
            /// From before Life wrote them down.
            case notTranscribed = "not_transcribed"
            case unknown
        }

        public let state: State
        public let transcript: String?
        /// Nil until Life measures it: the player reads it off the note.
        public let durationMs: Int64?
    }

    /// Its words in his language, made on his computer (glossary "message translation"): `text` once made, `pending` while
    /// it is coming.
    public struct Translation: Decodable, Sendable, Equatable {
        /// The language it is in, a BCP 47 code.
        public let into: String
        public let text: String?
        public let pending: Bool?

        public init(into: String, text: String?, pending: Bool? = nil) {
            (self.into, self.text, self.pending) = (into, text, pending)
        }
    }

    public let id: MessageRef
    /// Its own chat (on a merged page, one of the person's chats).
    public let chat: ChatRef
    public let at: Date
    public let fromMe: Bool
    public let sender: Sender?
    public let kind: Kind
    public let text: String
    public let cut: Bool?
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
    public let voice: Voice?
    /// Nil: nothing to translate, or it can't be for now.
    public let translation: Translation?
    /// Nil: all of it can be shown.
    public let unavailable: Unavailable?
    /// The street addresses in `text`, as written (glossary "message address"); nil: none.
    public let addresses: [String]?
    /// Quiet annotations attached to this message by enabled plugins; nil when none.
    public let annotations: [PluginAnnotation]?
    /// His hide in Life: shown only when "Show hidden messages" is on.
    public var hidden: Bool

    /// An emoji someone else put on it since it was `before`; nil: none.
    public func newReaction(since before: ChatMessage) -> String? {
        func others(_ message: ChatMessage) -> [String: Int] {
            Dictionary(message.reactions.map { ($0.key, $0.count - ($0.mine ? 1 : 0)) }, uniquingKeysWith: +)
        }
        let had = others(before)
        return others(self).first { $0.value > had[$0.key, default: 0] }?.key
    }

    /// What Life can't show of it, and why: said in its place, never its `text`.
    public struct Unavailable: Decodable, Sendable, Equatable {
        public enum Kind: String, UnknownTolerant, Sendable {
            case photo, video, voice, sticker, file, location, message
            case unknown
        }
        public enum Reason: String, UnknownTolerant, Sendable {
            case viewOnce = "view-once"
            case expired, undecryptable, withheld, unsupported, failed
            case unknown
        }

        public let kind: Kind
        public let reason: Reason

        /// "View-once photo", "Photo no longer available", "Location": what it is, in a line.
        public var line: String {
            let what =
                switch kind {
                case .photo: "Photo"
                case .video: "Video"
                case .voice: "Voice message"
                case .sticker: "Sticker"
                case .file: "File"
                case .location: "Location"
                case .message, .unknown: "Message"
                }
            return switch reason {
            case .viewOnce: "View-once \(what.lowercased())"
            case .expired: "\(what) no longer available"
            case .undecryptable: "Waiting for this message"
            case .failed: "\(what) didn’t come through"
            case .withheld, .unsupported, .unknown:
                kind == .message || kind == .unknown ? "Life can’t show this message" : what
            }
        }
    }

    /// The words he may read translated: text, else a voice note's transcript (theirs or his own in another language).
    public var translatable: String? {
        let words = text.isEmpty ? voice?.transcript ?? "" : text
        return words.isEmpty || unavailable != nil ? nil : words
    }
}

/// Where a chat was read through (glossary "read through"): his point (the later of the network's and Life's), and the
/// newest of his messages the other side read and received (1:1 only). Nil on a merged page, whose members carry theirs.
public struct ReadThrough: Decodable, Sendable, Equatable {
    public let mine: MessageRef?
    public let theirs: MessageRef?
    public let delivered: MessageRef?
}

/// `read_messaging_chat_page`: one chat's messages, or a person's chats merged, newest first.
public struct ChatPage: Decodable, Sendable, Equatable {
    /// One visible draft card of the page's chats, whole (`drafts[]`): the stored draft, every option with its marks,
    /// and the `cardVersion` an answer names. The same card the card page, the matter page and the notification show.
    public struct DraftCard: Decodable, Sendable, Equatable, Identifiable {
        public let requestForOwner: String
        public let cardVersion: String
        public let at: Date?
        public let title: String?
        public let question: String?
        public let context: String?
        public let deadline: Date?
        /// The draft as stored; nil when this build can't read it (then the card page draws it).
        public let draft: RequestForOwner.Draft?
        public let matter: String?
        public let multiSelect: Bool
        /// Why an earlier card's run stopped, on the card that holds its rest.
        public let notSent: String?
        /// His last Send of this very card that did not go (`RequestForOwner.notSent`).
        public let failedSend: RequestForOwner.NotSent?
        public let options: [RequestForOwner.Option]
        public let remainderOf: String?
        /// When he last wrote its words himself; nil when never.
        public let handEditedAt: String?
        /// The bubbles (by index) whose words are his own.
        public let bubblesByOwner: [Int]
        /// The end of his Later on it; nil when not put off.
        public let laterUntil: Date?
        /// As the card's own (`RequestForOwner.sendAt`, `scheduledFor`).
        public let sendAt: Date?
        public let scheduledFor: Date?
        /// When a one-tap Later would bring it back, Life's choice; nil: no Later on it (SHARED-RULES §11).
        public let askAgainAt: Date?
        /// Its quick edits ("Shorter", "Warmer"); a tap answers this card with `revise` (empty: none, or unreadable).
        public let edits: [String]
        /// His change being answered (`answer_request_for_owner` `revise`); nil when none, or unreadable.
        public let revision: RequestForOwner.Revision?
        /// Life's own rule for whether his change can go to its asker (an agent's draft); false when not said.
        public let isRevisable: Bool
        /// Life only guesses who it goes to: every line naming them shows "~ " before the name, as on its card.
        public let isRecipientGuessed: Bool
        /// It asks him to pay (Life's `isPaymentOf`): its Drop says the debt stays owed, as on its card.
        public let isPayment: Bool
        /// Quiet annotations attached to this draft by enabled plugins.
        public let annotations: [PluginAnnotation]

        public var id: String { requestForOwner }

        /// Whether he can ask Life to redo its draft (`revise`): an agent's draft, not his typed card, not while redone.
        public var canRevise: Bool { isRevisable && draft != nil && revision?.state != .redoing }

        /// His newest change first: `sent`, his words still on their way, then Life's `revision`; nil when none.
        public func change(sent: String?) -> RequestForOwner.DraftChange? {
            if let sent { return .init(words: sent, state: .redoing) }
            return revision.map { .init(words: $0.words, state: $0.state == .notChanged ? .notChanged : .redoing) }
        }

        private enum CodingKeys: String, CodingKey {
            case requestForOwner, cardVersion, at, title, question, context, deadline, draft, matter, multiSelect,
                notSent, failedSend, options, remainderOf, handEditedAt, bubblesByOwner, laterUntil, askAgainAt, edits,
                revision,
                isRevisable, isRecipientGuessed, isPayment, annotations, sendAt, scheduledFor
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            requestForOwner = try c.decode(String.self, forKey: .requestForOwner)
            cardVersion = try c.decode(String.self, forKey: .cardVersion)
            at = try c.decodeIfPresent(Date.self, forKey: .at)
            title = try c.decodeIfPresent(String.self, forKey: .title)
            question = try c.decodeIfPresent(String.self, forKey: .question)
            context = try c.decodeIfPresent(String.self, forKey: .context)
            deadline = try c.decodeIfPresent(Date.self, forKey: .deadline)
            // A draft shape this build doesn't know is no draft here, never a failed page.
            draft = try? c.decodeIfPresent(RequestForOwner.Draft.self, forKey: .draft)
            matter = try c.decodeIfPresent(String.self, forKey: .matter)
            multiSelect = try c.decodeIfPresent(Bool.self, forKey: .multiSelect) ?? false
            notSent = try c.decodeIfPresent(String.self, forKey: .notSent)
            failedSend = Self.tolerant { try c.decodeIfPresent(RequestForOwner.NotSent.self, forKey: .failedSend) }
            options = try c.decodeIfPresent([RequestForOwner.Option].self, forKey: .options) ?? []
            remainderOf = try c.decodeIfPresent(String.self, forKey: .remainderOf)
            handEditedAt = try c.decodeIfPresent(String.self, forKey: .handEditedAt)
            bubblesByOwner = try c.decodeIfPresent([Int].self, forKey: .bubblesByOwner) ?? []
            laterUntil = try c.decodeIfPresent(Date.self, forKey: .laterUntil)
            askAgainAt = try c.decodeIfPresent(Date.self, forKey: .askAgainAt)
            sendAt = try c.decodeIfPresent(Date.self, forKey: .sendAt)
            scheduledFor = try c.decodeIfPresent(Date.self, forKey: .scheduledFor)
            // Optional and tolerant: a shape this build doesn't know is none, never a failed page.
            edits = Self.tolerant { try c.decodeIfPresent([String].self, forKey: .edits) } ?? []
            revision = Self.tolerant { try c.decodeIfPresent(RequestForOwner.Revision.self, forKey: .revision) }
            isRevisable = Self.tolerant { try c.decodeIfPresent(Bool.self, forKey: .isRevisable) } ?? false
            isRecipientGuessed =
                Self.tolerant { try c.decodeIfPresent(Bool.self, forKey: .isRecipientGuessed) } ?? false
            isPayment = Self.tolerant { try c.decodeIfPresent(Bool.self, forKey: .isPayment) } ?? false
            annotations = Self.tolerant { try c.decodeIfPresent([PluginAnnotation].self, forKey: .annotations) } ?? []
        }

        /// A value this build can't read is none.
        private static func tolerant<T>(_ read: () throws -> T?) -> T? {
            do { return try read() } catch { return nil }
        }

        public init(
            requestForOwner: String, cardVersion: String, draft: RequestForOwner.Draft?,
            options: [RequestForOwner.Option], matter: String? = nil, title: String? = nil,
            handEditedAt: String? = nil, askAgainAt: Date? = nil, edits: [String] = [],
            revision: RequestForOwner.Revision? = nil,
            isRevisable: Bool = false, isRecipientGuessed: Bool = false, isPayment: Bool = false,
            annotations: [PluginAnnotation] = [], failedSend: RequestForOwner.NotSent? = nil,
            sendAt: Date? = nil, scheduledFor: Date? = nil
        ) {
            (self.sendAt, self.scheduledFor) = (sendAt, scheduledFor)
            self.failedSend = failedSend
            (self.requestForOwner, self.cardVersion, self.draft, self.options, self.matter, self.title) = (
                requestForOwner, cardVersion, draft, options, matter, title
            )
            self.handEditedAt = handEditedAt
            (at, question, context, deadline, multiSelect, notSent, remainderOf) = (
                nil, nil, nil, nil, false, nil, nil
            )
            (bubblesByOwner, laterUntil, self.askAgainAt) = ([], nil, askAgainAt)
            (self.edits, self.revision, self.isRevisable) = (edits, revision, isRevisable)
            (self.isRecipientGuessed, self.isPayment, self.annotations) = (isRecipientGuessed, isPayment, annotations)
        }
    }

    public let chat: ChatPageChat
    public let messages: [ChatMessage]
    /// Older and newer pages' cursors; nil where nothing is left that way.
    public let earlier: String?
    public let later: String?
    /// Server-owned live-edge cursor for incremental arrivals, including when no newer page exists.
    public let resume: String?
    /// The archive's first message is on this page.
    public let isStart: Bool
    public let readThrough: ReadThrough
    /// Every visible draft card of the page's chats (a person page: every network's), whole.
    @DefaultEmpty public var drafts: [DraftCard]
}

extension ChatPage: ParsedRead {}

/// `read_message_versions`: an edited message's texts, oldest first, the last its current text.
public struct MessageVersions: Decodable, Sendable, Equatable {
    public struct Version: Decodable, Sendable, Equatable {
        public let at: Date
        public let text: String
    }

    public let versions: [Version]
}

extension MessageVersions: ParsedRead {}
