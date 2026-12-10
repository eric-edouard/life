import LifeWire
import Foundation
import Observation

/// One Messaging answer through `MessagingStore.answerSend`: his typed card (asked, then answered with Send), an answer
/// on a card already asked (an agent's draft sent as is, a Try again), or an agent draft he changed (its edit, then
/// Send on the copy the edit returns).
public enum ChatAnswer: Sendable, Equatable {
    case typed(TypedCard)
    case card(AnswerRequest)
    /// An answer on a card already asked that sends nothing ("Don't send", "Later"): only Life's reach is asked, never
    /// the chat's network (pick P6: a network down mutes only what touches it).
    case sendsNothing(AnswerRequest)
    case editThenSend(DraftEditSubmission, option: String)
}

/// How a Messaging answer ended. Out of reach (Life, or the chat's network): nothing more was called, and his words go
/// back to the composer; never queued (D18).
public enum ChatAnswerEnd: Sendable, Equatable {
    case outOfReach
    /// Life refused to ask it, with its words.
    case notAsked(String)
    /// Answered on `ref` (the copy an edit returned, the typed card asked): how it went.
    case answered(ref: String, ActionState<ActionProof>)

    /// Why a one-tap send (a reaction, a forward) didn't go, in Life's words; nil once it went.
    public var whyNotSent: String? {
        switch self {
        case .outOfReach: "Life or the chat’s app is out of reach"
        case .notAsked(let why): why
        case .answered(_, let state):
            if DraftDelivery(state) == .sent {
                nil
            } else if case .failed(let failure, _) = state {
                failure.reason
            } else {
                "It wasn’t confirmed"
            }
        }
    }
}

/// A chat page's Sends (§5.1 "Several in a row", §10.5): the one going, then the ones he sent meanwhile, held (drawn at
/// 60%, never asked) until the one going is `sent` (its last bubble confirmed). Any other end of it (not sent, may have
/// gone, refused, out of reach), reach lost, or leaving the page gives every held Send back to the composer, in order,
/// as he composed it; nothing is ever asked on its own when reach returns. A Send stopped because someone wrote is his
/// `blocked` card: back in the composer, and Send with its draft unchanged answers it again (from the block).
@MainActor @Observable
public final class ChatSends {
    public struct Outgoing: Identifiable, Equatable, Sendable {
        public let id: UUID
        public var card: TypedCard
        /// The card it answers: the typed card once asked, a stopped run's remainder after a Try again.
        public var ref: String?
        public var cardVersion: String?
        public var askedAt: Date?
        public var phase: Phase
    }

    public enum Phase: Equatable, Sendable {
        /// Behind the Send going: not asked.
        case held
        /// Asked and answered, or being: its bubbles read the answer's `ActionState` by `ref`.
        case going
        /// Sent: it stands in for its message until the page shows it (`sentByCard`).
        case sent
        /// It did not go, or may have: kept in place with its reason (and Try again when Life allows).
        case ended(ActionFailure)
    }

    /// His edit of one of his sent messages: its new words, drawn on that message's own bubble.
    public struct Edit: Equatable, Sendable {
        public let words: String
        /// It went: its words stay on the bubble until the page shows them.
        public var isSent: Bool
    }

    /// Confirmed sends are reloadable from Life; unfinished or uncertain work pins its composer.
    public var hasUnfinishedWork: Bool {
        outgoing.contains { if case .sent = $0.phase { false } else { true } }
            || edits.values.contains { !$0.isSent }
    }

    /// His Sends on this page, in order.
    public private(set) var outgoing: [Outgoing] = []
    /// His edits on this page, by the message each changes: pending on that bubble, never a new one.
    public private(set) var edits: [MessageRef: Edit] = [:]
    /// His typed card a "wrote since" stopped: its words are back in the composer.
    public private(set) var blocked: Outgoing?
    /// Who wrote while he typed, for the banner over the composer; nil once he sent again or left.
    public private(set) var movedBy: String?
    /// Life's refusal of his last Send, shown over the composer until his next.
    public private(set) var refusal: String?
    /// The agent card a "wrote since" stopped: Life redrafts it; nil once a newer draft or suggestion landed, or he
    /// sent again.
    public private(set) var redrafting: String?

    /// A typed card lapses 1 h after its ask (`onSilence: drop`): a later Try again asks it anew.
    public static let lapse: TimeInterval = 3600

    /// One answer through `MessagingStore.answerSend`, told the typed card's ref and `cardVersion` as soon as it is asked.
    typealias AnswerSend =
        @MainActor (ChatAnswer, _ asked: @escaping @MainActor (String, String) -> Void) async -> ChatAnswerEnd

    private let answerSend: AnswerSend
    private let now: @Sendable () -> Date
    /// The newest message of the chat a send goes into, as the page draws it now.
    private let newest: @MainActor (ChatRef) -> MessageRef?
    /// Hands a matter back to Life (`ThreadCards.handBackMatter`).
    private let handBackMatter: @MainActor (String) async -> Void
    /// The cards whose message the page shows now (`sentByCard`).
    private var shownByCards: Set<String> = []
    /// The words the page shows now on each message he edits.
    private var shownTexts: [MessageRef: String] = [:]
    /// Puts Sends back in the composer, in order.
    @ObservationIgnored public var giveBack: @MainActor ([ReturnedSend]) -> Void = { _ in }

    init(
        now: @escaping @Sendable () -> Date, newest: @escaping @MainActor (ChatRef) -> MessageRef?,
        handBackMatter: @escaping @MainActor (String) async -> Void = { _ in }, answerSend: @escaping AnswerSend
    ) {
        (self.now, self.newest, self.handBackMatter, self.answerSend) = (now, newest, handBackMatter, answerSend)
    }

    private var isGoing: Bool { outgoing.contains { $0.phase == .going } }

    /// His Send of `card`: asked now, or held behind the one going. The blocked card's draft sent unchanged (words,
    /// translations, files, reply) answers that same card again: it counts from the block, so the message that stopped
    /// it never stops it again.
    public func send(_ card: TypedCard, id: UUID = UUID()) async {
        (refusal, movedBy, redrafting) = (nil, nil, nil)
        if let message = card.editedMessage { await edit(message, card); return }
        var one = Outgoing(id: id, card: card, phase: .held)
        if let blocked, blocked.card.draft == card.draft { (one.ref, one.askedAt) = (blocked.ref, blocked.askedAt) }
        blocked = nil
        outgoing.append(one)
        guard !isGoing else { return }
        await go(one.id)
    }

    /// Try again on a Send that did not go: a new answer on its card (a stopped run's, on its remainder), never
    /// automatic.
    public func tryAgain(_ id: UUID) async {
        guard let one = outgoing.first(where: { $0.id == id }), case .ended(let failure) = one.phase,
            failure.canTryAgain, !isGoing
        else { return }
        await go(id, after: failure)
    }

    /// His answer on an agent's draft card from the page (`ref`): sent as drafted, or as he changed it. Someone wrote
    /// since: the banner names them, and Life is redrafting until `redrafted()`; a changed one's words become his own
    /// draft in the composer (Send asks them as a new typed card, never on the edit's copy) and its matter goes back to
    /// Life, which his sent edit had kept his (§10.5 "Thread moved").
    public func answerDraft(_ answer: ChatAnswer, ref: String) async -> ChatAnswerEnd {
        (refusal, movedBy, redrafting) = (nil, nil, nil)
        let end = await answerSend(answer) { _, _ in }
        switch end {
        case .answered(_, .failed(let failure, _)) where failure.isWroteSince:
            (movedBy, redrafting) = (failure.wrote?.by, ref)
            if case .editThenSend(let submission, _) = answer {
                giveBack([ReturnedSend(bubbles: submission.words.map { ComposerBubble(words: $0) })])
                if let matter = submission.edit.matter { await handBackMatter(matter) }
            }
        case .notAsked(let why): refusal = why
        default: break
        }
        return end
    }

    /// A newer draft or suggestion landed: the redraft is over.
    public func redrafted() { redrafting = nil }

    /// Reach went away (Life, or the chat's network), or he left the page: every held Send back to the composer.
    public func stopHolding() {
        let held = outgoing.filter { $0.phase == .held }
        guard !held.isEmpty else { return }
        outgoing.removeAll { $0.phase == .held }
        giveBack(held.map(\.card.returned))
    }

    /// The cards whose message the page now shows (`sentByCard`): their sent Sends stand in for them no more, now or
    /// once sent (the message may land before the answer ends).
    public func shown(byCards refs: Set<String>) {
        shownByCards = refs
        dropShown()
    }

    /// The words the page now shows on each message he edits: a sent edit stands in for them no more once they match.
    /// A bridged edit's message keeps its own id (its `sentByCard` names the edit's event), so words, never cards.
    public func shown(texts: [MessageRef: String]) {
        shownTexts = texts
        dropShown()
    }

    private func dropShown() {
        outgoing.removeAll { $0.phase == .sent && $0.ref.map(shownByCards.contains) == true }
        edits = edits.filter { !($0.value.isSent && shownTexts[$0.key] == $0.value.words) }
    }

    /// His edit of `message`: its bubble shows the new words at once, pending until it went; never held behind his
    /// Sends, never drawn as a new message. If it did not go, his words go back to the composer, editing it again.
    private func edit(_ message: MessageRef, _ card: TypedCard) async {
        edits[message] = Edit(words: card.words.first ?? "", isSent: false)
        let end = await answerSend(.typed(card)) { _, _ in }
        guard let why = end.whyNotSent else {
            edits[message]?.isSent = true
            dropShown()
            return
        }
        edits[message] = nil
        if end != .outOfReach { refusal = why }
        giveBack([card.returned])
    }

    private func isLapsed(_ one: Outgoing) -> Bool {
        guard let askedAt = one.askedAt else { return true }
        return now().timeIntervalSince(askedAt) >= Self.lapse
    }

    private func go(_ id: UUID, after failure: ActionFailure? = nil) async {
        guard let at = outgoing.firstIndex(where: { $0.id == id }) else { return }
        outgoing[at].phase = .going
        let answer: ChatAnswer
        if let ref = outgoing[at].ref, !isLapsed(outgoing[at]) {
            answer = .card(
                AnswerRequest(ref: ref, options: [TypedCard.send], cardVersion: outgoing[at].cardVersion)
                    .retried(after: failure.map { .failed($0, steps: []) } ?? .idle))
        } else {
            // Never asked, or past its lapse: the same words asked anew, seen up to the newest now (§5.1 "Outcomes").
            if outgoing[at].ref != nil {
                outgoing[at].card.seenUpTo = newest(outgoing[at].card.chat) ?? outgoing[at].card.seenUpTo
            }
            answer = .typed(outgoing[at].card)
        }
        let end = await answerSend(answer) { [weak self, now] ref, cardVersion in
            guard let self, let at = self.outgoing.firstIndex(where: { $0.id == id }) else { return }
            (self.outgoing[at].ref, self.outgoing[at].cardVersion, self.outgoing[at].askedAt) = (
                ref, cardVersion, now()
            )
        }
        guard let at = outgoing.firstIndex(where: { $0.id == id }) else { return }
        switch end {
        case .outOfReach:
            giveBackAll(from: at)
        case .notAsked(let why):
            refusal = why
            giveBackAll(from: at)
        case .answered(let ref, let state):
            outgoing[at].ref = ref
            if DraftDelivery(state) == .sent {
                outgoing[at].phase = .sent
                dropShown()
                if let next = outgoing.first(where: { $0.phase == .held }) { await go(next.id) }
            } else if case .failed(let failure, _) = state, failure.isWroteSince, let wrote = failure.wrote {
                // Someone wrote while he typed: his words back in the field, this card his to answer again.
                blocked = outgoing[at]
                blocked?.phase = .ended(failure)
                movedBy = wrote.by
                giveBackAll(from: at)
            } else {
                // Not sent, or ended unconfirmed (no failure, never `sent`): it ends here either way, so it never
                // blocks the page's next Send.
                let failure =
                    if case .failed(let failure, _) = state { failure } else {
                        ActionFailure(reason: "It wasn’t confirmed", retry: .no, mayHaveHappened: true)
                    }
                outgoing[at].phase = .ended(failure)
                stopHolding()
            }
        }
    }

    /// The Send at `at` and every one held behind it, back to the composer in order.
    private func giveBackAll(from at: Int) {
        let back = [outgoing[at]] + outgoing.filter { $0.phase == .held && $0.id != outgoing[at].id }
        let ids = Set(back.map(\.id))
        outgoing.removeAll { ids.contains($0.id) }
        giveBack(back.map(\.card.returned))
    }
}

extension ActionFailure {
    /// Someone wrote in the chat since and nothing went (not a run stopped partway).
    fileprivate var isWroteSince: Bool { wrote != nil && stopped == nil }
}

extension TypedCard {
    /// A typed card's one outgoing option (`typedRequestOf`).
    public static let send = "send"
}
