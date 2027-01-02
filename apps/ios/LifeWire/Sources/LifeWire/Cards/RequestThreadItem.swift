import Foundation
import Wire

// The thread's asks as `read_life_conversation` gives them (`host/life-thread.ts`). Life works out each one's state; the phone
// stores none and adds only `queued`, the answer it holds for when Life is back.

/// An ask in the thread: an open card, or one closed (answered, sent, withdrawn) that his Undo may still reach.
public struct RequestThreadItem: Decodable, Sendable, Equatable, Identifiable {
    public enum ThreadRequestState: String, UnknownTolerant, Sendable {
        case needsYou = "needs_you"
        case later
        /// He approved its message, which goes at its time (`RequestForOwner.scheduledFor`).
        case scheduled
        case underWay = "under_way"
        case waitingOnSomeone = "waiting_on_someone"
        case settled
        case outdated
        case unknown
    }

    /// A closed card: what it was, and what his Undo does.
    public struct Closed: Decodable, Sendable, Equatable {
        public struct Undo: Decodable, Sendable, Equatable {
            /// What the other side will see when it deletes a sent message, else nil.
            public let line: String?
        }
        public struct Withdrawn: Decodable, Sendable, Equatable {
            public let why: String?
            public let replacedBy: String?
            /// His own message in the chat took the draft's place.
            public let ownMessage: OwnMessage?
        }
        public struct OwnMessage: Decodable, Sendable, Equatable {
            public let at: Date
            /// False: it may have gone.
            public let isSent: Bool
            /// Its bubbles; nil when Life has none to show (written in the network's app, deleted, a file alone).
            public let words: [String]?
        }
        /// That it was sent, and when.
        public struct Sent: Decodable, Sendable, Equatable {
            public let at: Date?
        }
        /// His answer: what he picked, his words and when.
        public struct Answer: Decodable, Sendable, Equatable {
            public let at: Date?
            public let note: String?
            public let options: [String]
        }
        /// How an admin command ended (`unknown`: no result yet); absent while it runs.
        public struct Ran: Decodable, Sendable, Equatable {
            public enum Result: String, UnknownTolerant, Sendable {
                case done, failed, nothing
                case unknown
            }
            public let result: Result
            public let lastLine: String?
            public let error: String?
        }
        /// "How am I doing?" on a closed card: his mark so far (nil: none yet). Absent when Life did not ask.
        public struct Rate: Decodable, Sendable, Equatable {
            public let mark: RatingMark?
        }
        public let title: String?
        public let ask: String?
        public let question: String?
        /// What raised it, as he saw it when he tapped (nil once a deletion reached its words).
        public let context: String?
        /// The card's options as offered (with their icon, so a Drop reads Dropped once the card itself is gone).
        public let options: [RequestForOwner.Option]?
        public let answer: Answer?
        public let rate: Rate?
        public let sent: Sent?
        /// When a multi-message send stopped partway: how many went, out of how many, and the short reason.
        public let stopped: AnswerResult.Stopped?
        public let undo: Undo?
        public let withdrawn: Withdrawn?
        /// What his answer's `adds` option made, kept on the closed card so a reopened page still says it.
        public let added: AnswerResult.Outcome?
        public let ran: Ran?
        /// Stamped by Life on T3 runtime approval cards (`agentAccess: "ask"`).
        public let runtimeApproval: RequestForOwner.RuntimeApproval?
        /// Set once the owner taps Continue task on a lapsed or withdrawn runtime approval card.
        public let continuedAt: String?
    }

    public let ref: String
    public let at: Date?
    public private(set) var state: ThreadRequestState
    /// Until when his Later holds it.
    public let later: Date?
    /// The open card, while it can be answered.
    public let requestForOwner: RequestForOwner?
    /// Raw `pushId` preserved when an open request failed to decode on this build, so notification cleanup never
    /// removes a delivered notification for an open request it couldn't decode.
    public let rawPushId: String?
    public private(set) var closed: Closed?
    /// A closed card as he was asked it (its draft, context, options), so its page keeps the card's shape; nil on an
    /// open one, or from a Life before 7 Dec 2026.
    public let asked: RequestForOwner?

    public var id: String { ref }

    /// The matter a request belongs to, for the quiet row under its answers.
    public struct MatterLink: Equatable, Sendable {
        public let id: String
        public let name: String

        public init(id: String, name: String) { (self.id, self.name) = (id, name) }
    }

    /// The matter this request belongs to, whatever its state (open, queued, settled, draft).
    public func matterLink(keptRequest: RequestForOwner? = nil, fallbackName: String = "Matter") -> MatterLink? {
        let source = requestForOwner ?? asked ?? keptRequest
        guard let id = source?.matterID else { return nil }
        let raw = source?.shownMatter?.name.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return MatterLink(id: id, name: raw.isEmpty ? fallbackName : raw)
    }

    private enum CodingKeys: String, CodingKey { case ref, at, state, later, requestForOwner, isOpen }
    private struct PushIDOnly: Decodable { let pushId: String? }

    /// A notification's open card, until the next whole thread read.
    public init(requestForOwner: RequestForOwner) {
        (ref, at, state, later, self.requestForOwner, rawPushId, closed, asked) = (
            requestForOwner.ref, requestForOwner.at, .needsYou, nil, requestForOwner, requestForOwner.pushId, nil, nil
        )
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ref = try c.decode(String.self, forKey: .ref)
        at = try? c.decodeIfPresent(Date.self, forKey: .at)
        state = (try? c.decode(ThreadRequestState.self, forKey: .state)) ?? .unknown
        later = try? c.decodeIfPresent(Date.self, forKey: .later)
        // A missing `isOpen` reads as open, so an ask is never dropped.
        let isOpen = try c.decodeIfPresent(Bool.self, forKey: .isOpen) ?? true
        let decodedRequest = isOpen ? try? c.decodeIfPresent(RequestForOwner.self, forKey: .requestForOwner) : nil
        requestForOwner = decodedRequest
        rawPushId =
            decodedRequest?.pushId
            ?? (isOpen ? (try? c.decodeIfPresent(PushIDOnly.self, forKey: .requestForOwner))?.pushId : nil)
        closed = isOpen ? nil : try? c.decodeIfPresent(Closed.self, forKey: .requestForOwner)
        asked = isOpen ? nil : try? c.decodeIfPresent(RequestForOwner.self, forKey: .requestForOwner)
        // He dealt with it himself: settled like a draft he sent, never out of date.
        if ownMessage?.isSent == true { state = .settled }
    }

    /// His own message that took the place of its draft.
    public var ownMessage: Closed.OwnMessage? { closed?.withdrawn?.ownMessage }

    /// "You answered Ben", or that his own message may have gone; nil when no message of his took its place.
    public var ownMessageLine: String? {
        guard let ownMessage else { return nil }
        guard ownMessage.isSent else { return "Your message may have gone" }
        let name = (asked?.head?.name ?? asked?.draft?.to)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return name.isEmpty ? "You answered" : "You answered \(name)"
    }

    /// How it stands once closed, in the words Life's record says over a reply to it (`lineOf`, `reply-about.ts`); nil
    /// while it is open.
    public var replyLine: String? {
        guard let closed else { return nil }
        if closed.sent != nil { return "Sent" }
        if ownMessage != nil { return "Answered" }
        if closed.withdrawn != nil || state == .outdated { return "No longer needed" }
        guard let answer = closed.answer, asked?.doneSeen?.state != .seen else { return "Done" }
        let isDiscarded = closed.options?.contains { $0.discards == true && answer.options.contains($0.id) } == true
        return isDiscarded ? "Discarded" : "Answered"
    }

    /// The words of the ask: the card's title, open or closed.
    public var title: String { requestForOwner?.title ?? closed?.title ?? "" }
    public var question: String { requestForOwner?.question ?? closed?.question ?? "" }
    /// Whether he can answer it now.
    public var isAnswerable: Bool { state == .needsYou && requestForOwner != nil }
    /// True when this closed card is a lapsed or withdrawn runtime approval that hasn't been continued yet.
    public var canContinueRuntimeApproval: Bool {
        guard !isAnswerable, state == .outdated, closed?.answer == nil else { return false }
        let approval = asked?.runtimeApproval ?? closed?.runtimeApproval ?? requestForOwner?.runtimeApproval
        let continued = asked?.continuedAt ?? closed?.continuedAt ?? requestForOwner?.continuedAt
        return approval != nil && continued == nil
    }
    /// The card's push ID while still open (`needs_you`), preserved even if this build could not decode its `RequestForOwner`.
    public var openPushId: String? { state == .needsYou ? (requestForOwner?.pushId ?? rawPushId) : nil }
    /// This ask as he left it once his answer (`request`, at `at`) went through: settled, in place, with what he
    /// picked and when, until Life's read says otherwise.
    public func answered(_ request: AnswerRequest, at: Date) -> Self {
        var ask = self
        ask.state = .settled
        let sent: Closed.Sent? =
            requestForOwner?.options.contains { $0.outgoing == true && request.options.contains($0.id) } == true
            ? Closed.Sent(at: at) : nil
        ask.closed =
            closed
            ?? Closed(
                title: title, ask: nil, question: question, context: requestForOwner?.context,
                options: requestForOwner?.options,
                answer: .init(at: at, note: request.note, options: request.options),
                rate: nil, sent: sent, stopped: nil, undo: nil, withdrawn: nil, added: nil, ran: nil,
                runtimeApproval: nil, continuedAt: nil)
        return ask
    }

    /// Synthesizes the closed parent and open local remainder card between a partial stop and the host's refresh.
    public func stopped(
        _ stopped: AnswerResult.Stopped, request: AnswerRequest, words: [String], at: Date
    ) -> (closedParent: Self, remainder: Self)? {
        guard let remRef = stopped.remainder, let card = requestForOwner else { return nil }
        let sentCount = min(max(stopped.sent, 0), words.count)
        let unsent = Array(words.dropFirst(sentCount))
        guard !unsent.isEmpty else { return nil }
        let askedWithEdits = card.withEditedDraft(words)
        let closedParent = Self(
            ref: ref, at: self.at, state: .settled, later: nil, requestForOwner: nil, rawPushId: nil,
            closed: Closed(
                title: title, ask: nil, question: question, context: card.context, options: card.options,
                answer: .init(at: at, note: request.note, options: request.options),
                rate: nil, sent: nil, stopped: stopped, undo: nil, withdrawn: nil, added: nil, ran: nil,
                runtimeApproval: nil, continuedAt: nil),
            asked: askedWithEdits)
        let remCard = askedWithEdits.asRemainder(
            ref: remRef, cardVersion: stopped.remainderCardVersion ?? card.cardVersion, unsent: unsent)
        let remainder = Self(
            ref: remRef, at: at, state: .needsYou, later: nil, requestForOwner: remCard, rawPushId: nil,
            closed: nil, asked: nil)
        return (closedParent, remainder)
    }

    private init(
        ref: String, at: Date?, state: ThreadRequestState, later: Date?, requestForOwner: RequestForOwner?,
        rawPushId: String?, closed: Closed?, asked: RequestForOwner?
    ) {
        (self.ref, self.at, self.state, self.later, self.requestForOwner, self.rawPushId, self.closed, self.asked) = (
            ref, at, state, later, requestForOwner, rawPushId, closed, asked
        )
    }

    /// The newest card standing in for `ref`: each `replacedBy` or `remainderOf` child, followed while `ask` knows it.
    /// One his own message took the place of stands for itself.
    public static func latestRef(
        from ref: String, ask: (String) -> Self?, remainderChild: (String) -> String? = { _ in nil }
    ) -> String {
        var (current, seen) = (ref, Set([ref]))
        while let item = ask(current), item.ownMessage == nil,
            let next = item.closed?.withdrawn?.replacedBy ?? item.requestForOwner?.replacedBy
                ?? remainderChild(current),
            seen.insert(next).inserted, ask(next) != nil
        {
            current = next
        }
        return current
    }

    /// Each stopped card's ref to the first of `cards` that holds what was left unsent.
    public static func remainderByParent(_ cards: some Sequence<Self>) -> [String: String] {
        Dictionary(
            cards.compactMap { card in
                (card.requestForOwner ?? card.asked)?.remainderOf.map { ($0, card.ref) }
            }
        ) { first, _ in first }
    }

    /// What his Undo does, when it has one.
    public var undoLine: String? { closed?.undo.map { $0.line ?? "" } }

    /// How its row's mark reads (`ChatLinkRow`): queued while his answer waits for Life; a tick once settled; a clock
    /// while put off to later; a plain dot when it needs him (no colour: it told him nothing, his word of 6 Dec 2026).
    public func marker(isQueued: Bool) -> RequestMarker {
        if isQueued { return .queued }
        switch state {
        case .settled: return .settled
        case .underWay: return .underWay
        case .later, .scheduled: return .later
        case .outdated, .waitingOnSomeone: return .muted
        case .needsYou, .unknown: return .bullet
        }
    }

    /// Subtitle under "Later" in a thread row's long-press menu: non-nil only when the card is answerable, not queued,
    /// not an identity check, and carries a server-chosen `askAgainAt` (SHARED-RULES §11, Group 1 Home).
    public func rowLongPressLaterEffect(isQueued: Bool, now: Date) -> String? {
        guard isAnswerable, !isQueued, let ownerRequest = requestForOwner, !ownerRequest.isAboutWho else { return nil }
        return ownerRequest.laterEffect(now: now)
    }
}

/// Confirmed bubbles and stop reason gathered by walking a remainder card's `remainderOf` ancestors.
public struct RemainderChain: Equatable, Sendable {
    public let sentBubbles: [String]
    public let why: String?

    public init(sentBubbles: [String], why: String?) {
        (self.sentBubbles, self.why) = (sentBubbles, why)
    }

    /// Walks `remainderOf` backward from `item` (cycle- and missing-link-guarded). Returns nil when `item` is not a
    /// remainder or has no closed ancestor in `ask`.
    public static func of(_ item: RequestThreadItem, ask: (String) -> RequestThreadItem?) -> Self? {
        guard let firstParent = (item.requestForOwner ?? item.asked)?.remainderOf else { return nil }
        var seen: Set<String> = [item.ref]
        var cursor: String? = firstParent
        var segments: [[String]] = []
        var immediateWhy: String?
        while let ref = cursor, seen.insert(ref).inserted, let parent = ask(ref) {
            let words = (parent.asked ?? parent.requestForOwner)?.draft?.bubbleWords ?? []
            if let stopped = parent.closed?.stopped {
                if immediateWhy == nil { immediateWhy = stopped.why }
                let taken = min(max(stopped.sent, 0), words.count)
                if taken > 0 { segments.append(Array(words.prefix(taken))) }
            }
            cursor = (parent.asked ?? parent.requestForOwner)?.remainderOf
        }
        let prior = segments.reversed().flatMap(\.self)
        guard !prior.isEmpty || immediateWhy != nil else { return nil }
        return Self(sentBubbles: prior, why: immediateWhy)
    }

    /// `"2 of 4 sent. Lena wrote since."` for the remaining unsent bubbles.
    public func stopLine(remaining: Int) -> String? {
        guard !sentBubbles.isEmpty else { return nil }
        let total = sentBubbles.count + remaining
        let cleanWhy = why?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !cleanWhy.isEmpty else { return "\(sentBubbles.count) of \(total) sent." }
        let end = cleanWhy.last.map { ".!?".contains($0) } == true ? cleanWhy : "\(cleanWhy)."
        return "\(sentBubbles.count) of \(total) sent. \(end)"
    }
}

/// The mark before an ask's row (`RequestThreadItem.marker`).
public enum RequestMarker: Sendable, Equatable {
    case bullet, settled, underWay, muted
    /// His answer, taken while Life is out of reach: drawn as muted, said as queued.
    case queued
    /// Put off to later: settled's variant, muted with a clock and never struck through.
    case later
    /// A change Life confirmed (`MemoryReceipt.Row`): a green tick, its title a link like any other.
    case confirmed
}

/// A thread attachment stays on Life's Mac. Fetch it by ID while its entry is visible (`GET /files/<id>`).
public struct ThreadFile: Codable, Sendable, Hashable, Identifiable {
    public let id: String
    public let name: String
    /// Its mime type (`image/jpeg`).
    public let type: String
    /// Nil once Life no longer holds the bytes; nil too in the phone's own copy before Life's record holds it.
    public var size: Int?

    public init(id: String, name: String, type: String, size: Int? = nil) {
        (self.id, self.name, self.type, self.size) = (id, name, type, size)
    }

    public var isImage: Bool { type.hasPrefix("image/") }
}

/// Entries can include agent follow-ups linked by `follows`.
public struct ThreadWireEntry: Codable, Sendable, Equatable, Identifiable {
    /// A reaction on it: Life's on his words (`by` `life`), his on the answer (`by` `owner`).
    public struct Reaction: Codable, Sendable, Equatable {
        public let by: String
        public let with: String
        public let at: Date?
    }

    /// Structured metadata for a computer update announcement row (`host_update:<target>`).
    public struct HostUpdateNotice: Codable, Sendable, Equatable {
        public let target: String

        public init(target: String) {
            self.target = target
        }
    }

    /// What his words were about, over them in his bubble (glossary, "reply header"): Life's own words for it, with
    /// what opens it. None for a plain ask, or once he deleted or hid it.
    public struct About: Codable, Sendable, Equatable {
        public enum Kind: String, UnknownTolerant, Codable, Sendable {
            case mail, matter, message, person, request, unknown

            /// Life's line for it while nothing came of it yet, drawn until Life's record says how it stands.
            var line: String {
                switch self {
                case .mail: "Draft mail"
                case .message: "Draft message"
                case .matter: "Matter"
                case .person: "Person"
                case .request, .unknown: "Request"
                }
            }
        }
        public let kind: Kind
        public let line: String
        public let ref: String
        public let title: String

        /// `line`: how it stands (`RequestThreadItem.replyLine`), when something came of it.
        public init(_ kind: Kind, ref: String, title: String, line: String? = nil) {
            (self.kind, self.line, self.ref, self.title) = (kind, line ?? kind.line, ref, title)
        }

        /// His words as they go to Life, which has no bubble to read the title from.
        public func told(_ words: String) -> String {
            words.isEmpty ? "About \(title)" : "About \(title): \(words)"
        }

        /// His own words, without the title the header shows.
        public func own(_ words: String) -> String {
            if words == told("") { return "" }
            let prefix = "About \(title): "
            return words.hasPrefix(prefix) ? String(words.dropFirst(prefix.count)) : words
        }
    }

    /// Structured metadata for an answer Life gave a peer's Life directly (`peer-tools.ts`).
    public struct PeerDirect: Codable, Sendable, Equatable {
        public let peerId: String
        public let peerName: String
        public let asked: String?
        public let replied: String

        public init(peerId: String, peerName: String, asked: String? = nil, replied: String) {
            self.peerId = peerId
            self.peerName = peerName
            self.asked = asked
            self.replied = replied
        }
    }

    /// Structured metadata for an exchange the live voice answered without asking Life (`voice_exchange`).
    public struct VoiceExchange: Codable, Sendable, Equatable {
        public let heard: String

        public init(heard: String) {
            self.heard = heard
        }
    }

    /// Grounded live progress step recorded while an ask is still running, never invented.
    public struct Progress: Codable, Sendable, Equatable {
        public let verb: String
        public let what: String
        public let at: Date?
    }

    /// Grounded presentation of handed work in the thread: running work always shows under way;
    /// non-running handed work shows its explicit wait or its current grounded Matter status.
    public enum HandedPresentation: Equatable, Sendable {
        case underWay
        case assigned
        case waiting(String)
        case waitingOnSomeone(String)
        case settled(String)
        case stopped(String)
        case status(String)
    }

    /// Work handed on from it: what kind, since when, how long that kind takes (a median of the last, ms), its agent's
    /// quiet line, wait details, and the matter it works on.
    public struct Handed: Codable, Sendable, Equatable {
        /// `HandedKind` (`agent-service-reads/agent-service-turn-reads.ts`): `HANDED_KINDS` and `project`.
        public enum Kind: String, UnknownTolerant, Codable, Sendable {
            case booking, lookup, other, project, redraft, reply, research
            case unknown
        }
        private enum CodingKeys: String, CodingKey {
            case kind, since, estimateMs, running, doing, matter, provider, matterStatus, activity, outcome, waiting,
                waitUntil
            case subject = "title"
        }
        public let kind: Kind
        public let since: Date?
        public let estimateMs: Int?
        /// Whether an agent's turn still runs on it; nil in a copy the phone kept from before Life said it.
        public var running: Bool?
        /// What its agent says it does now, else nil.
        public let doing: String?
        /// Server-projected plain title (matter title, agent name, quiet line, or owner's words), else nil.
        public let subject: String?
        /// The matter its work is on, else nil: the page its row opens.
        public let matter: String?
        /// T3's kind of the provider its agent runs on, for its mark; nil when unknown.
        public let provider: String?
        /// Current Matter status when known (`open`, `waiting_on_someone`, `closed`, etc.).
        public var matterStatus: String?
        public var activity: String?
        /// Plain outcome line when stopped by the owner (e.g. `"Stopped, nothing booked"`).
        public var outcome: String?
        /// Whether the assignment paused with an explicit wait.
        public var waiting: Bool?
        /// Next scheduled check instant for an explicit wait.
        public var waitUntil: Date?

        public var presentation: HandedPresentation? {
            presentation(at: nil)
        }

        public func presentation(at now: Date?, calendar: Calendar = .current) -> HandedPresentation? {
            if running == true { return .underWay }
            if activity == "stopped" { return .stopped(outcome?.wordsOrNil ?? "Stopped") }
            if activity == "reported" { return nil }  // The follow-up carries the outcome.
            if activity == "failed" { return .status("Agent run failed") }
            if let raw = matterStatus?.wordsOrNil, ["done", "closed", "settled", "stuck"].contains(raw) {
                return raw == "stuck" ? .status("Needs attention") : .settled("Matter closed")
            }
            if let wait = waitLine(at: now, calendar: calendar) {
                return .waiting(wait)
            }
            guard let raw = matterStatus?.wordsOrNil else {
                return activity == "unknown" ? .status("Outcome unknown") : .assigned
            }
            return switch raw {
            case "waiting_on_someone": .waitingOnSomeone("Waiting on someone")
            case "closing": .status("Wrapping up")
            case "moving": .assigned
            case "dormant": .status("Quiet")
            default: .status(raw.replacingOccurrences(of: "_", with: " ").capitalized)
            }
        }

        /// Plain one-line subtitle for an explicit wait: next check time when in the future, else "Waiting".
        private func waitLine(at now: Date?, calendar: Calendar) -> String? {
            if let now, let until = waitUntil, let check = Self.nextCheckText(until, now: now, calendar: calendar) {
                return check
            }
            return waiting == true || (now == nil && waitUntil != nil) ? "Waiting" : nil
        }

        private static func nextCheckText(_ until: Date, now: Date, calendar: Calendar) -> String? {
            guard until > now else { return nil }
            let time = until.formatted(
                Date.FormatStyle(calendar: calendar, timeZone: calendar.timeZone).hour().minute())
            if calendar.isDate(until, inSameDayAs: now) {
                return "Next check \(time)"
            }
            if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now),
                calendar.isDate(until, inSameDayAs: tomorrow)
            {
                return "Next check tomorrow \(time)"
            }
            let day = until.formatted(
                Date.FormatStyle(calendar: calendar, timeZone: calendar.timeZone).weekday(.abbreviated))
            return "Next check \(day) \(time)"
        }

        /// Its row's title: what is being done, its matter/agent title, else its kind's; never his ask again.
        public var title: String {
            if running != true {
                if let subject = subject?.wordsOrNil { return subject }
                if let doing = doing?.wordsOrNil { return doing }
                return switch kind {
                case .booking: "Booking"
                case .lookup: "Lookup"
                case .research: "Research"
                case .reply: "Reply"
                case .redraft: "Redraft"
                case .project: "Project"
                case .other, .unknown: "Follow-up"
                }
            }
            if let doing = doing?.wordsOrNil { return doing }
            if let subject = subject?.wordsOrNil { return subject }
            return switch kind {
            case .booking: "Booking it"
            case .lookup: "Looking it up"
            case .research: "Researching it"
            case .reply: "Writing the reply"
            case .redraft: "Redrafting the message"
            case .project: "Working on the project"
            case .other, .unknown: "Working on it"
            }
        }
    }

    /// Local receipts from this phone's completed reply, retained across conversation reads.
    public var memoryReceipt: MemoryReceipt?
    public var replyEntry: Int?
    public var askKey: String?
    public var pressId: String?
    public var isPendantPaused: Bool?
    public var markedWakeEnd: String?
    /// Interrupted while Life worked on it: the phone offers Continue.
    public var canContinue: Bool?
    /// Interrupted by an active provider limit with no alternative: hide immediate Continue and never raw-resend.
    public var isBlocked: Bool?
    /// Fixed next action for a classified pre-prompt refusal (`FAILURE_ACTIONS`).
    public var failureAction: MainSessionFailureAction?
    /// Life could not tell that his voice said it, as its ledger holds it. Nil from an older Life.
    public var isVoiceUnverified: Bool?
    /// Life's number for the entry: what a reaction names.
    public let id: Int
    public var timeZone: String?
    public let at: Date
    public let words: String?
    public let answer: String?
    public let answeredAt: Date?
    public let error: String?
    public let follows: Int?
    public var handed: [Handed]
    public let reactions: [Reaction]
    public let refs: [String]
    public var files: [ThreadFile]?
    public var progress: Progress?
    /// A spoken ask's matched on-device wake start (the `start` this phone posted), else nil: the one key that moves
    /// that wake's `SpokenAskState` on.
    public var wakeStart: Date?
    /// Captured start of this spoken entry's speech (`instruction.at`, or the wake start for a tap/verified send).
    public var speechStart: Date?
    /// Captured end of this spoken entry's speech (`timing.ended`, or the submitted audio end for a tap/verified send).
    public var speechEnd: Date?
    /// One recorded turn on the voice server (`jobId`, `turnIndex`), carried on voice-refused spoken entries so
    /// "That was me" can confirm that exact turn.
    public struct VoiceTurnRef: Codable, Sendable, Equatable {
        public let jobId: String
        public let turnIndex: Int

        public init(jobId: String, turnIndex: Int) {
            (self.jobId, self.turnIndex) = (jobId, turnIndex)
        }
    }

    /// The full capture stays in words. The opening, when present, is only a preview; `turn`, when present on a
    /// voice-refused spoken entry, names the exact turn the owner can confirm with "That was me".
    public struct Spoken: Codable, Sendable, Equatable {
        public let opening: String?
        public let turn: VoiceTurnRef?

        public init(opening: String? = nil, turn: VoiceTurnRef? = nil) {
            (self.opening, self.turn) = (opening, turn)
        }
    }
    public var spoken: Spoken?

    /// A reminder of his as it stands now (`ShownReminder`, `agent-service-reads/reminder-reads.ts`): his taps send its
    /// `id`, `revision` and `ring` back. Each is drawn once on the thread, on the newest entry that names it.
    public struct Reminder: Codable, Sendable, Equatable {
        public enum State: String, UnknownTolerant, Codable, Sendable {
            case waiting, done, later, stopped
            /// Nothing to answer: it rings at `next`.
            case set
            /// Its time was changed: this ring takes no answer.
            case over
            case unknown
        }
        /// When it rings again after his Later.
        public var again: Date?
        /// When he said Done or Later.
        public var answeredAt: Date?
        /// The time it is for: earlier than the entry's own when it rang late or again.
        public let due: Date?
        public let id: String
        /// Its ring came late: its row says so beside `line`.
        public let late: Bool?
        /// One useful fact under the title.
        public let line: String?
        /// When it rings next.
        public let next: Date?
        public var revision: Int
        public let ring: Int
        /// Life skipped this ring on proof it was done: why, as the row's second line.
        public let skipped: String?
        /// What its ring plays; nil: his choice for reminders.
        public var sound: String?
        public var state: State
        public let title: String
        /// His newest change or answer can be taken back.
        public var undo: Bool?
        /// Unanswered past this, it no longer matters and leaves the thread.
        public let until: Date?
        /// What a repeating one does, in Life's words, its hours for the phone to write: "Weekdays at {10:00}".
        public let when: String?

        /// Whether it stopped mattering with no answer from him.
        public func isOver(at now: Date) -> Bool { state == .waiting && until.map { $0 <= now } == true }
        /// As a row of an answer shows it: past `until` unanswered, one that repeats waits for its next time and another is
        /// gone.
        public func row(at now: Date) -> Self? {
            guard isOver(at: now) else { return self }
            guard when != nil, next != nil else { return nil }
            var row = self
            row.state = .set
            return row
        }
    }
    /// What the notification of this answer plays; nil: his choice for answers.
    public var sound: String?
    /// The one this entry is a ring of.
    public var reminder: Reminder?
    /// Those an answer set, changed, stopped or lists.
    public var reminders: [Reminder]?
    public var about: About?
    /// Structured metadata for a direct peer answer (`peer_direct`).
    public var peerDirect: PeerDirect?
    /// Structured metadata for an exchange the live voice answered without asking Life (`voice_exchange`).
    public var voiceExchange: VoiceExchange?
    /// Structured metadata for a computer update announcement (`host_update:<target>`).
    public var hostUpdate: HostUpdateNotice?
    /// True when tapping this answer's notification (while fresh) should start a live voice conversation.
    public var startsLiveVoice: Bool?
}

/// Main session snapshot carried on the first page of `read_life_conversation` (`main-session-status.ts`).
public struct MainSessionStatus: Decodable, Equatable, Sendable {
    public struct ContextUsage: Decodable, Equatable, Sendable {
        public let usedTokens: Int
        public let maxTokens: Int?
        public let autoCompactThreshold: Int?

        public init(usedTokens: Int, maxTokens: Int? = nil, autoCompactThreshold: Int? = nil) {
            self.usedTokens = usedTokens
            self.maxTokens = maxTokens
            self.autoCompactThreshold = autoCompactThreshold
        }
    }

    public enum CacheState: String, UnknownTolerant, Sendable {
        case warm, expiring, expired
        case likelyWarm = "likely_warm"
        case likelyCold = "likely_cold"
        case uncertain, working, fresh, switching, new, offline, updating, multiple, unknown
    }

    public struct CacheStatus: Decodable, Equatable, Sendable {
        public let state: CacheState
        public let expiresAt: Date?
        public let ttlMs: Int?
        public let completedAt: Date?
        public struct Estimate: Decodable, Equatable, Sendable {
            public let minute: Int
            public let state: CacheState
        }
        public let forecast: [Estimate]?
        public let cachedPercent: Int?

        public init(
            state: CacheState, expiresAt: Date? = nil, ttlMs: Int? = nil,
            completedAt: Date? = nil, cachedPercent: Int? = nil
        ) {
            self.state = state
            self.expiresAt = expiresAt
            self.ttlMs = ttlMs
            self.completedAt = completedAt
            self.forecast = nil
            self.cachedPercent = cachedPercent
        }
    }

    public let provider: String?
    public let providerName: String?
    public let model: String?
    public let effort: String?
    public let compacting: Bool
    public let working: Bool
    public let context: ContextUsage?
    public let cache: CacheStatus?
    public let pendingSwitch: AIAccountsOverview.SwitchState?

    public init(
        provider: String? = nil, providerName: String? = nil, model: String? = nil, effort: String? = nil,
        compacting: Bool = false, working: Bool = false, context: ContextUsage? = nil, cache: CacheStatus? = nil,
        pendingSwitch: AIAccountsOverview.SwitchState? = nil
    ) {
        self.provider = provider
        self.providerName = providerName
        self.model = model
        self.effort = effort
        self.compacting = compacting
        self.working = working
        self.context = context
        self.cache = cache
        self.pendingSwitch = pendingSwitch
    }
}

/// One page of `read_life_conversation`: its asks and its entries.
public struct ThreadRead: Decodable, Sendable, Equatable, ParsedRead, NamesParties, VersionedRead {
    /// Cursor to continue reading older entries inside the same 3-day window (`read_life_conversation`).
    public struct NextEntries: Decodable, Equatable, Sendable {
        public let before: String
        public let beforeId: Int
    }

    /// Every request of the page: the first page holds every open one, whatever it is about.
    public let cards: [RequestThreadItem]
    public let entries: [ThreadWireEntry]
    public let earlier: String?
    public let nextEntries: NextEntries?
    public let version: String?
    public struct Deleted: Decodable, Equatable, Sendable {
        public let id: Int
        public let askKey: String?
    }
    /// Ephemeral predicted follow-up for the latest completed main-session reply (`read_life_conversation`).
    public struct PromptSuggestion: Decodable, Equatable, Sendable {
        public let entry: Int
        public let text: String

        public init(entry: Int, text: String) {
            self.entry = entry
            self.text = text
        }
    }

    public let deleted: [Deleted]
    public let matchedEntryId: Int?
    public let mainSession: MainSessionStatus?
    public let promptSuggestion: PromptSuggestion?
    /// The entries whose question he can still tap, in every page he holds; none on an older page's read.
    public let openQuestions: Set<Int>?
    /// Life's join gap for a spoken ask (`ASK_JOIN_GAP_MS`): more of his speech within it joins the same ask.
    public let askJoinGapMs: Int?
    /// The broken setup he switched off himself, by ref: a line that ends this way was not fixed.
    public let setupTurnedOff: Set<String>?
    private let byRef: [String: RequestThreadItem]
    /// Each stopped card's ref to the card holding what was left unsent. Built once: every row asks for it as it draws.
    private let remainderByParent: [String: String]

    private enum CodingKeys: String, CodingKey {
        case items, earlier, nextEntries, version, matchedEntryId, deleted, mainSession, promptSuggestion,
            openQuestions, askJoinGapMs,
            setupTurnedOff
    }
    private struct Kind: Decodable { let kind: String }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        earlier = try c.decodeIfPresent(String.self, forKey: .earlier)
        nextEntries = try c.decodeIfPresent(NextEntries.self, forKey: .nextEntries)
        version = try c.decodeIfPresent(String.self, forKey: .version)
        deleted = try c.decodeIfPresent([Deleted].self, forKey: .deleted) ?? []
        matchedEntryId = try c.decodeIfPresent(Int.self, forKey: .matchedEntryId)
        mainSession = try c.decodeIfPresent(MainSessionStatus.self, forKey: .mainSession)
        promptSuggestion = try c.decodeIfPresent(PromptSuggestion.self, forKey: .promptSuggestion)
        openQuestions = try c.decodeIfPresent(Set<Int>.self, forKey: .openQuestions)
        askJoinGapMs = try c.decodeIfPresent(Int.self, forKey: .askJoinGapMs)
        setupTurnedOff = try c.decodeIfPresent(Set<String>.self, forKey: .setupTurnedOff)
        var cards: [RequestThreadItem] = []
        var entries: [ThreadWireEntry] = []
        var items = try c.nestedUnkeyedContainer(forKey: .items)
        while !items.isAtEnd {
            let item = try items.superDecoder()
            switch (try? Kind(from: item))?.kind {
            case "ask": if let ask = try? RequestThreadItem(from: item) { cards.append(ask) }
            case "entry": if let entry = try? ThreadWireEntry(from: item) { entries.append(entry) }
            default: break
            }
        }
        (self.cards, self.entries) = (cards, entries)
        byRef = Dictionary(cards.map { ($0.ref, $0) }) { first, _ in first }
        remainderByParent = RequestThreadItem.remainderByParent(cards)
    }

    public var parties: [Party] { cards.flatMap { $0.requestForOwner?.parties ?? [] } }
    public func ask(_ ref: String) -> RequestThreadItem? { byRef[ref] }
    public func remainderChild(of ref: String) -> String? { remainderByParent[ref] }
    /// What waits on him right now, still answerable: the app's badge counts only these, never every open request.
    public var waiting: [RequestThreadItem] {
        cards.filter { $0.isAnswerable && $0.requestForOwner?.isWaitingOnOwner == true }
    }
    /// The voices he can name now: they fold into one row (`CardRow.voices`).
    public var voices: [RequestThreadItem] { cards.filter { $0.isAnswerable && $0.requestForOwner?.group == .voice } }
}

/// His answers taken while Life was out of reach, kept to go in order when it is back: each with the key of its tap and
/// the Life it was decided for, so none is sent twice or to another Life. Persisted by the store.
public struct QueuedAnswers: Codable, Sendable, Equatable {
    public struct Entry: Codable, Sendable, Equatable {
        public let request: AnswerRequest
        public let key: String
        public let origin: URL
        public let clientID: String
        public let at: Date

        public init(request: AnswerRequest, key: String, origin: URL, clientID: String, at: Date) {
            (self.request, self.key, self.origin) = (request, key, origin)
            (self.clientID, self.at) = (clientID, at)
        }
    }

    public private(set) var entries: [Entry] = []

    public init() {}

    /// Entry by entry: one kept by an older build in a shape this one no longer sends (a string `edit`) is dropped
    /// alone, its card still open, never every answer he queued.
    public init(from decoder: any Decoder) throws {
        struct Kept: Decodable {
            let entry: Entry?
            init(from decoder: any Decoder) { entry = try? Entry(from: decoder) }
        }
        entries = try decoder.container(keyedBy: CodingKeys.self).decode([Kept].self, forKey: .entries)
            .compactMap(\.entry).filter { !$0.request.changesDraft }
    }

    private enum CodingKeys: String, CodingKey { case entries }

    public func holds(_ ref: String) -> Bool { entries.contains { $0.request.ref == ref } }

    /// The queued entry waiting for `ref`, if any.
    public func entry(for ref: String) -> Entry? { entries.first { $0.request.ref == ref } }

    /// One answer per ask: a later one replaces the earlier. Never an edit or a change of a draft.
    public mutating func add(_ request: AnswerRequest, key: String, origin: URL, clientID: String, at: Date) {
        guard !request.changesDraft else { return }
        entries.removeAll { $0.request.ref == request.ref }
        entries.append(Entry(request: request, key: key, origin: origin, clientID: clientID, at: at))
    }

    public mutating func remove(_ ref: String) { entries.removeAll { $0.request.ref == ref } }
}
