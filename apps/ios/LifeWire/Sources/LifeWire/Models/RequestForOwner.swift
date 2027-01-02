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
        public let pays: Bool?
        public let purchaseReport: PurchaseReport?

        public struct PurchaseReport: Decodable, Equatable, Sendable {
            public let attempt: String
            public let outcome: String
        }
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

}

extension RequestForOwner {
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
