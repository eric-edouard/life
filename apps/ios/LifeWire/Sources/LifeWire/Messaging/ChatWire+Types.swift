import Foundation
import Wire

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
