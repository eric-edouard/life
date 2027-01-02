import Foundation
import Wire

extension RequestForOwner {
    public struct Clip: Decodable, Sendable, Equatable {
        public struct Audio: Decodable, Sendable, Equatable {
            public let jobId: String
            public let start: Double
            public let end: Double
        }
        /// The immediately preceding turn from someone else in the same conversation, shown above the clip's transcript
        /// when available so the owner can verify a guess silently.
        public struct Before: Decodable, Sendable, Equatable {
            public let by: String?
            public let text: String

            public init(by: String? = nil, text: String) {
                self.by = by
                self.text = text
            }
        }
        public let at: Date?
        public var timeZone: String?
        public let until: Date?
        public let text: String
        public let audio: Audio?
        /// Its words as the voice server times them (contract `TimedWords`), lit while it plays through `words.spokenIndex(at:)` and `words.ranges(in:)`.
        public let words: [[Int64]]?
        /// A voice's clip: the conversation it was heard in, as Life titles it; nil until Life has read it, and on every
        /// other kind.
        public var conversation: String?
        /// What was said immediately before this clip, when the wire provides it.
        public let before: Before?
        /// Recording + speaker label key (`<jobId> <speakerLabel>`) for excluding outlier clips on a mixed voice card.
        public let voiceKey: String?

        public init(
            at: Date?, timeZone: String?, until: Date?, text: String, audio: Audio?, words: [[Int64]]?,
            conversation: String?, before: Before? = nil, voiceKey: String? = nil
        ) {
            self.at = at
            self.timeZone = timeZone
            self.until = until
            self.text = text
            self.audio = audio
            self.words = words
            self.conversation = conversation
            self.before = before
            self.voiceKey = voiceKey
        }

        /// Whether one of `voices` (their keys) says it.
        public func isOf(_ voices: [String]) -> Bool { voiceKey.map(voices.contains) ?? false }

        /// The clip cut to about `limit` UTF-16 characters of whole words, playing only to the last kept word's end; it
        /// stays whole without word timings or when it already fits.
        public func trimmed(to limit: Int = 90) -> Self {
            guard text.utf16.count > limit else { return self }
            guard let words, let ranges = words.ranges(in: text), !ranges.isEmpty else {
                let cut =
                    text.prefix(limit).lastIndex(of: " ").map { String(text[..<$0]) } ?? String(text.prefix(limit))
                return Self(
                    at: at, timeZone: timeZone, until: until, text: cut, audio: audio, words: nil,
                    conversation: conversation, before: before, voiceKey: voiceKey)
            }
            let kept = max(1, ranges.prefix { $0.location + $0.length <= limit }.count)
            let end = ranges[kept - 1].location + ranges[kept - 1].length
            let shorter = audio.map { clip in
                Audio(jobId: clip.jobId, start: clip.start, end: clip.start + Double(words[kept - 1][1]) / 1000)
            }
            return Self(
                at: at, timeZone: timeZone, until: until, text: (text as NSString).substring(to: end), audio: shorter,
                words: words.prefix(kept).map(\.self), conversation: conversation, before: before, voiceKey: voiceKey)
        }
    }

    /// One line said: who, to whom, when, where, verbatim.
    public struct Said: Decodable, Sendable, Equatable {
        /// An instant, or a day (`2026-10-12`) when only the day is known.
        public let at: String?
        public var timeZone: String?
        public let by: String?
        public let channel: String?
        public let text: String
        public let to: String?
    }

    public struct MatterRef: Decodable, Sendable, Equatable {
        public let id: String
        public let name: String
        /// His mark on the matter: its pill carries a small flag.
        public let important: Bool?
        /// Its icon's key (his pick, else Life's), sent by `read_life_conversation`: the ask row's face when no one is behind it.
        public let icon: String?
        /// The one person or organization the matter is with, on a card's own `matter`; nil when it is with several, no
        /// one, or someone Life only guesses, or from a Life that predates it.
        public let onlyParty: Party?
    }

    /// A `life:` link in `context`: exactly the ref `fetch` opens, and what it names, for its glyph.
    public struct LifeLink: Decodable, Sendable, Equatable {
        /// What a ref names (`RefKind`, `memory/refs.ts`).
        public enum Kind: String, UnknownTolerant, Sendable {
            case appointment, ask, chat, conversation, requestForOwner, episode, file, instruction, matter, message,
                observation, payments, person, slip, turn, unit, visual
            case unknown
        }
        public let ref: String
        public let kind: Kind
    }

    /// A private review/proof file (image or PDF) attached to this request revision for inspection before deciding;
    /// kept separate from outbound `draft.files` and served from `GET /files/<card>/review/<index>`.
    public struct ReviewFile: Decodable, Sendable, Equatable, Identifiable {
        public let index: Int
        public let id: String
        public let name: String
        public let mime: String
        public let size: Int
        public let sha256: String
        public let label: String?
        public let changed: Bool?
        public let optionId: String?
        public let available: Bool?

        public var isPhoto: Bool { mime.hasPrefix("image/") }
        public var isPDF: Bool { mime == "application/pdf" }
        public var isChanged: Bool { changed == true }
        public var isAvailable: Bool { available != false }

        public init(
            index: Int, id: String, name: String, mime: String, size: Int, sha256: String,
            label: String? = nil, changed: Bool? = nil, optionId: String? = nil, available: Bool? = true
        ) {
            self.index = index
            self.id = id
            self.name = name
            self.mime = mime
            self.size = size
            self.sha256 = sha256
            self.label = label
            self.changed = changed
            self.optionId = optionId
            self.available = available
        }
    }

    /// A Contacts card as Life holds it (`contactsCard`, `memory/needs-owner/person-asks.ts`): never a network identity, a card has no chat.
    public struct ContactsCard: Decodable, Sendable, Equatable {
        public let name: String
        public let handles: [String]
    }

    /// Who a person check is about, or the chat a request's draft goes into, as the network shows it (`NetworkIdentity`, `memory/network-identity.ts`).
    public struct NetworkIdentity: Decodable, Sendable, Equatable {
        public struct Newest: Decodable, Sendable, Equatable {
            public let at: Date?
            public let by: String?
            public let text: String?
        }
        /// WhatsApp, iMessage, LINE…
        public let network: String?
        /// The number or id on that network.
        public let handle: String?
        /// The name the network shows for the contact or chat.
        public let shownName: String?
        /// The chat, as `read_chat_history` takes it.
        public let chat: String?
        public let newest: Newest?
        /// The network's own link that opens the chat (`wa.me` for WhatsApp); nil when it has none.
        public let openUrl: URL?
        /// Who Life holds the account to be: a person check's person, or whoever a draft's chat resolves to.
        public let party: Party?
        /// Life only guesses who `party` is, whether or not that guess is asked beside the draft (`confirm`); nil otherwise.
        public let isPartyGuessed: Bool?

        /// Field by field: one Life sends in a shape this build doesn't know is nil, never a failed read.
        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            network = try? c.decodeIfPresent(String.self, forKey: .network)
            handle = try? c.decodeIfPresent(String.self, forKey: .handle)
            shownName = try? c.decodeIfPresent(String.self, forKey: .shownName)
            chat = try? c.decodeIfPresent(String.self, forKey: .chat)
            newest = try? c.decodeIfPresent(Newest.self, forKey: .newest)
            openUrl = (try? c.decodeIfPresent(String.self, forKey: .openUrl)).flatMap { $0.flatMap(URL.init(string:)) }
            party = try? c.decodeIfPresent(Party.self, forKey: .party)
            do {
                isPartyGuessed = try c.decodeIfPresent(Bool.self, forKey: .isPartyGuessed)
            } catch {
                // Unreadable: a guess, so never a wrong face.
                isPartyGuessed = true
            }
        }

        private enum CodingKeys: String, CodingKey {
            case network, handle, shownName, chat, newest, openUrl, party, isPartyGuessed
        }
    }

    /// What a card's answer changes: the facts, matters and pages that rest on it.
    public struct RidesOn: Decodable, Sendable, Equatable {
        public let observations: Int
        public let matters: Int
        public let pages: Int
        /// The matters it rides on, by id; nil from a Life that predates it.
        public let matterIds: [String]?
    }

    /// One step of a plan (`PlanStep`, `memory/owner-requests/request-submission.ts`): who does it, its words, when (a muted second line),
    /// and where it happens: a source as a draft's `channel`, or `payment`, `place`, `file`.
    public struct PlanStep: Decodable, Sendable, Equatable {
        public enum By: String, UnknownTolerant, Sendable {
            case agent, owner
            case unknown
        }
        public let text: String
        public let by: By
        public let when: String?
        public let channel: String?

        /// The row as VoiceOver reads it: who does it, when known, its words, when and where.
        public var spoken: String {
            let who: String? =
                switch by {
                case .owner: "You"
                case .agent: "The agent"
                case .unknown: nil
                }
            return ([who.map { "\($0): \(text)" } ?? text] + [when, channel].compactMap(\.self)).joined(separator: ", ")
        }
    }

    public struct Gathered: Decodable, Sendable, Equatable {
        public let text: String
    }

    /// Plain facts and appearance stamped by Life for a plugin approval card (`wire/plugin-card.ts`).
    public struct PluginCard: Decodable, Sendable, Equatable {
        public enum FactIcon: String, UnknownTolerant, Sendable, Equatable {
            case chat, computer, memory, money, network, tool
            case unknown
        }

        public struct Fact: Decodable, Sendable, Equatable {
            public let icon: FactIcon
            public let title: String
            public let detail: String?

            public init(icon: FactIcon, title: String, detail: String? = nil) {
                self.icon = icon
                self.title = title
                self.detail = detail
            }
        }

        /// What it asks: to add a new plugin, or to turn one on again.
        public enum Asks: String, UnknownTolerant, Sendable, Equatable {
            case add, turnOn
            case unknown
        }

        public let id: String
        public let name: String
        public let asks: Asks
        public let description: String?
        public let appearance: IntegrationAppearance?
        public let facts: [Fact]

        /// What came of his pick; nil for an option this app doesn't know.
        public func outcome(of option: String) -> String? {
            switch (option, asks) {
            case ("allow", .turnOn): "Turned on"
            case ("deny", .turnOn): "Kept off"
            case ("allow", .add): "Added"
            case ("deny", .add): "Not added"
            default: nil
            }
        }

        public init(
            id: String,
            name: String,
            asks: Asks = .add,
            description: String? = nil,
            appearance: IntegrationAppearance? = nil,
            facts: [Fact]
        ) {
            self.id = id
            self.name = name
            self.asks = asks
            self.description = description
            self.appearance = appearance
            self.facts = facts
        }
    }

    /// A card's step handed off from the phone ("Show on my computer") to Life on his computer.
    public struct ComputerHandoff: Decodable, Sendable, Equatable {
        public enum State: String, UnknownTolerant, Sendable {
            case pending, shown
            case unknown
        }
        public let id: String
        public let title: String
        public let state: State
        public let requestedAt: Date
        public let acknowledgedAt: Date?
        public let nextStep: String?

        public init(
            id: String, title: String, state: State, requestedAt: Date, acknowledgedAt: Date?,
            nextStep: String? = nil
        ) {
            self.id = id
            self.title = title
            self.state = state
            self.requestedAt = requestedAt
            self.acknowledgedAt = acknowledgedAt
            self.nextStep = nextStep
        }
    }

    /// Life's outcome on a step it sees done itself (`doneSeen`, the asks contract): never his answer.
    public struct DoneSeen: Decodable, Sendable, Equatable {
        public enum State: String, UnknownTolerant, Sendable {
            /// One payment of the card's amount whose payee Life can't read as the card's: put to him, his "I've paid" its yes.
            case looking, seen, maybe
            case notFound = "not_found"
            case unknown
        }
        public let state: State
        /// Life's words for it, which win over the phone's.
        public let line: String?
    }
}

extension String {
    /// Where `names` stand in these words as whole words, whatever their case or accents.
    public func ranges(ofNames names: [String]) -> [Range<String.Index>] {
        names.filter { !$0.isEmpty }.flatMap { name in
            var found: [Range<String.Index>] = []
            var from = startIndex
            while let range = range(
                of: name, options: [.caseInsensitive, .diacriticInsensitive], range: from..<endIndex)
            {
                let before = range.lowerBound > startIndex ? self[index(before: range.lowerBound)] : nil
                let after = range.upperBound < endIndex ? self[range.upperBound] : nil
                if !(before?.isLetter ?? false), !(after?.isLetter ?? false) { found.append(range) }
                from = range.upperBound
            }
            return found
        }
    }
}

/// Who he says it is: someone Life knows, or a new name.
public enum Naming: Sendable, Equatable {
    case person(String)
    case name(String)
}

extension String {
    /// The words, trimmed; nil when there are none.
    internal var wordsOrNil: String? {
        let words = trimmingCharacters(in: .whitespacesAndNewlines)
        return words.isEmpty ? nil : words
    }
}

/// An answer icon: each key Life sends (`ANSWER_ICONS`, `apps/server/src/records/answer-icon.ts`: `LifesEnumsTests`
/// requests), with its SF Symbol; `agent` is the asking agent's mark, drawn by the app. A key this build doesn't know
/// draws nothing.
public enum AnswerIcon: String, UnknownTolerant, Sendable {
    case send, done, agent, start, no, later, drop, open, person, people, organization, link, hide, date, place
    case addToCalendar = "add_to_calendar"
    case unknown

    /// The SF Symbol; nil for `agent` (the app draws the agent's mark) and for a key it doesn't know.
    public var symbol: String? {
        switch self {
        case .send: "paperplane"
        case .addToCalendar: "calendar.badge.plus"
        case .done: "checkmark"
        case .start: "play.fill"
        case .no: "xmark"
        case .later: "clock"
        case .drop: "trash"
        case .open: "arrow.up.right"
        case .person: "person"
        case .people: "person.2"
        case .organization: "building.2"
        case .link: "link"
        case .hide: "eye.slash"
        case .date: "calendar"
        case .place: "mappin"
        case .agent, .unknown: nil
        }
    }
}
