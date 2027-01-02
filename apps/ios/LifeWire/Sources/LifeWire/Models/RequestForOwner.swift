import Foundation
import Wire

/// What a request is, for counting and for the card's look (`RequestForOwnerGroup`, `core/request-for-owner-group.ts`).
public enum RequestForOwnerGroup: String, UnknownTolerant, Sendable {
    case ending, name, voice, fix
    case agentQuestion = "agent question"
    case contactsCard = "contacts card"
    case guessedPerson = "guessed person"
    case samePerson = "same person"
    /// Someone of his directory whose Contacts card names an organization of it: "Is X at <organization>?"
    case atOrganization = "at organization"
    /// A matter's open step that is his: it stays open until done, handed over or put off.
    case yourMove = "your move"
    case unknown
}

/// The fields used to show and answer a request (`memory/owner-requests/requests-for-owner.ts`). Fixtures detect missing fields.
public struct RequestForOwner: Decodable, Sendable, Equatable, Identifiable {
    public struct Option: Decodable, Sendable, Equatable {
        /// What his answer must carry besides the option (`CheckOption.takes`, `memory/owner-requests/requests-for-owner.ts`).
        public enum Takes: String, UnknownTolerant, Sendable {
            case person, note
            case personOrName = "person or name"
            case unknown
        }

        /// What tapping a closing option closes in Life (`AnswerClosure`, `memory/owner-requests/requests-for-owner.ts`),
        /// computed before the tap and bound into `cardVersion`.
        public struct Closure: Decodable, Sendable, Equatable {
            public enum Action: String, UnknownTolerant, Sendable {
                case done, drop
                case unknown
            }
            public enum MatterOutcome: String, UnknownTolerant, Sendable {
                case closesMatter = "closes_matter"
                case keepsMatterOpen = "keeps_matter_open"
                case noMatter = "no_matter"
                case unknown
            }
            public struct Matter: Decodable, Sendable, Equatable {
                public let id: String
                public let name: String
            }
            public struct Step: Decodable, Sendable, Equatable {
                public let kind: String
                public let ref: String
                public let text: String
            }
            public struct TodoItem: Decodable, Sendable, Equatable {
                public let ref: String
                public let text: String
            }

            public let action: Action
            public let matter: Matter?
            public let matterOutcome: MatterOutcome
            public let remainingSteps: Int
            public let steps: [Step]
            public let todoItems: [TodoItem]
        }

        public let id: String
        /// His button's words.
        public let label: String
        /// Persisted return time for `not-yet` / `later` options when known (strictly before any future deadline).
        public let askAgainAt: Date?
        /// Pre-tap closure effect bound into `cardVersion`, when this option closes a step or matter.
        public let closes: Closure?
        /// Choosing it sends, pays, books, deletes or changes something.
        public let outgoing: Bool?
        /// His pick of it alone writes the card's `event` need into his calendar, once (`adds`, "Add to calendar").
        public let adds: Bool?
        /// His pick of it alone is his word that he did the step: Life looks for it done (`looks`, "I've paid").
        public let looks: Bool?
        /// A sign-in card's one option: his card's own sign-in form answers it once the site shows him signed in
        /// (`signsIn`, "Sign in"), never his tap alone (`POST /sign-in`).
        public let signsIn: Bool?
        /// An admin command card's one option, "Run once": the card's own form approves it with his computer's password
        /// (`POST /admin/run`), never his tap alone.
        public let runsAdmin: Bool?
        /// Internal to `request_owner_face_id`'s card: his iPhone app runs Face ID (passcode fallback) before
        /// answering with `ownerVerified: true`; never a notification one-tap.
        public let verifiesOwner: Bool?
        /// Internal to `ask_owner_to_unlock_host`'s card, beside `verifiesOwner`: his iPhone app unlocks his computer
        /// (`LifeStore.unlockHost`, its Face ID-signed grant) before answering with `ownerVerified: true`.
        public let unlocksHost: Bool?
        /// Normalized screen rectangle (`0..1` fractions of the active display) to frame when opening `showsComputer`.
        public struct ComputerFocus: Codable, Sendable, Equatable, Hashable {
            public let x: Double
            public let y: Double
            public let width: Double
            public let height: Double

            public init(x: Double, y: Double, width: Double, height: Double) {
                self.x = x
                self.y = y
                self.width = width
                self.height = height
            }

            public var isValid: Bool {
                x.isFinite && y.isFinite && width.isFinite && height.isFinite
                    && x >= 0 && y >= 0 && width > 0 && height > 0
                    && x + width <= 1 && y + height <= 1
            }
        }

        /// "See my computer" on an agent's card: his tap opens his computer's screen here and answers nothing, so the
        /// card waits for him, or for its agent to see it is done.
        public let showsComputer: Bool?
        /// Optional normalized screen bounds (`0..1`) to zoom/center when opening `showsComputer`.
        public let computerFocus: ComputerFocus?
        public let takes: Takes?
        /// His pick of it, alone and with no words, is his word that the card's step or matter is done: Life writes an
        /// `outdated` correction no code unsays, so the phone holds it for Undo wherever the card is shown.
        public let ends: Ends?
        /// Whether this option is an asker's plain no (`isPlainNoOf`: drop/skip/cancel/no/etc., never a put-off role or
        /// Life's `no-reply` role), set on every submitted request card so clients never guess from ids; on multi-select
        /// cards it answers alone.
        public let plainNo: Bool?
        /// Server-decided proof-review mark, emitted on every option only on cards with `reviewFiles`.
        /// Nil on a card with `reviewFiles` (older computer) fails closed and counts as requiring proof.
        public let requiresProofReview: Bool?
        /// Life's own Discard on a draft: only the draft goes. Nothing is sent, the reply stays owed and its matter stays
        /// Life's.
        public let discards: Bool?

        public enum Ends: String, UnknownTolerant, Sendable {
            case step, matter
            case unknown
        }

        /// What a plan card's option is to his app (`role`): the start of the plan, or its decline.
        public let role: Role?

        /// Its answer icon (`answerIconOf`, `records/answer-icon.ts`): Life's act where Life acts, else the asker's pick.
        public let icon: AnswerIcon?

        /// What its button says once Life has done it: "Sent" for a send, "Dropped" for a drop, else "Done".
        public var doneLabel: String { outgoing == true ? "Sent" : icon == .drop ? "Dropped" : "Done" }

        public enum Role: String, UnknownTolerant, Sendable {
            case later, start, decline, organization, send
            case noReply = "no-reply"
            case notYet = "not-yet"
            case putOff = "put-off"
            case runCheck = "run-check"
            case showOnComputer = "show-on-computer"
            case discard
            case unknown
        }

        /// Whether this option is a put-off already covered by the dedicated Later control.
        public var isPutOff: Bool { role == .later || role == .putOff }

        /// Whether this option is Life’s Discard (`role == .discard` or `discards == true`).
        public var isDiscard: Bool { role == .discard || discards == true }
    }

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

    /// The exact message he approves.
    public struct Draft: Decodable, Sendable, Equatable {
        public struct File: Decodable, Sendable, Equatable {
            public let name: String
            public let size: Int
            public let mime: String?
        }
        public struct Quoted: Decodable, Sendable, Equatable {
            public let sender: String
            public let subject: String?
            public let text: String
            /// A chat message's first file: a photo sent alone is all there is of it.
            public let file: Recent.File?
        }
        public struct Mention: Decodable, Sendable, Equatable {
            public let name: String
        }
        public let to: String
        public let channel: String?
        public let text: String?
        /// Plain translation of `text` in the owner's reading language when `text` is in another language; never sent.
        public let translation: String?
        /// A chat draft's 2 to 6 messages, sent in order, in place of `text` (`files`, `onMessage` and `mentions` go
        /// with the first). Read through `bubbleWords`.
        public let bubbles: [String]?
        /// `translation` for `bubbles`, one per bubble. Read through `bubbleTranslations`.
        public let translations: [String?]?
        public let reaction: String?
        public let files: [File]?
        public let replacesMessage: String?
        public let quoted: Quoted?
        public let mentions: [Mention]?
        public let from: String?
        public let cc: String?
        public let subject: String?
        /// The chat's last messages when the card was asked, oldest first (`[]` for a new chat; a mail's: the one it
        /// answers); nil on a card asked before Life stamped them, which then shows the draft alone.
        public let recent: [Recent]?
        /// How many people the chat holds, when it is a group (the head says "N people"); absent for one person.
        public let people: Int?
        /// Why Life couldn't send into the chat when the card was asked: a draft to copy, his to send himself, each
        /// bubble with its copy mark. Absent on a draft Life sends.
        public let sendBlocked: String?
        /// Approved formatting features stamped for the draft's target chat/mail; nil when plain or unknown.
        public let formatting: [String]?

        /// A new message, neither a reaction nor an edit of one he sent: his own next message takes its place (the
        /// server's `isNewMessageDraft`).
        public var isNewMessage: Bool { reaction == nil && replacesMessage == nil }

        /// Its words, one per message it sends: `bubbles`, else `text` alone, else none (`bubblesOf`,
        /// `memory/draft.ts`). The only reader of a draft's words.
        public var bubbleWords: [String] { bubbles ?? text.map { [$0] } ?? [] }

        /// Each bubble's translation, by `bubbleWords`' index (nil: that bubble has none).
        public var bubbleTranslations: [String?] {
            bubbleWords.indices.map { i in
                bubbles == nil ? translation : translations.flatMap { i < $0.count ? $0[i] : nil }
            }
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

    /// The matter this ask is on: its own, else the first it rides on.
    public var matterID: String? { matter?.id ?? ridesOn?.matterIds?.first }

    /// The matter shown for this ask: its own, else the first it rides on.
    public var shownMatter: MatterRef? { matter ?? onMatters?.first }

    public var id: String { ref }
    public private(set) var ref: String
    /// Digest of the card's act-read fields (`cardVersionOf`), sent back on acting answers and `edit`.
    public private(set) var cardVersion: String
    /// An opaque id of this card that a push carries (never its `ref`).
    public let pushId: String?
    public let group: RequestForOwnerGroup
    /// Whether it waits on him now: an agent's question or broken setup. What the badge counts.
    public let isWaitingOnOwner: Bool?
    public let title: String
    public let question: String
    public let asker: String
    /// The registered agent that asked a request (its `RegisteredAgent.id`); nil for Life's own requests, an agent
    /// asking through its own pairing, or from a Life that predates it.
    public let agent: String?
    public let at: Date?
    /// Persisted return time when Life should ask again on Later or Not yet (strictly before any future deadline).
    public let askAgainAt: Date?
    public let deadline: Date?
    public let onSilence: String?
    /// Why it asks, in Markdown (the context sheet), with `life:` links to Life's own things (`lifeLinks`).
    public let context: String?
    /// The goal of his step's matter, the one Hand over hands the agent.
    public let goal: String?
    public private(set) var draft: Draft?
    /// A draft card's chat as the card heads it; nil for other cards.
    public let head: Head?
    /// The older draft card into the same chat that this one replaces (his Send withdraws it); nil for most cards.
    public let replaces: String?
    /// The closed card whose multi-message send stopped partway and produced this remainder card; nil for most cards.
    public private(set) var remainderOf: String?
    /// Private review/proof files (images or PDFs) bound to this request revision for inspection before deciding.
    public let reviewFiles: [ReviewFile]?
    /// A request that is a plan card: it gives `plan`, its steps; nil on other kinds, or from a Life that predates
    /// it.
    public let isPlan: Bool?
    /// A plan card's steps, in order; nil on an older plan card, which shows as any request.
    public let plan: [PlanStep]?
    /// A plan card's one line on what its plan rests on: the source chip that opens `context`.
    public let gathered: Gathered?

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

    /// The steps the card draws, whenever it holds them; a card with no steps (an older plan card too) draws as any
    /// request.
    public var planSteps: [PlanStep] { plan ?? [] }
    /// The names a name check asks about, as they were said: shown in bold in `said`.
    public let about: [String]?
    /// The sentence the question is about (a name's line, a step's own sentence), verbatim.
    public let said: Said?
    /// An ending: what came since the open step.
    public let since: Said?
    /// The matters the answer rides on, by name.
    public let onMatters: [MatterRef]?
    public private(set) var options: [Option]
    public let clips: [Clip]
    /// How many recorded conversations this voice appears in (`voiceConfirmationsOf`); nil on non-voice cards.
    public let conversations: Int?
    public let likelyPeople: [Party]
    /// A guessed person: who it may be instead (the people its matter is with), offered first by "Someone else…"; never
    /// who the card is about. Nil on every other card, and from a Life that predates it.
    public let suggestedPeople: [Party]?
    /// A voice: the people the voice naming guessed, each with Life's reason in a few words (`why`, nil when none was
    /// recorded); nil from a Life that predates it.
    public let voiceGuesses: [VoiceGuess]?
    public struct VoiceGuess: Decodable, Sendable, Equatable {
        public let person: Party
        public let why: String?
    }
    public let links: [String]
    /// What its "Open in" opens: a registered agent's card, the session of the agent holding it now; any other ask, its
    /// first link; nil when none, or from a Life that predates it.
    public let session: String?
    /// The `life:` links of `context`, each with its kind; empty from a Life that predates them.
    public let lifeLinks: [LifeLink]?
    public let matter: MatterRef?
    /// Its own icon's key (Life's pick, `withIconPicks` in `memory/icon-picks.ts`): what it is about at a glance, before its matter's
    /// icon; nil when none fits, or from a Life that predates it.
    public let icon: String?
    public let subject: String?
    public let ridesOn: RidesOn?
    /// Who a person check is about, or the chat a request's draft goes into, as the network shows it; nil for other kinds,
    /// when none was found, or from a Life that predates it.
    public let networkIdentity: NetworkIdentity?
    /// Who a mail draft goes to, when one party alone holds its one address; nil otherwise, or from a Life that predates it.
    public let mailParty: Party?
    /// A Contacts card's own name and handles; nil for every other kind, or from a Life that predates it.
    public let contactsCard: ContactsCard?
    /// A request whose draft goes to someone Life only guesses: that guess, asked beside it. A request holding one is a RequestForOwner itself, so it is an array.
    public let confirm: [Self]?
    /// What he needs in hand to do the step, each drawn as rows (`Need`); nil from a Life that predates it.
    public let needs: [Need]?
    /// Life's outcome when it sees the step done itself (a payment it looks for); nil when it does not.
    public let doneSeen: DoneSeen?
    /// How Life sees a request's step done now: `payment`, it looks in his accounts while the card is open; `access`, it
    /// checks his Mac for each step; `tap`, only his word; nil on every other kind.
    public let doneSeenBy: DoneSeenBy?

    public enum DoneSeenBy: String, UnknownTolerant, Sendable {
        case access, payment, tap
        case unknown
    }

    /// His "Change something…" being answered (`answer_request_for_owner` `revise`): his words and where it stands; nil when none.
    public let revision: Revision?
    /// On the new card that answered his change: his words; nil on any other.
    public let revised: Revised?

    public struct Revision: Decodable, Sendable, Equatable {
        public enum State: String, UnknownTolerant, Sendable {
            case redoing
            case notChanged = "not_changed"
            case unknown
        }
        public let at: String
        public let words: String
        public let state: State
    }

    public struct Revised: Decodable, Sendable, Equatable {
        public let at: String
        public let words: String
    }

    /// His "Change something…" on this card's draft and where it stands.
    public struct DraftChange: Sendable, Equatable {
        public enum State: Sendable, Equatable { case redoing, notChanged, changed }
        public let words: String
        public let state: State
    }

    /// His newest change first: `sent`, his words still on their way, then Life's `revision`, then the new card's
    /// `revised` (a card that answered one may be asked another); nil when he asked none.
    public func change(sent: String?) -> DraftChange? {
        if let sent { return DraftChange(words: sent, state: .redoing) }
        if let revision {
            return DraftChange(words: revision.words, state: revision.state == .notChanged ? .notChanged : .redoing)
        }
        return revised.map { DraftChange(words: $0.words, state: .changed) }
    }

    /// Whether he can ask for this card's draft redone (`answer_request_for_owner` `revise`): an agent's card with a draft, not
    /// while it is being redone.
    public var canRevise: Bool { draft != nil && !isLifesOwn && revision?.state != .redoing }
    /// While its draft is redone, Send waits (Life refuses it too).
    public var isRedoing: Bool { revision?.state == .redoing }

    /// The ask this card belongs to (`read_life_conversation`'s `ask`), and the option Life suggests (its id).
    public let ask: String?
    public let recommended: String?
    /// What its notification plays; nil: his choice for its kind.
    public let sound: String?
    /// He may tick several options and send them together with Done (`multiSelect`); its plain no stays one tap.
    public let multiSelect: Bool?
    public var isMultiSelect: Bool { multiSelect == true }
    /// Returns a copy with its draft words replaced (e.g. preserving hand edits when building a local remainder).
    public func withEditedDraft(_ words: [String]) -> Self {
        var copy = self
        if let draft { copy.draft = Draft(draft, edited: words.map { .init(text: $0, translation: nil) }) }
        return copy
    }

    /// The card with his own message where its draft was: his words, none of the draft's files or
    /// translations, and nothing left to answer.
    public func withOwnMessage(_ words: [String]) -> Self {
        var copy = self
        if let draft { copy.draft = Draft(draft, ownMessage: words) }
        copy.options = []
        return copy
    }

    /// Builds a local remainder card from this stopped card until the host's refresh delivers the stored one.
    public func asRemainder(ref: String, cardVersion: String, unsent: [String]) -> Self {
        var copy = self
        copy.ref = ref
        copy.cardVersion = cardVersion
        copy.remainderOf = self.ref
        if let draft { copy.draft = Draft(draft, edited: unsent.map { .init(text: $0, translation: nil) }) }
        return copy
    }

    /// A redraft: the older card this one took the place of, and what changed (`changed`).
    public let replacedBy: String?
    /// A draft card's quick edits, a few words each ("More concise"): a tap redrafts (`MainSessionRequest.tap`).
    public let edits: [String]?
    /// What a card that replaces an earlier one on its subject says changed; a redraft says how he asked it.
    public let changed: [Change]?
    /// When he last wrote the draft's words himself (`draft-edited`, kept on the same card); nil when never.
    public let handEditedAt: String?
    /// The bubbles (by index) whose words are his own; empty when none.
    public let bubblesByOwner: [Int]?
    /// The end of his Later on it ("Back at <time>"); nil when not put off.
    public let laterUntil: Date?
    /// When its asker means its message to go, while that is still ahead: his Send schedules it.
    public let sendAt: Date?
    /// He approved it and it has not gone: when Life sends it.
    public let scheduledFor: Date?
    /// The newest message that stopped a send of its draft: this version's Send goes after it; nil when none did, or once
    /// the words are his own.
    public let blockedBy: BlockedBy?

    public struct BlockedBy: Decodable, Sendable, Equatable {
        public let at: String
        public let by: String
        public let text: String
    }

    /// His last Send of this card that did not go, while the card still waits on him: known on every device, and after
    /// the app starts again. Never one that may have gone.
    public let notSent: NotSent?

    public struct NotSent: Decodable, Sendable, Equatable {
        public let at: String
        /// Whether the same Send could work now.
        public let canRetry: Bool
        public let reason: String
        /// Someone wrote before it went: the card says who (`blockedBy`).
        public let wrote: BlockedBy?
        /// Google refused this account, the draft's own sender: the one to sign in to again.
        public let googleAddress: String?
        /// macOS won't let Life use this app, the one the draft goes through: the one to allow.
        public let automationTarget: AnswerResult.AutomationTarget?

        /// "Not sent: WhatsApp isn't connected right now", as the card says it the moment it fails.
        public var line: String {
            let detail = reason.trimmingCharacters(in: .whitespacesAndNewlines)
            return detail.isEmpty ? "Not sent" : "Not sent: \(detail)"
        }
    }

    /// What changed on a replacing card (`CHANGES`, `memory/owner-requests/request-submission.ts`): `edit:tap` and `edit:words` mark a redraft,
    /// `edit:hand` his own text in the draft.
    public enum Change: String, UnknownTolerant, Sendable {
        case deadline, condition, option, message
        case editTap = "edit:tap"
        case editWords = "edit:words"
        case editHand = "edit:hand"
        case unknown
    }

    /// Where Life shows a computer handoff on the owner's desktop (`menu-bar` on macOS, `tray` on Windows); nil when not set.
    public let desktopSurface: DesktopSurface?

    public enum DesktopSurface: String, UnknownTolerant, Sendable {
        case menuBar = "menu-bar"
        case tray
        case unknown
    }

    /// Active desktop handoff for this card (put in Life's desktop surface on his computer, with acknowledgement state); nil when none.
    public let computerHandoff: ComputerHandoff?
    /// Optional bespoke HTML/CSS/SVG/local-JS visual (`fetch("ask/visual")`) shown in place of dense prose; malformed/oversized payloads decode as nil.
    @LifeBlock.LossyVisual public var visual: LifeBlock.Visual?
    /// Stamped by Life on a plugin approval card (`wire/plugin-card.ts`); nil on every other card.
    public let plugin: PluginCard?
    /// Stamped by Life on T3 runtime approval cards (`agentAccess: "ask"`), never by an agent tool.
    public let runtimeApproval: RuntimeApproval?
    /// Set once the owner taps Continue task on a lapsed or withdrawn runtime approval card.
    public let continuedAt: String?

    /// Metadata stamped by Life on T3 runtime approval cards (`agentAccess: "ask"`).
    public struct RuntimeApproval: Decodable, Sendable, Equatable {
        public let threadId: String
        public let requestId: String
        public let turnId: Int?
        public let requestKind: String?
        public let source: String
        public let assignmentId: String?
        public let matterId: String?

        public init(
            threadId: String, requestId: String, turnId: Int? = nil, requestKind: String? = nil,
            source: String, assignmentId: String? = nil, matterId: String? = nil
        ) {
            self.threadId = threadId
            self.requestId = requestId
            self.turnId = turnId
            self.requestKind = requestKind
            self.source = source
            self.assignmentId = assignmentId
            self.matterId = matterId
        }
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

extension RequestForOwner {
    /// The agent that asks, in his words: its program's label (`AgentChoice.label`), else the asker's own name; nil when
    /// Life asks itself.
    public func agentName(runtime: String?) -> String? {
        if let runtime { return runtime }
        return asker.caseInsensitiveCompare("life") == .orderedSame ? nil : asker
    }

    /// Life asks it itself, or he asked it through his own app: no agent hears his words on it.
    public var isLifesOwn: Bool {
        agent == nil && ["life", "owner"].contains { asker.caseInsensitiveCompare($0) == .orderedSame }
    }

    /// Whether the card offers "Something else" as its last quiet answer: only on an agent's question with no draft,
    /// never on Life's own, sign-in, administrator, CAPTCHA, or Face ID / unlock cards.
    public var takesSomethingElse: Bool {
        group == .agentQuestion
            && draft == nil
            && !isLifesOwn
            && !isSignIn
            && !isAdminRun
            && captchaSite == nil
            && !options.contains { $0.verifiesOwner == true || $0.unlocksHost == true }
    }

    /// Whether he can write its draft's words himself (`answer_request_for_owner` `edit`): any draft with words, its files and
    /// reply kept; never a reaction, which has none.
    public var canHandEdit: Bool { draft.map { !$0.bubbleWords.isEmpty && $0.reaction == nil } ?? false }

    /// The card's active visual, suppressed once the owner hand-edits the draft so a stale visual is never shown.
    public var activeVisual: LifeBlock.Visual? { isHandEdited ? nil : visual }

    /// Whether any option on this card closes its entire matter (`ends: "matter"`), requiring native evidence to remain visible.
    public var hasMatterEndingOption: Bool { options.contains { $0.ends == .matter } }

    /// Whether picking `optionId` requires inspecting attached review files first, read from the server's
    /// `requiresProofReview` option mark. Fails closed (`true`) when a card has `reviewFiles` and the option carries no
    /// mark (older computer).
    public func requiresProofReview(forOption optionId: String) -> Bool {
        guard let reviewFiles, !reviewFiles.isEmpty else { return false }
        guard let option = options.first(where: { $0.id == optionId }) else { return false }
        return option.requiresProofReview ?? true
    }

    /// Why picking `optionId` is blocked because a required review file is unavailable or failed to load; nil when
    /// allowed (ordinary file-free choices, declines/drops/put-offs, or options whose bound proof files are intact).
    public func unavailableProofReason(forOption optionId: String, failedFileIDs: Set<String> = []) -> String? {
        guard requiresProofReview(forOption: optionId), let reviewFiles else { return nil }
        let broken = reviewFiles.first { file in
            let applies = file.optionId == nil || file.optionId == optionId
            return applies && (!file.isAvailable || failedFileIDs.contains(file.id))
        }
        guard let broken else { return nil }
        return "Proof unavailable: \(broken.name). Retry loading it or ask for a revised file."
    }

    /// First unavailable proof reason across `optionIds` (e.g. multi-select picks submitted together); nil when all are allowed.
    public func unavailableProofReason<S: Sequence<String>>(
        forOptions optionIds: S, failedFileIDs: Set<String> = []
    ) -> String? {
        for optionId in optionIds {
            if let reason = unavailableProofReason(forOption: optionId, failedFileIDs: failedFileIDs) {
                return reason
            }
        }
        return nil
    }

    /// The matter whose conversation his words on it go to: an agent's card on a matter (its worker hears them); nil on
    /// Life's own question, which Ask Life answers.
    public var conversationMatter: String? { isLifesOwn ? nil : matterID }

    /// The words of what opens his own words on it: "Tell the agent…", or "Ask Life…" on Life's own question.
    public var ownWordsTitle: String { isLifesOwn ? "Ask Life…" : "Tell the agent…" }

    /// The person Life suggests for this card (`subject` when it matches a party in `likelyPeople` or `voiceGuesses`,
    /// falling back to `likelyPeople.first` for cards whose subject is not a person ref). A voice suggests only its
    /// `subject`: its likely people with no subject are people it may be, not Life's guess.
    public var suggestedParty: Party? {
        if let subject {
            if let match = likelyPeople.first(where: { $0.ref == subject }) { return match }
            if let match = voiceGuesses?.first(where: { $0.person.ref == subject })?.person { return match }
        }
        return group == .voice ? nil : likelyPeople.first
    }

    /// A card that asks who someone is: no Later, only Skip to the next, so it waits until he says (his ask of 7 Dec 2026).
    public var isAboutWho: Bool {
        switch group {
        case .guessedPerson, .name, .voice, .contactsCard, .samePerson, .atOrganization: true
        case .ending, .yourMove, .agentQuestion, .fix, .unknown: false
        }
    }

    /// The words of the link that opens its context: the code's, by what it asks, never the agent's (the context
    /// sheet's table, decision 81); nil with no context, so a card with none has no link.
    public var contextLinkTitle: String? {
        guard plugin == nil, context?.wordsOrNil != nil else { return nil }
        if draft != nil { return "Why this reply?" }
        switch group {
        case .ending: return "Why done?"
        case .yourMove: return "What Life saw"
        case .guessedPerson, .name, .voice, .contactsCard, .samePerson, .atOrganization:
            let name = networkIdentity?.shownName ?? askedName ?? contactsCard?.name ?? suggestedParty?.name
            return name.map { "Why \($0)?" } ?? "Why this person?"
        case .agentQuestion, .fix, .unknown: return "Why it asks"
        }
    }

    /// The options in the order the answers draw them: a plan's start first (its asker may send decline first), the
    /// rest as sent.
    public var optionsInOrder: [Option] {
        group == .yourMove ? options : options.filter { $0.role == .start } + options.filter { $0.role != .start }
    }

    /// The option the card fills (the first in order): the one answer it asks for, the others sit quieter.
    public var filled: Option? { optionsInOrder.first }

    /// The option he picks by naming someone (`takes` a person, or a person or a name), when the card has one.
    public var namingOption: Option? { options.first { $0.takes == .person || $0.takes == .personOrName } }

    /// Whether the card's own answer is the naming one: then its candidates are drawn as people.
    public var isNamingFilled: Bool { namingOption != nil && filled?.id == namingOption?.id }

    /// His answer by one tap on `option`: nil when that option needs more than the tap (a person, a name or his words).
    /// A your move card's "Hand over" hands over the goal it shows, as the agent's goal.
    /// An event with no calendar to go in can't be added yet.
    public func answer(_ option: Option) -> AnswerRequest? {
        guard option.takes == nil, !needsCalendar(option) else { return nil }
        let goal = isHandOver(option) ? self.goal : nil
        let isLater = option.role == .later || option.role == .putOff
        return AnswerRequest(
            ref: ref, options: [option.id], note: goal, cardVersion: isLater ? nil : cardVersion)
    }

    /// No calendar is set for the card's event: only Life's typed word for it, never the event's line.
    public var isMissingCalendar: Bool {
        needs?.contains { $0.kind == .event && $0.missingCalendar == true } ?? false
    }

    /// The card's event has a calendar to go in.
    public var hasCalendar: Bool { !isMissingCalendar && needs?.contains { $0.kind == .event } == true }

    /// Whether `option` adds an event that has no calendar yet: its button chooses one, and answers nothing.
    public func needsCalendar(_ option: Option) -> Bool { option.adds == true && isMissingCalendar }

    /// Whether `option` starts an agent on the card's matter: a your move's Hand over.
    public func isHandOver(_ option: Option) -> Bool {
        option.role == .start && group == .yourMove
    }

    /// His answer naming who it is, through the option that takes it: a person Life knows, or a typed name, which is a
    /// new person where the option takes a name (a voice) and someone Life knows by it otherwise.
    public func answer(naming choice: Naming) -> AnswerRequest? {
        guard let option = namingOption else { return nil }
        switch choice {
        case .person(let id): return AnswerRequest(ref: ref, options: [option.id], person: id, cardVersion: cardVersion)
        case .name(let name) where option.takes == .personOrName:
            return AnswerRequest(ref: ref, options: [option.id], name: name, cardVersion: cardVersion)
        case .name(let name):
            return AnswerRequest(ref: ref, options: [option.id], person: name, cardVersion: cardVersion)
        }
    }

    /// Who naming offers first: the card's likely people, then a guessed person's suggested ones.
    public var namingSuggestions: [Party] { likelyPeople + (suggestedPeople ?? []) }

    /// Who "Someone else…" offers (the people sheet): its suggestions first (`namingSuggestions`), then everyone else he
    /// knows (`everyone`, the People list: his directory and everyone with a page), never him, and no organization on a voice.
    public func peopleToPick(among everyone: [Party]) -> [Party] {
        let first = namingSuggestions
        let rest = everyone.filter { party in
            !party.isOwner && !first.contains { $0.ref == party.ref }
                && (group != .voice || party.kind != .organization)
        }
        return first + rest
    }

    /// The name a name card asks about, whole: the longest of `about`, as said. Only a name card's `about` is a name (a
    /// Contacts card's holds its handles).
    public var askedName: String? { group == .name ? about?.max { $0.count < $1.count } : nil }

    /// A name card whose new name is a party he adds (`partyNamed`): a new name opens the create sheet. A voice's new
    /// name goes to the voice server alone, so it is answered by the name as typed.
    public var createsBySheet: Bool { group == .name && namingOption?.takes == .personOrName }

    /// A name card with no one to suggest: its answer is "Create <name>", which opens the create sheet.
    public var createsByName: Bool { createsBySheet && likelyPeople.isEmpty && askedName != nil }

    /// The option that says the name is an organization (`organization`, `memory/owner-requests/requests-for-owner.ts`), on a name card.
    public var organizationOption: Option? { group == .name ? options.first { $0.role == .organization } : nil }
    /// Whether his tap on `option` opens the create sheet set to an organization instead of answering: "Organization" on a
    /// card that creates by sheet, so its name and what it is are his to see first. It takes nothing more on the wire.
    public func createsOrganizationBySheet(_ option: Option) -> Bool {
        createsBySheet && option.id == organizationOption?.id
    }

    /// Whether `text` is still Life's `guess`: the same words, whatever the spaces around and between them. The one
    /// test, for the sheet's "Life's guess" and for the note it sends.
    public static func isGuess(_ text: String, _ guess: String?) -> Bool {
        let words = { (text: String) in text.split(whereSeparator: \.isWhitespace) }
        guard let guess, !words(text).isEmpty else { return false }
        return words(text) == words(guess)
    }

    /// His answer from the create sheet: the person (through the naming option that takes a name) or the organization
    /// he named, with his words for who or what it is only when he wrote them: `note` goes, trimmed, only when it is not
    /// empty and not Life's `guess` (`isGuess`).
    public func answer(creating name: String, note: String?, guess: String? = nil, asOrganization: Bool)
        -> AnswerRequest?
    {
        guard createsBySheet, let name = name.wordsOrNil else { return nil }
        let note = note?.wordsOrNil.flatMap { Self.isGuess($0, guess) ? nil : $0 }
        let option = asOrganization ? organizationOption : namingOption
        return option.map {
            AnswerRequest(ref: ref, options: [$0.id], note: note, name: name, cardVersion: cardVersion)
        }
    }

    /// His own words: with the option he picked that takes them (`option`), else a request's note (no option).
    public func answer(words: String, option: String? = nil) -> AnswerRequest? {
        // These cards take no words of his, anywhere: a password typed as words would be an ordinary answer.
        guard !takesNoWords else { return nil }
        let picked = options.first { $0.takes == .note && (group == .agentQuestion ? $0.id == option : true) }
        if let picked { return AnswerRequest(ref: ref, options: [picked.id], note: words, cardVersion: cardVersion) }
        return group == .agentQuestion
            ? AnswerRequest(ref: ref, options: [], note: words, cardVersion: cardVersion) : nil
    }

    /// Whether "Something else" is offered: an agent reads a request's own words; Life's own requests take only their
    /// options.
    public var takesOwnWords: Bool { group == .agentQuestion && !takesNoWords }

    /// A card that asks for a password in its own form (a sign-in or an admin command), or for a CAPTCHA's solution.
    public var takesNoWords: Bool { isSignIn || isAdminRun || captchaSite != nil }

    /// Whether it can wait for Later: never a card about who someone is (it waits until he says), nor a CAPTCHA, whose
    /// page waits only minutes.
    public var takesLater: Bool { !isAboutWho && captchaSite == nil }

    /// An admin command card (an `admin` need, or its `runsAdmin` option).
    public var isAdminRun: Bool {
        needs?.contains { $0.kind == .admin } == true || options.contains { $0.runsAdmin == true }
    }

    /// A sign-in card (a `signin` need, or its `signsIn` option): its form signs in, and it takes no words of his.
    public var isSignIn: Bool {
        needs?.contains { $0.kind == .signin } == true || options.contains { $0.signsIn == true }
    }

    /// The site of the public page whose CAPTCHA the card asks him to solve (its `captcha` need).
    public var captchaSite: String? { needs?.lazy.compactMap(\.captchaSite).first }

    /// Whether `request` picks an option marked `verifiesOwner` (requiring Face ID or passcode before sending).
    public func verifiesOwner(for request: AnswerRequest) -> Bool {
        request.options.contains { id in
            options.contains { $0.id == id && $0.verifiesOwner == true }
        }
    }

    /// Whether `request` picks an option marked `unlocksHost` (his computer unlocked from this iPhone before sending).
    public func unlocksHost(for request: AnswerRequest) -> Bool {
        request.options.contains { id in
            options.contains { $0.id == id && $0.unlocksHost == true }
        }
    }

    /// Whether `request` is his word that the step or matter is done: one option that `ends`, alone, with no words.
    public func isEnding(_ request: AnswerRequest) -> Bool {
        guard request.note == nil, request.options.count == 1 else { return false }
        return options.contains { $0.id == request.options[0] && $0.ends != nil }
    }

    /// The program of the registered agent that asked it (`agent`), while the phone still lists that agent; nil for
    /// any other ask, which then shows no program rather than a guessed one.
    public func askingRuntime(among agents: [RegisteredAgent]) -> String? {
        agent.flatMap { id in agents.first { $0.id == id }?.runtime }
    }

    /// Its draft goes to someone Life only guesses: the guess is asked beside it (`confirm`).
    public var isRecipientGuessed: Bool { !(confirm ?? []).isEmpty }

    /// Who its draft goes to, as Life resolved its chat or its mail address: nil for a group, several addresses, and a
    /// recipient Life only guesses.
    public var draftParty: Party? {
        guard let draft, draft.people == nil, !isRecipientGuessed, networkIdentity?.isPartyGuessed != true
        else { return nil }
        return networkIdentity?.party ?? mailParty
    }

    /// The one person or organization it directly concerns, whose picture its notification shows: who its draft goes to,
    /// else the only one its matter is with (a payment's never: that is not who is paid). Nil for a question about who someone is, and
    /// whenever Life names several, no one, or him.
    public var concernedParty: Party? {
        guard !isAboutWho, !isSignIn else { return nil }
        let party = draft != nil ? draftParty : isPayment ? namedPayee : matter?.onlyParty
        return party?.isOwner == true ? nil : party
    }

    /// The `kind` Life recorded for `ref` in `lifeLinks`; shared by in-app card links and expanded notifications.
    public func linkKind(for ref: String) -> String? { lifeLinks?.first { $0.ref == ref }?.kind.rawValue }

    /// One muted line on what a tap leads to (calendar add or payment verification including a `maybe`
    /// candidate transfer); shared by the app and expanded notifications.
    public var needsFoot: String? {
        if options.contains(where: { $0.adds == true }) {
            return "Add blocks busy time with popup reminders. No guests or email."
        }
        if doneSeenBy == .payment {
            if doneSeen?.state == .maybe, let line = doneSeen?.line { return line }
            return "I watch your bank and close this when the transfer shows."
        }
        return nil
    }

    /// Rule 10 voice option IDs as sent by `LIFE_OWNER_REQUESTS.voice` (`requests-for-owner.ts`).
    public enum VoiceOptionID {
        public static let isThem = "is-them"
        public static let thisIs = "this-is"
        public static let stranger = "not-anyone-i-know"
        public static let media = "media"
        public static let differentPeople = "different-people"
        public static let notRelevant = "not-relevant"
    }

    /// Index of the latest clip recorded for a voice card, by `at` timestamp (`0` when `clips` is empty).
    public var latestVoiceClipIndex: Int {
        clips.enumerated().max { ($0.element.at ?? .distantPast) < ($1.element.at ?? .distantPast) }?.offset ?? 0
    }

    /// The latest clip recorded for a voice card, by `at` timestamp.
    public var latestVoiceClip: Clip? {
        clips.isEmpty ? nil : clips[latestVoiceClipIndex]
    }

    /// Life’s reason for its guess, shown only when a person is actually guessed (`suggestedParty != nil`).
    public var voiceGuessReason: String? {
        guard let guess = suggestedParty else { return nil }
        return voiceGuesses?.first { $0.person.ref == guess.ref }?.why
    }

    /// The option Life fills (cream) on a voice card: Life’s guess of a person (`is-them`), TV (`media`), or a
    /// stranger (`not-anyone-i-know`). Returns `nil` when Life has no guess (`"Who is this?"`, where `filled` takes a
    /// name), so no pill is cream on an unguessed voice (SHARED-RULES §3, §10).
    public var voiceGuessedOption: Option? {
        guard group == .voice, let first = filled, first.takes == nil else { return nil }
        return first
    }

    /// The voices of `taken` that are out: none once no clip would be left, so an answer always has a voice to go to.
    public func voicesLeftOut(_ taken: [String]) -> [String] {
        clips.contains { !$0.isOf(taken) } ? taken : []
    }

    /// Whether he can take `clip`'s voice out as someone else's: Life can tell it from a voice that stays. Clips of one
    /// recording's speaker are one voice, named or left out together.
    public func canTakeOut(_ clip: Clip, leftOut taken: [String]) -> Bool {
        guard let key = clip.voiceKey, !taken.contains(key) else { return false }
        return !voicesLeftOut(taken + [key]).isEmpty
    }

    /// The card's question, asked of the clips he kept once some are left out ("Are the other 2 Nina?").
    public func voiceQuestion(keptCount: Int, totalCount: Int) -> String {
        guard keptCount > 0, keptCount < totalCount else { return question.isEmpty ? "Who is this?" : question }
        let isOne = keptCount == 1
        let others = isOne ? "Is the other one" : "Are the other \(keptCount)"
        switch voiceGuessedOption?.id {
        case VoiceOptionID.isThem:
            guard let guess = suggestedParty else { break }
            return "\(others) \(guess.isOwner ? "you" : guess.name)?"
        case VoiceOptionID.media:
            return "\(others) TV or video?"
        case VoiceOptionID.stranger:
            return isOne ? "\(others) a stranger?" : "\(others) from a stranger?"
        default:
            break
        }
        return isOne ? "Who is the other one?" : "Who are the other \(keptCount)?"
    }

    /// Button copy for a voice option keyed strictly by wire option ID, never label text (SHARED-RULES §10).
    /// `keptCount`: how many clips its Yes is for once some are left out; nil, the whole card.
    public func voiceDisplayLabel(for option: Option, isPrimary: Bool, keptCount: Int? = nil) -> String {
        switch option.id {
        case VoiceOptionID.isThem:
            if let guess = suggestedParty {
                if let keptCount, keptCount > 1 {
                    return "Yes, \(keptCount == 2 ? "both" : "all") \(guess.isOwner ? "me" : guess.name)"
                }
                return guess.isOwner ? "Yes, it’s me" : "Yes, it’s \(guess.name)"
            }
            return option.label
        case VoiceOptionID.thisIs:
            return "Someone else"
        case VoiceOptionID.stranger:
            return isPrimary ? "Yes, a stranger" : "A stranger"
        case VoiceOptionID.media:
            return isPrimary ? "Yes, TV or video" : "TV or video"
        case VoiceOptionID.differentPeople:
            return "Different people"
        case VoiceOptionID.notRelevant:
            return "Don’t ask again"
        default:
            return option.label
        }
    }

    /// Compact conversation count for the voice card's single subtitle line ("3 conversations"), or nil when absent.
    public var voiceConversationCountLine: String? {
        guard group == .voice, let count = conversations, count > 0 else { return nil }
        return count == 1 ? "1 conversation" : "\(count) conversations"
    }

    /// Whether `option` is Life’s draft-closing "No reply needed" option, identified strictly by wire role (`no-reply`)
    /// on a draft card (never by option id — minted ids can be `no-reply-2` — label text, or `closes.action == .drop`,
    /// which can belong to an asker’s own Drop option).
    public func isNoReplyNeeded(_ option: Option) -> Bool { Self.isNoReplyNeeded(option, isDraft: draft != nil) }

    /// `isNoReplyNeeded` for any card's options, a draft's (`isDraft`) or not: the rule `DraftAnswers` shares.
    public static func isNoReplyNeeded(_ option: Option, isDraft: Bool) -> Bool {
        guard isDraft, !option.isDiscard, option.outgoing != true else { return false }
        return option.role == .noReply
    }

    /// Whether `option` is an asker’s plain-no option on a draft card (identified strictly by the wire `plainNo` flag,
    /// never by option id or label text), kept out of the main row so it never competes with Discard.
    public func isDraftPlainNo(_ option: Option) -> Bool { Self.isDraftPlainNo(option, isDraft: draft != nil) }

    public static func isDraftPlainNo(_ option: Option, isDraft: Bool) -> Bool {
        guard isDraft, !option.isDiscard, option.outgoing != true, !isNoReplyNeeded(option, isDraft: isDraft) else {
            return false
        }
        return option.plainNo == true
    }

    /// Whether `option` is a Drop action distinct from a draft card’s "No reply needed", identified strictly by wire
    /// icon or non-draft drop closure (never by option id or label text).
    public func isDrop(_ option: Option) -> Bool { Self.isDrop(option, isDraft: draft != nil) }

    public static func isDrop(_ option: Option, isDraft: Bool) -> Bool {
        guard !isNoReplyNeeded(option, isDraft: isDraft) else { return false }
        return option.icon == .drop || option.closes?.action == .drop
    }

    /// Whether `option` lives in the card’s top-right ••• menu rather than the bottom pills (SHARED-RULES §2).
    public func isOverflowMenuAction(_ option: Option) -> Bool {
        Self.isOverflowMenuAction(option, isDraft: draft != nil)
    }

    public static func isOverflowMenuAction(_ option: Option, isDraft: Bool) -> Bool {
        isNoReplyNeeded(option, isDraft: isDraft) || isDrop(option, isDraft: isDraft)
            || isDraftPlainNo(option, isDraft: isDraft)
    }

    /// Whether `option` is eligible to appear in the card’s main bottom answer row: put-offs belong to Later, overflow
    /// actions live in •••, and `not-yet` stays hidden until the server supplies `askAgainAt` (SHARED-RULES §2, §11).
    public func showsInMainRow(_ option: Option) -> Bool {
        if option.isPutOff { return false }
        if isOverflowMenuAction(option) { return false }
        if option.role == .notYet, (option.askAgainAt ?? askAgainAt) == nil { return false }
        return true
    }

    /// The options shown in the card’s top-right ••• menu (SHARED-RULES §2). On a draft card carrying Life’s canonical
    /// "No reply needed" (`closes.action == .drop`), an asker’s plain "Drop" / `plainNo` is intentionally hidden from
    /// both the bottom pills and ••• so the owner is never shown a redundant unclosed drop beside "No reply needed".
    public var overflowMenuOptions: [Option] { Self.overflowMenuOptions(options, isDraft: draft != nil) }

    /// `overflowMenuOptions` for any card's options: the one list the card's ••• and every draft bar's ••• draw.
    public static func overflowMenuOptions(_ options: [Option], isDraft: Bool) -> [Option] {
        let items = options.filter {
            $0.takes != .person && !$0.isPutOff && isOverflowMenuAction($0, isDraft: isDraft)
        }
        let hasNoReply = items.contains { isNoReplyNeeded($0, isDraft: isDraft) }
        let applicable =
            hasNoReply
            ? items.filter { !isDrop($0, isDraft: isDraft) && !isDraftPlainNo($0, isDraft: isDraft) } : items
        return applicable.filter { !isDrop($0, isDraft: isDraft) } + applicable.filter { isDrop($0, isDraft: isDraft) }
    }

    /// It asks him to pay: it needs an amount or an account (Life's `isPaymentOf`, which a chat page's draft carries).
    public var isPayment: Bool { needs?.contains { [.amount, .account].contains($0.kind) } == true }

    /// Plain consequence line built strictly from wire fields (`option.closes`, `askAgainAt`) plus the invariant debt notice. Returns `nil` when wire data is absent so missing slots stay
    /// hidden and nothing is guessed from option labels (SHARED-RULES §2, §4, §11).
    public func effect(for option: Option, now: Date = .now) -> String? {
        Self.effect(
            of: option, isNoReply: isNoReplyNeeded(option), isDrop: isDrop(option), isDebt: isPayment,
            desktopSurface: desktopSurface, askAgainAt: askAgainAt, now: now)
    }

    /// The one consequence line of an option, from the wire alone: the card's and every draft bar's
    /// (`DraftAnswers.effect`). `isNoReply` and `isDrop` are the caller's reading of the option's role.
    static func effect(
        of option: Option, isNoReply: Bool, isDrop: Bool, isDebt: Bool,
        desktopSurface: DesktopSurface? = nil, askAgainAt: Date?, now: Date
    ) -> String? {
        if let closure = option.closes {
            return closureEffect(closure, isNoReply: isNoReply, isDebt: isDebt)
        }
        if option.role == .runCheck {
            return "If access is ready, Life sends you a test message and unsends it."
        }
        if option.role == .showOnComputer {
            switch desktopSurface {
            case .menuBar: return "Puts this in Life’s menu bar on your computer."
            case .tray: return "Puts this in Life’s tray on your computer."
            case .unknown, .none: return "Puts this in Life on your computer."
            }
        }
        if option.role == .notYet, let when = option.askAgainAt ?? askAgainAt {
            return "Life asks again \(when.relativeDay(now: now, withTime: true))"
        }
        if option.isPutOff, let when = option.askAgainAt ?? askAgainAt {
            return LaterWords.backLine(when, now: now)
        }
        if isDrop, isDebt {
            return "The debt stays owed."
        }
        return nil
    }

    /// Active desktop handoff for this card: the server’s wire state (`computerHandoff`) wins.
    /// When `computerHandoff` is `nil`, a local `live` result never resurrects a cleared handoff unless
    /// `isBeforeFirstRefresh` is true (the brief moment between an answer response and the refresh that follows it).
    /// When `computerHandoff` is present, a local `.shown` only bridges the exact same handoff (`id` and `requestedAt`)
    /// while the wire still holds `.pending`; any other state on the wire wins directly.
    public func resolvedComputerHandoff(live: ComputerHandoff?, isBeforeFirstRefresh: Bool = false) -> ComputerHandoff?
    {
        let wire = computerHandoff.flatMap { $0.state == .unknown ? nil : $0 }
        let local = live.flatMap { $0.state == .unknown ? nil : $0 }
        guard let wire else {
            return isBeforeFirstRefresh ? local : nil
        }
        if wire.state == .pending, let local, local.state == .shown,
            local.id == wire.id, local.requestedAt == wire.requestedAt
        {
            return local
        }
        return wire
    }

    /// Return-time line under the implicit Later pill when the server provides `askAgainAt` (SHARED-RULES §11).
    public func laterEffect(now: Date = .now) -> String? {
        let returnAt = options.first(where: \.isPutOff)?.askAgainAt ?? askAgainAt
        return returnAt.map { LaterWords.backLine($0, now: now) }
    }

    private static func closureEffect(_ closure: Option.Closure, isNoReply: Bool, isDebt: Bool) -> String? {
        let todoCount = closure.todoItems.count
        let todoSuffix = todoCount == 0 ? "" : todoCount == 1 ? " and its to-do" : " and its \(todoCount) to-dos"
        let matterName = closure.matter?.name.wordsOrNil
        let remaining = closure.remainingSteps
        let remainingSentence = remaining > 0 ? " \(remaining == 1 ? "1 step left" : "\(remaining) steps left")." : ""
        switch closure.action {
        case .done:
            switch closure.matterOutcome {
            case .closesMatter:
                let target = matterName ?? "this"
                return "Closes \(target)\(todoSuffix)."
            case .keepsMatterOpen:
                return "Closes this step\(todoSuffix).\(remainingSentence)"
            case .noMatter, .unknown:
                return "Closes this\(todoSuffix)."
            }
        case .drop:
            if isNoReply {
                switch closure.matterOutcome {
                case .closesMatter:
                    let target = matterName ?? "this"
                    return "Closes \(target)\(todoSuffix). Nothing is sent."
                case .keepsMatterOpen:
                    return "Closes this step\(todoSuffix).\(remainingSentence) Nothing is sent."
                case .noMatter, .unknown:
                    return "Closes this\(todoSuffix). Nothing is sent."
                }
            }
            let debtTail = isDebt ? " The debt stays owed." : ""
            switch closure.matterOutcome {
            case .closesMatter:
                let target = matterName ?? "this"
                return "Closes \(target)\(todoSuffix).\(debtTail)"
            case .keepsMatterOpen:
                return "Drops this step\(todoSuffix).\(remainingSentence)\(debtTail)"
            case .noMatter, .unknown:
                return "Drops this\(todoSuffix).\(debtTail)"
            }
        case .unknown:
            return nil
        }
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
