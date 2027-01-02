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
            /// How it was answered; `auto`: Life signed in without asking.
            public var via: String?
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
        public let purchaseResult: Purchase.Result?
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

    /// "Signed in to example.com for <task>" when Life signed in without asking.
    public var autoSignInLine: String? {
        guard closed?.answer?.via == "auto",
            let site = (asked ?? requestForOwner)?.needs?.lazy.compactMap(\.signInSite).first
        else { return nil }
        let task = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return task.isEmpty ? "Signed in to \(site)" : "Signed in to \(site) for \(task)"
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
                purchaseResult: nil, runtimeApproval: nil, continuedAt: nil)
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
                purchaseResult: nil, runtimeApproval: nil, continuedAt: nil),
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
        guard isAnswerable, !isQueued, let ownerRequest = requestForOwner, !ownerRequest.isAboutWho,
            !ownerRequest.isPurchase
        else { return nil }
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
