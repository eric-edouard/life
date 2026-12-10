import Foundation
import Wire

/// What a decision is, for counting and for the card's look (`DecisionGroup`, `core/decision-group.ts`).
public enum DecisionGroup: String, UnknownTolerant, Sendable {
    case ending, name, voice, fix
    case agentQuestion = "agent question"
    case contactsCard = "contacts card"
    case guessedPerson = "guessed person"
    case newMatter = "new matter"
    case samePerson = "same person"
    /// Someone of his directory whose Contacts card names an organization of it: "Is X at <organization>?"
    case atOrganization = "at organization"
    /// A matter's open step that is his: it stays in his inbox until done, handed over or put off.
    case yourMove = "your move"
    case unknown
}

/// Where a check stands on his opening screen (`openingPartOf`, `memory/opening-part.ts`): waiting on him right now,
/// one of Life's questions for when he has a moment, or what Life reads as probably done.
public enum OpeningPart: String, UnknownTolerant, Encodable, Sendable {
    case now, questions, done
    case unknown
}

/// One thing waiting on the owner's word, the same shape for every kind (`Decision`, `memory/decisions/decisions.ts`). Only what a
/// screen draws or answers with is read; a field Life adds is ignored, one it takes away that is listed here is a
/// failing fixture test.
public struct Decision: Decodable, Sendable, Equatable, Identifiable {
    public struct Option: Decodable, Sendable, Equatable {
        /// What his answer must carry besides the option (`CheckOption.takes`, `memory/decisions/life-decisions.ts`).
        public enum Takes: String, UnknownTolerant, Sendable {
            case person, note
            case personOrName = "person or name"
            case unknown
        }

        public let id: String
        /// His button's words.
        public let label: String
        /// Choosing it sends, pays, books, deletes or changes something.
        public let outgoing: Bool?
        /// His pick of it alone writes the card's `event` need into his calendar, once (`adds`, "Add to calendar").
        public let adds: Bool?
        /// His pick of it alone starts the card's Apify run, once (`runs`, "Run it").
        public let runs: Bool?
        /// His pick of it alone is his word that he did the step: Life looks for it done (`looks`, "I've paid").
        public let looks: Bool?
        public let takes: Takes?
        /// His pick of it, alone and with no words, is his word that the card's step or matter is done: Life writes an
        /// `outdated` correction no code unsays, so the phone holds it for Undo wherever the card is shown.
        public let ends: Ends?
        /// On a multi-select card, its plain no: one tap that answers alone, never ticked with others.
        public let plainNo: Bool?

        public enum Ends: String, UnknownTolerant, Sendable {
            case step, matter
            case unknown
        }

        /// What a plan card's option is to his app (`role`): the start of the plan, or its decline.
        public let role: Role?

        /// Its answer icon (`answerIconOf`, `records/answer-icon.ts`): Life's act where Life acts, else the asker's pick.
        public let icon: AnswerIcon?

        /// What its button says once Life has done it: "Sent" for a send, "Dropped" for a drop, else "Done".
        public var doneLabel: String {
            if outgoing == true { return "Sent" }
            return icon == .drop ? "Dropped" : "Done"
        }

        public enum Role: String, UnknownTolerant, Sendable {
            case later, start, decline, organization, send
            case putOff = "put-off"
            case unknown
        }

        /// Whether this option is a put-off already covered by the dedicated Later control.
        public var isPutOff: Bool {
            role == .later || role == .putOff
        }
    }

    public struct Clip: Decodable, Sendable, Equatable {
        public struct Audio: Decodable, Sendable, Equatable {
            public let jobId: String
            public let start: Double
            public let end: Double
        }
        public let at: Date?
        public var timeZone: String?
        public let until: Date?
        public let text: String
        public let audio: Audio?
        /// Its words as the voice server times them (contract `TimedWords`), lit while it plays through `words.spokenIndex(at:)` and `words.ranges(in:)`.
        public let words: [[Int64]]?

        /// The clip cut to about `limit` UTF-16 characters of whole words, playing only to the last kept word's end; it
        /// stays whole without word timings or when it already fits.
        public func trimmed(to limit: Int = 90) -> Clip {
            guard text.utf16.count > limit else { return self }
            guard let words, let ranges = words.ranges(in: text), !ranges.isEmpty else {
                let cut =
                    text.prefix(limit).lastIndex(of: " ").map { String(text[..<$0]) } ?? String(text.prefix(limit))
                return Clip(at: at, timeZone: timeZone, until: until, text: cut, audio: audio, words: nil)
            }
            let kept = max(1, ranges.prefix { $0.location + $0.length <= limit }.count)
            let end = ranges[kept - 1].location + ranges[kept - 1].length
            let shorter = audio.map {
                Audio(jobId: $0.jobId, start: $0.start, end: $0.start + Double(words[kept - 1][1]) / 1000)
            }
            return Clip(
                at: at, timeZone: timeZone, until: until, text: (text as NSString).substring(to: end), audio: shorter,
                words: words.prefix(kept).map { $0 })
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
        /// Its icon's key (his pick, else Life's), sent by `read_thread`: the ask row's face when no one is behind it.
        public let icon: String?
    }

    /// A `life:` link in `context`: exactly the ref `fetch` opens, and what it names, for its glyph.
    public struct LifeLink: Decodable, Sendable, Equatable {
        /// What a ref names (`RefKind`, `memory/refs.ts`).
        public enum Kind: String, UnknownTolerant, Sendable {
            case appointment, ask, chat, conversation, decision, episode, file, instruction, matter, message,
                observation, payments, person, slip, turn, unit
            case unknown
        }
        public let ref: String
        public let kind: Kind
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
        public let translations: [String]?
        public let reaction: String?
        public let files: [File]?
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

    /// A Contacts card as Life holds it (`contactsCard`, `memory/decisions/person-asks.ts`): never a network identity, a card has no chat.
    public struct ContactsCard: Decodable, Sendable, Equatable {
        public let name: String
        public let handles: [String]
    }

    /// Who a person check is about, or the chat a decision's draft goes into, as the network shows it (`NetworkIdentity`, `memory/network-identity.ts`).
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
        /// The chat, as `read_chats` takes it.
        public let chat: String?
        public let newest: Newest?
        /// The network's own link that opens the chat (`wa.me` for WhatsApp); nil when it has none.
        public let openUrl: URL?
        /// Who Life holds the account to be: a person check's person, or whoever a draft's chat resolves to.
        public let party: Party?

        /// Field by field: one Life sends in a shape this build doesn't know is nil, never a failed inbox.
        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            network = try? c.decodeIfPresent(String.self, forKey: .network)
            handle = try? c.decodeIfPresent(String.self, forKey: .handle)
            shownName = try? c.decodeIfPresent(String.self, forKey: .shownName)
            chat = try? c.decodeIfPresent(String.self, forKey: .chat)
            newest = try? c.decodeIfPresent(Newest.self, forKey: .newest)
            openUrl = (try? c.decodeIfPresent(String.self, forKey: .openUrl)).flatMap { $0.flatMap(URL.init(string:)) }
            party = try? c.decodeIfPresent(Party.self, forKey: .party)
        }

        private enum CodingKeys: String, CodingKey {
            case network, handle, shownName, chat, newest, openUrl, party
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
    public let ref: String
    /// Digest of the card's act-read fields (`cardVersionOf`), sent back on acting answers and `edit`.
    public let cardVersion: String
    /// An opaque id of this card that a push carries (never its `ref`).
    public let pushId: String?
    public let group: DecisionGroup
    /// Nil when it is on no part of his opening screen (a step not due yet, a card being fixed), in a fixture, or a read
    /// kept before Life sent it.
    public let openingPart: OpeningPart?
    public let title: String
    public let question: String
    public let asker: String
    /// The registered agent that asked a decision (its `RegisteredAgent.id`); nil for Life's own decisions, an agent
    /// asking through its own pairing, or from a Life that predates it.
    public let agent: String?
    public let at: Date?
    public let deadline: Date?
    public let onSilence: String?
    /// Why it asks, in Markdown (the context sheet), with `life:` links to Life's own things (`lifeLinks`).
    public let context: String?
    /// A new matter's goal, the one Start hands the agent.
    public let goal: String?
    public let draft: Draft?
    /// A draft card's chat as the card heads it; nil for other cards.
    public let head: Head?
    /// The older draft card into the same chat that this one replaces (his Send withdraws it); nil for most cards.
    public let replaces: String?
    /// A decision that is a plan card: it gives `plan`, its steps; nil on other kinds, or from a Life that predates
    /// it.
    public let isPlan: Bool?
    /// A plan card's steps, in order; nil on an older plan card, which shows as any decision.
    public let plan: [PlanStep]?
    /// A plan card's one line on what its plan rests on: the source chip that opens `context`.
    public let gathered: Gathered?

    /// One step of a plan (`PlanStep`, `memory/decisions/decision-request.ts`): who does it, its words, when (a muted second line),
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
    /// decision.
    public var planSteps: [PlanStep] { plan ?? [] }
    /// The names a name check asks about, as they were said: shown in bold in `said`.
    public let about: [String]?
    /// The sentence the question is about (a name's line, a step's own sentence), verbatim.
    public let said: Said?
    /// An ending: what came since the open step.
    public let since: Said?
    /// The matters the answer rides on, by name.
    public let onMatters: [MatterRef]?
    public let options: [Option]
    public let clips: [Clip]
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
    /// Who a person check is about, or the chat a decision's draft goes into, as the network shows it; nil for other kinds,
    /// when none was found, or from a Life that predates it.
    public let networkIdentity: NetworkIdentity?
    /// A Contacts card's own name and handles; nil for every other kind, or from a Life that predates it.
    public let contactsCard: ContactsCard?
    /// A decision whose draft goes to someone Life only guesses: that guess, asked beside it. A decision holding one is a Decision itself, so it is an array.
    public let confirm: [Decision]?
    /// What he needs in hand to do the step, each drawn as rows (`Need`); nil from a Life that predates it.
    public let needs: [Need]?
    /// Life's outcome when it sees the step done itself (a payment it looks for); nil when it does not.
    public let doneSeen: DoneSeen?
    /// How Life sees a decision's step done now: `payment`, it looks in his accounts while the card is open; `access`, it
    /// decisions his Mac for each step; `tap`, only his word; nil on every other kind.
    public let doneSeenBy: DoneSeenBy?

    public enum DoneSeenBy: String, UnknownTolerant, Sendable {
        case access, payment, tap
        case unknown
    }

    /// His "Change something…" being answered (`answer_decision` `revise`): his words and where it stands; nil when none.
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

    /// Whether he can ask for this card's draft redone (`answer_decision` `revise`): an agent's card with a draft, not
    /// while it is being redone.
    public var canRevise: Bool { draft != nil && !isLifesOwn && revision?.state != .redoing }
    /// While its draft is redone, Send waits (Life refuses it too).
    public var isRedoing: Bool { revision?.state == .redoing }

    /// Set on Life's own cards only, nil on an agent's: it offers "Wrong…", which opens Ask Life on the card.
    public let misread: Misread?
    /// His complaint about this card that the caretaker is at work on: it no longer blocks.
    public let beingFixed: BeingFixed?
    /// The ask this card belongs to (`read_thread`'s `ask`), and the option Life suggests (its id).
    public let ask: String?
    public let recommended: String?
    /// He may tick several options and send them together with Done (`multiSelect`); its plain no stays one tap.
    public let multiSelect: Bool?
    public var isMultiSelect: Bool { multiSelect == true }
    /// A redraft: the older card this one took the place of, and what changed (`changed`).
    public let replacedBy: String?
    /// A draft card's quick edits, a few words each ("More concise"): a tap redrafts (`MainSessionRequest.tap`).
    public let edits: [String]?
    /// What a card that replaces an earlier one on its subject says changed; a redraft says how he asked it.
    public let changed: [Change]?

    /// What changed on a replacing card (`CHANGES`, `memory/decisions/decision-request.ts`): `edit:tap` and `edit:words` mark a redraft,
    /// `edit:hand` his own text in the draft.
    public enum Change: String, UnknownTolerant, Sendable {
        case deadline, condition, option, message
        case editTap = "edit:tap"
        case editWords = "edit:words"
        case editHand = "edit:hand"
        case unknown
    }

    /// What a card of Life's rests on (`causeOf`, `memory/decisions/complaint-decisions.ts`).
    public struct Misread: Decodable, Sendable, Equatable {
        public let cause: String
    }

    /// His complaint at work (`BeingFixed`, `memory/decisions/life-decisions.ts`): the caretaker's open card on it, its question
    /// (`line`) and its Markdown (`context`, with `life:` links); both nil when it has none, or holds more than one complaint.
    public struct BeingFixed: Decodable, Sendable, Equatable {
        public let ask: String
        public let since: Date?
        public let line: String?
        public let context: String?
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

extension Decision {
    /// The agent that asks, in his words: its runtime, else the asker's own name; nil when Life asks itself.
    public func agentName(runtime: RuntimeName?) -> String? {
        if let runtime { return runtime.name }
        return asker.caseInsensitiveCompare("life") == .orderedSame ? nil : asker
    }

    /// Life asks it itself, or he asked it through his own app: no agent hears his words on it.
    public var isLifesOwn: Bool {
        agent == nil && ["life", "owner"].contains { asker.caseInsensitiveCompare($0) == .orderedSame }
    }

    /// Whether he can write its draft's words himself (`answer_decision` `edit`): any draft with words, its files and
    /// reply kept; never a reaction, which has none.
    public var canHandEdit: Bool { draft.map { !$0.bubbleWords.isEmpty && $0.reaction == nil } ?? false }

    /// The matter whose conversation his words on it go to: an agent's card on a matter (its worker hears them); nil on
    /// Life's own question, which Ask Life answers.
    public var conversationMatter: String? { isLifesOwn ? nil : matterID }

    /// Who hears his own words on it (decision 75), as the answer names it ("Tell the caretaker"): its holder by
    /// its standing role, any other agent "the agent"; Life on Life's own question.
    public func hearer(among agents: [RegisteredAgent]) -> String {
        if isLifesOwn { return "Life" }
        switch agents.first(where: { $0.id == agent })?.role {
        case .caretaker?: return "the caretaker"
        default: return "the agent"
        }
    }

    /// The words of what opens his own words on it: "Tell the agent…", or "Ask Life…" on Life's own question.
    public var ownWordsTitle: String { isLifesOwn ? "Ask Life…" : "Tell the agent…" }

    /// A context as he opened it, copied at his tap: an inbox refresh never empties or replaces an open sheet.
    public struct OpenedContext: Identifiable, Equatable, Sendable {
        public let title: String
        public let markdown: String
        /// Its `life:` links' kinds; none for the caretaker's, whose links open by ref all the same.
        public let lifeLinks: [LifeLink]
        /// What its "Open in" opens; nil for the caretaker's.
        public let session: String?

        public var id: String { markdown }
    }

    /// The card's own context, as its link opens it.
    public var ownContext: OpenedContext {
        OpenedContext(
            title: contextLinkTitle ?? "", markdown: context ?? "", lifeLinks: lifeLinks ?? [], session: session)
    }

    /// The caretaker's open question's context, under that question; nil with none.
    public var fixContext: OpenedContext? {
        guard let line = beingFixed?.line, let context = beingFixed?.context else { return nil }
        return OpenedContext(title: line, markdown: context, lifeLinks: [], session: nil)
    }

    /// The person Life suggests for this card (`subject` when it matches a party in `likelyPeople` or `voiceGuesses`,
    /// falling back to `likelyPeople.first` for cards whose subject is not a person ref).
    public var suggestedParty: Party? {
        if let subject {
            if let match = likelyPeople.first(where: { $0.ref == subject }) { return match }
            if let match = voiceGuesses?.first(where: { $0.person.ref == subject })?.person { return match }
        }
        return likelyPeople.first
    }

    /// A card that asks who someone is: no Later, only Skip to the next, so it waits until he says (his ask of 7 Dec 2026).
    public var isAboutWho: Bool {
        switch group {
        case .guessedPerson, .name, .voice, .contactsCard, .samePerson, .atOrganization: true
        case .ending, .newMatter, .yourMove, .agentQuestion, .fix, .unknown: false
        }
    }

    /// The words of the link that opens its context: the code's, by what it asks, never the agent's (the context
    /// sheet's table, decision 81); nil with no context, so a card with none has no link.
    public var contextLinkTitle: String? {
        guard let context, !context.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        if draft != nil { return "Why this reply?" }
        switch group {
        case .ending: return "Why done?"
        case .newMatter, .yourMove: return "What Life saw"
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

    /// The person a guess row asks about: who Life holds the account to be, else the name the question gives.
    public var guessedName: String {
        if let name = networkIdentity?.party?.name ?? suggestedParty?.name { return name }
        return question.replacingOccurrences(of: "Is this ", with: "").replacingOccurrences(of: "?", with: "")
    }

    /// The option he picks by naming someone (`takes` a person, or a person or a name), when the card has one.
    public var namingOption: Option? { options.first { $0.takes == .person || $0.takes == .personOrName } }

    /// Whether the card's own answer is the naming one: then its candidates are drawn as people.
    public var isNamingFilled: Bool { namingOption != nil && filled?.id == namingOption?.id }

    /// His answer by one tap on `option`: nil when that option needs more than the tap (a person, a name or his words).
    /// A your move card's "Hand over" hands over the goal it shows, as a new matter's Start does.
    public func answer(_ option: Option) -> AnswerRequest? {
        guard option.takes == nil else { return nil }
        let goal = isHandOver(option) ? self.goal : nil
        let isLater = option.role == .later || option.role == .putOff
        return AnswerRequest(
            ref: ref, options: [option.id], note: goal, cardVersion: isLater ? nil : cardVersion)
    }

    /// Whether `option` starts an agent on the card's matter: a new matter's Start, a your move's Hand over.
    public func isHandOver(_ option: Option) -> Bool {
        option.role == .start && (group == .newMatter || group == .yourMove)
    }

    /// His answer naming who it is, through the option that takes it: a person Life knows, or a typed name, which is a
    /// new person where the option takes a name (a voice) and someone Life knows by it otherwise.
    public func answer(naming choice: Naming) -> AnswerRequest? {
        guard let option = namingOption else { return nil }
        switch choice {
        case .person(let id):
            return AnswerRequest(ref: ref, options: [option.id], person: id, cardVersion: cardVersion)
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

    /// The option that says the name is an organization (`organization`, `memory/decisions/life-decisions.ts`), on a name card.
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

    /// His own words: with the option he picked that takes them (`option`), else a decision's note (no option); a new
    /// matter's goal goes with its own option that takes them.
    public func answer(words: String, option: String? = nil) -> AnswerRequest? {
        let picked = options.first { $0.takes == .note && (group == .agentQuestion ? $0.id == option : true) }
        if let picked {
            return AnswerRequest(ref: ref, options: [picked.id], note: words, cardVersion: cardVersion)
        }
        return group == .agentQuestion
            ? AnswerRequest(ref: ref, options: [], note: words, cardVersion: cardVersion) : nil
    }

    /// Whether "Something else" is offered: an agent reads a decision's own words; Life's own decisions take only their
    /// options.
    public var takesOwnWords: Bool { group == .agentQuestion }

    /// Whether `request` is his word that the step or matter is done: one option that `ends`, alone, with no words.
    public func isEnding(_ request: AnswerRequest) -> Bool {
        guard request.note == nil, request.options.count == 1 else { return false }
        return options.contains { $0.id == request.options[0] && $0.ends != nil }
    }

    /// The program of the registered agent that asked it (`agent`), while the phone still lists that agent; nil for
    /// any other ask, which then shows no program rather than a guessed one.
    public func askingRuntime(among agents: [RegisteredAgent]) -> RuntimeName? {
        agent.flatMap { id in agents.first { $0.id == id }?.runtimeName }
    }

    /// Its draft goes to someone Life only guesses: the guess is asked beside it (`confirm`).
    public var isRecipientGuessed: Bool { !(confirm ?? []).isEmpty }

    /// The `kind` Life recorded for `ref` in `lifeLinks`; shared by in-app card links and expanded notifications.
    public func linkKind(for ref: String) -> String? {
        lifeLinks?.first { $0.ref == ref }?.kind.rawValue
    }

    /// One muted line on what a tap leads to (calendar add, paid run, or payment verification including a `maybe`
    /// candidate transfer); shared by the app and expanded notifications.
    public var needsFoot: String? {
        if options.contains(where: { $0.adds == true }) {
            return "Add: it goes in your calendar with these reminders."
        }
        if options.contains(where: { $0.runs == true }) { return "I search once and stop at the limit." }
        if doneSeenBy == .payment {
            if doneSeen?.state == .maybe, let line = doneSeen?.line { return line }
            return "I watch your bank and close this when the transfer shows."
        }
        return nil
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
                if !(before?.isLetter ?? false) && !(after?.isLetter ?? false) { found.append(range) }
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
    fileprivate var wordsOrNil: String? {
        let words = trimmingCharacters(in: .whitespacesAndNewlines)
        return words.isEmpty ? nil : words
    }
}

/// An answer icon: each key Life sends (`ANSWER_ICONS`, `apps/server/src/records/answer-icon.ts`: `LifesEnumsTests`
/// decisions), with its SF Symbol; `agent` is the asking agent's mark, drawn by the app. A key this build doesn't know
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
