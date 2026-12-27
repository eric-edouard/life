import LifeWire
import Foundation
import Observation

/// A typed message, a draft edit or an answer to an existing request.
public enum ChatAnswer: Sendable, Equatable {
    case card(AnswerRequest)
    /// His hand edit of a draft, saved to its card. It sends nothing.
    case edit(DraftEditSubmission)
    /// Needs Life, even if the recipient network is down.
    case sendsNothing(AnswerRequest)
    case typed(OwnerComposedMessage)
}

/// How a Messaging answer ended. Out of reach restores words to the composer; never queued (D18).
public enum ChatAnswerEnd: Sendable, Equatable {
    case outOfReach
    case notAsked(String)
    case answered(ref: String, ActionState<ActionProof>)

    /// Life took the answer (it succeeded): a quick edit used, never offered again here.
    public var isTaken: Bool { if case .answered(_, .succeeded) = self { true } else { false } }

    /// Why a one-tap send didn't go, in Life's words; nil once it went.
    public var whyNotSent: String? {
        switch self {
        case .outOfReach: "Life or the chat’s app is out of reach"
        case .notAsked(let why): why
        case .answered(_, let state) where DraftDelivery(state) == .sent: nil
        case .answered(_, .failed(let failure, _)): failure.reason
        case .answered: "It wasn’t confirmed"
        }
    }
}

/// Hold later sends at 60% until the last bubble of the current send is confirmed; restore held sends on any stop.
@preconcurrency
@MainActor @Observable
public final class ChatSends {
    /// The one send (`MessagingStore.answerSend`): an answer, the draft's own network to check (nil: the page's), and
    /// who hears the typed or edited card's ref first.
    typealias AnswerSend =
        @MainActor (ChatAnswer, _ channel: String?, _ asked: @escaping @MainActor (String, String) -> Void) async
        -> ChatAnswerEnd
    public struct Outgoing: Identifiable, Equatable, Sendable {
        public let id: UUID
        public var card: OwnerComposedMessage
        public var ref: String?
        public var cardVersion: String?
        public var askedAt: Date?
        public var phase: Phase
    }
    public enum Phase: Equatable, Sendable {
        case held, going, sent
        case ended(ActionFailure)
    }
    /// His edit of one of his sent messages: its new words, drawn on that message's own bubble.
    public struct Edit: Equatable, Sendable {
        public let words: String
        public var isSent: Bool
    }
    /// A draft card he sent: the card as he saw it, its words (his edited ones, else the draft's), and the ref that
    /// sends (the same card, since his hand edits keep their id), standing in for its messages until every one is shown.
    public struct ActiveDraftSend: Equatable, Sendable {
        public let originalRef: String
        public var activeRef: String
        public let draft: ChatPage.DraftCard
        public let words: [String]
    }
    /// Confirmed sends are reloadable from Life; unfinished or uncertain work pins its composer.
    public var hasUnfinishedWork: Bool {
        outgoing.contains { $0.phase != .sent } || edits.values.contains { !$0.isSent } || !answeringDrafts.isEmpty
    }
    /// Pending and confirmed sends waiting for their own message IDs.
    public private(set) var outgoing: [Outgoing] = []
    /// How many he sent from here: a new one rises from the field, and nothing moves as one becomes its message.
    public private(set) var launched = 0
    /// Each draft card sending or sent, by its ref, until the page shows each of its messages.
    public private(set) var activeDrafts: [String: ActiveDraftSend] = [:]
    /// Edits waiting for the page to show their new words.
    public private(set) var edits: [MessageRef: Edit] = [:]
    /// His typed card a "wrote since" stopped: its words are back in the composer.
    public private(set) var blocked: Outgoing?
    /// Who wrote while he typed, for the banner over the composer.
    public private(set) var movedBy: String?
    /// Life's refusal of his last Send, shown inside the composer until dismissed or his next Send.
    public private(set) var refusal: String?
    /// Plain-language copy for a send refusal, stripping internal schema/wire errors.
    public struct RefusalCopy: Equatable, Sendable {
        public let title: String
        public let subtitle: String?
    }

    public func clearRefusal() { refusal = nil }
    public func clearMovedBy() { movedBy = nil }

    /// Translates raw server/wire refusal reasons into calm, second-person copy so internal contract errors never
    /// surface verbatim in the composer.
    public static func humanizeRefusal(_ raw: String, recipient: String?) -> RefusalCopy {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = trimmed.lowercased()
        let to = recipient.flatMap { $0.isEmpty ? nil : " to \($0)" } ?? ""
        if lower.contains("seenupto") {
            return RefusalCopy(
                title: "Couldn’t send\(to)",
                subtitle: "Chat wasn’t synced yet. Your text is kept.")
        }
        if lower.contains("changed since") || lower.contains("edited since") || lower.contains("card_moved") {
            return RefusalCopy(
                title: "Draft updated",
                subtitle: "Check the latest version before sending.")
        }
        if lower.contains("was deleted") {
            return RefusalCopy(title: "Message was deleted", subtitle: nil)
        }
        if lower.contains("no longer on the mac") || lower.contains("attach it again") {
            return RefusalCopy(
                title: "Attachment missing",
                subtitle: "Attach the file again to send.")
        }
        if trimmed.isEmpty || trimmed.contains("`") || lower.hasPrefix("not asked:") || lower.hasPrefix("not sent:")
            || lower.contains("his phone") || lower.contains("his own")
        {
            return RefusalCopy(
                title: "Couldn’t send\(to)",
                subtitle: "Your text is kept. Try again in a moment.")
        }
        return RefusalCopy(title: trimmed, subtitle: nil)
    }
    /// The draft cards a "wrote since" stopped while Life redrafts them.
    public private(set) var redrafting: Set<String> = []
    /// A typed card lapses 1 h after its ask (`onSilence: drop`).
    public static let lapse: TimeInterval = 3600
    /// The draft cards being answered: double taps are fenced per card.
    public private(set) var answeringDrafts: Set<String> = []
    /// His change to a draft on its way (a quick edit or "Change something…"), his words by the card's ref, until Life
    /// answers it; then the page's `revision` says where it stands.
    public private(set) var revising: [String: String] = [:]
    /// The `LifeThread` entry of the "Draft a reply" ask started on this page, until its draft lands, a newer message
    /// arrives or the pairing changes. Also its bubble's slot, which the draft then keeps (`slot(of:in:)`).
    public private(set) var draftAskID: UUID?
    /// The bubble that ask is drawn in: its own, or the one whose suggestion he picked.
    public private(set) var askSlot: String?
    /// The ask ended with no draft and nothing to pick: its bubble asks him what to write.
    public private(set) var isAskEmpty = false
    /// The asks this page is done with (landed, stopped, let go), though Life may still be ending them.
    public private(set) var endedAsks: Set<UUID> = []
    /// The bubble of each draft that landed in one already there, by its card: an ask's, or the draft it was redone from.
    private var slots: [String: String] = [:]
    /// The drafts Life was changing at the last read: the changed one comes as a new card, in the old one's bubble.
    private var changing: [String] = []
    /// The version of each draft whose words this page has shown: only another one sweeps in. Nil until its first read.
    private var written: [String: String]?
    /// He stopped the ask: a draft that lands all the same is there, never shown as new.
    private var isAskStopped = false
    /// The drafts that landed after his Stop: they call for nothing (no sweep, no pill).
    public private(set) var lateDrafts: Set<String> = []
    /// The version of each draft whose change he stopped: its old words stand, free to send.
    private var stoppedChanges: [String: String] = [:]
    private let answerSend: AnswerSend
    private let taps: DraftTaps
    private let now: @Sendable () -> Date
    private let newest: @MainActor (ChatRef) -> MessageRef?
    private var landedByCard: [String: Int] = [:]
    /// The Sends still rising from the field. Their message can come first: swapped in then, the bubble would jump.
    private var rising: Set<UUID> = []
    private let rise: @Sendable () async -> Void
    /// The rise of a bubble from the field (`Motion.turn`), all but its last unseen settling.
    private static let riseTime = Duration.milliseconds(650)
    /// A Send reached its place: the page can show the messages it held back (`standsIn(for:)`).
    @ObservationIgnored var rose: @MainActor () -> Void = {}
    private var shownTexts: [MessageRef: String] = [:]
    @ObservationIgnored public var giveBack: @MainActor ([ReturnedSend]) -> Void = { _ in }

    init(
        now: @escaping @Sendable () -> Date, newest: @escaping @MainActor (ChatRef) -> MessageRef?,
        taps: DraftTaps = .shared,
        rise: @escaping @Sendable () async -> Void = { try? await Task.sleep(for: riseTime) },
        answerSend: @escaping AnswerSend
    ) {
        self.rise = rise
        (self.now, self.newest, self.answerSend) = (now, newest, answerSend)
        self.taps = taps
    }

    // MARK: Life's drafts on this page

    /// He asked for a draft: its bubble is this ask's until its draft lands. `inPlace`: he said what the last ask should
    /// be about, so its bubble goes on.
    public func asked(_ id: UUID?, inPlace: Bool = false) {
        let kept = inPlace ? askSlot : nil
        endAsk()
        (draftAskID, askSlot, isAskStopped) = (id, id.map { kept ?? Self.slot(of: $0) }, false)
    }

    /// Its answer brought no draft and no suggestion.
    public func askEndedEmpty() { isAskEmpty = draftAskID != nil }

    /// Lets go of the ask: they wrote since, or he read why it failed. `isStopped`: his Stop.
    public func endAsk(isStopped: Bool = false) {
        guard let ask = draftAskID else { return }
        endedAsks.insert(ask)
        (draftAskID, askSlot, isAskEmpty, isAskStopped) = (nil, nil, false, isStopped)
    }

    /// A newer message came: a draft landing from here answers it, not the ask he stopped.
    public func newestChanged() { isAskStopped = false }

    /// The bubble a draft is drawn in, from the frame it lands: the draft it was redone from, the ask it answers, else its
    /// own.
    public func slot(of ref: String, in drafts: [ChatPage.DraftCard]) -> String {
        if let slot = slots[ref] { return slot }
        guard let draft = drafts.first(where: { $0.requestForOwner == ref }) else { return ref }
        return landingSlot(of: draft, in: drafts) ?? ref
    }
    public static func slot(of ask: UUID) -> String { "ask-\(ask)" }

    private func landingSlot(of draft: ChatPage.DraftCard, in drafts: [ChatPage.DraftCard]) -> String? {
        if let old = changed(into: draft, in: drafts) { return slots[old] ?? old }
        guard let askSlot else { return nil }
        let landing = drafts.first { isNew($0) && changed(into: $0, in: drafts) == nil }
        return landing?.requestForOwner == draft.requestForOwner ? askSlot : nil
    }

    /// The draft that left as this one, never seen before, came: Life's change withdraws the card and asks a new one.
    private func changed(into draft: ChatPage.DraftCard, in drafts: [ChatPage.DraftCard]) -> String? {
        guard let written, written[draft.requestForOwner] == nil else { return nil }
        return changing.first { old in !drafts.contains { $0.requestForOwner == old } }
    }

    /// The page's drafts, as each read gives them: the first read's were there before he looked; one landing in a bubble
    /// already there keeps it; one landing after his Stop counts as shown.
    public func reads(_ drafts: [ChatPage.DraftCard]) {
        defer {
            changing = drafts.filter { $0.isRedrafting || $0.revision?.state == .redoing }.map(\.requestForOwner)
        }
        guard written != nil else {
            written = Dictionary(
                drafts.map { ($0.requestForOwner, $0.cardVersion) }, uniquingKeysWith: { _, last in last })
            return
        }
        for draft in drafts where isUnseen(draft) {
            let (ref, old) = (draft.requestForOwner, changed(into: draft, in: drafts))
            if let slot = landingSlot(of: draft, in: drafts) {
                slots[ref] = slot
                if askSlot == slot { endAsk() }
            }
            let isChangeStopped = stoppedChanges.removeValue(forKey: old ?? ref) != nil
            guard isAskStopped || isChangeStopped else { continue }
            if !isChangeStopped { isAskStopped = false }
            written?[ref] = draft.cardVersion
            lateDrafts.insert(ref)
        }
    }

    private func isUnseen(_ draft: ChatPage.DraftCard) -> Bool {
        written.map { $0[draft.requestForOwner] != draft.cardVersion } ?? false
    }

    /// Whether Life wrote this version since the page was read: its words are still to come in. Never his own, nor one
    /// he stopped.
    public func isNew(_ draft: ChatPage.DraftCard) -> Bool {
        guard isUnseen(draft), draft.handEditedAt == nil, !isAskStopped else { return false }
        if stoppedChanges[draft.requestForOwner] != nil { return false }
        return written?[draft.requestForOwner] != nil || !changing.contains { stoppedChanges[$0] != nil }
    }

    /// Takes the one sweep of this version: true the first time it is drawn, never on a reopen or a scroll back.
    public func takesSweep(_ draft: ChatPage.DraftCard, in drafts: [ChatPage.DraftCard]) -> Bool {
        guard isNew(draft) else { return false }
        if let slot = landingSlot(of: draft, in: drafts) {
            slots[draft.requestForOwner] = slot
            if askSlot == slot { endAsk() }
        }
        written?[draft.requestForOwner] = draft.cardVersion
        return true
    }

    /// Stop while Life changes a draft: what it was stands. The change itself may still land.
    public func stopChange(of ref: String, cardVersion: String) {
        stoppedChanges[ref] = cardVersion
        redrafting.remove(ref)
    }

    public func isChangeStopped(of ref: String, cardVersion: String) -> Bool { stoppedChanges[ref] == cardVersion }

    /// Row-local draft activity in this chat for `card` (and optional `originalRef` across replacement chains),
    /// honoring Stop so one busy check serves collapse, Show less, and quiet dismissal consistently.
    public struct DraftActivity: Equatable, Sendable {
        public let isAnswering: Bool
        public let isRedrafting: Bool
        public let isRevising: Bool
    }

    public func draftActivity(
        for card: RequestForOwner,
        originalRef: String? = nil,
        fallbackSentChange: String? = nil
    ) -> DraftActivity {
        let hasOther = originalRef != nil && originalRef != card.ref
        let isAnswering =
            answeringDrafts.contains(card.ref)
            || (hasOther && originalRef.map(answeringDrafts.contains) == true)
        let isRevising =
            revising[card.ref] != nil
            || (hasOther && originalRef.flatMap { revising[$0] } != nil)
        let sentChange = revising[card.ref] ?? fallbackSentChange
        let isRedrafting: Bool =
            !isChangeStopped(of: card.ref, cardVersion: card.cardVersion)
            && (card.wroteSince != nil
                || card.change(sent: sentChange)?.state == .redoing
                || redrafting.contains(card.ref)
                || (hasOther && originalRef.map(redrafting.contains) == true))
        return DraftActivity(isAnswering: isAnswering, isRedrafting: isRedrafting, isRevising: isRevising)
    }

    private var isGoing: Bool { outgoing.contains { $0.phase == .going } }

    /// Submit now or hold behind the active send. For an unchanged blocked draft, check for new messages since the block.
    public func send(_ card: OwnerComposedMessage, id: UUID = UUID()) async {
        (refusal, movedBy) = (nil, nil)
        if let message = card.editedMessage { await edit(message, card); return }
        var one = Outgoing(id: id, card: card, phase: .held)
        if let blocked, blocked.card.draft == card.draft { (one.ref, one.askedAt) = (blocked.ref, blocked.askedAt) }
        blocked = nil
        outgoing.append(one)
        launched += 1
        rising.insert(one.id)
        Task { [weak self, rise] in
            await rise()
            guard let self else { return }
            rising.remove(one.id)
            dropShown()
            rose()
        }
        guard !isGoing else { return }
        await go(one.id)
    }

    /// Retry only on his tap, using the remainder after a partial send.
    public func tryAgain(_ id: UUID) async {
        guard let one = outgoing.first(where: { $0.id == id }), case .ended(let failure) = one.phase,
            failure.canTryAgain, !isGoing
        else { return }
        await go(id, after: failure)
    }

    /// Fence double taps per card. An outgoing answer
    /// keeps `shown`, the card as he saw it, standing in for its messages (`activeDrafts[ref]`) from his tap until
    /// they land.
    /// The draft a send stands in for as his sent bubbles (`answerDraft`'s `shown`): only from the chat page itself. Sent
    /// from the card or matter page, no stand-in is kept for a chat page that isn't open (it would go stale at its foot).
    nonisolated public static func standIn(_ draft: ChatPage.DraftCard?, isOnChatPage: Bool) -> ChatPage.DraftCard? {
        isOnChatPage ? draft : nil
    }

    public func answerDraft(
        _ answer: ChatAnswer, ref: String, shown: ChatPage.DraftCard? = nil, channel: String? = nil,
        isHandEdited: Bool = false
    ) async -> ChatAnswerEnd {
        guard !answeringDrafts.contains(ref) else { return .answered(ref: ref, .anotherAnswerRunning) }
        answeringDrafts.insert(ref)
        defer { answeringDrafts.remove(ref) }
        (refusal, movedBy) = (nil, nil)
        redrafting.remove(ref)
        // Only words stand in as his sent bubbles; a file or a reaction stays its draft, which says where its send stands.
        if case .card = answer, let shown, let draft = shown.draft, draft.isWordsOnly {
            activeDrafts[ref] = ActiveDraftSend(
                originalRef: ref, activeRef: ref, draft: shown, words: draft.bubbleWords)
        }
        if case .card(let request) = answer {
            taps.tap(request.options.first ?? OwnerComposedMessage.send, on: ref, cardVersion: request.cardVersion)
        } else {
            taps.forget(ref)
        }
        let end = await answerSend(answer, channel ?? shown?.draft?.channel) { [weak self] newRef, _ in
            self?.activeDrafts[ref]?.activeRef = newRef
        }
        switch end {
        case let .answered(sentRef, state):
            if activeDrafts[ref] != nil {
                activeDrafts[ref]?.activeRef = sentRef
                // One that may have gone stays as he sent it: he looks in its app, never sends it again.
                if ![.sent, .mayHaveGone].contains(DraftDelivery(state)) { activeDrafts[ref] = nil }
            }
            // His own words are never redrafted: they stand with the reason and Try again.
            if case .failed(let failure, _) = state, failure.isWroteSince, !isHandEdited {
                movedBy = failure.wrote?.by
                redrafting.insert(ref)
            }
            dropShown()
        case .notAsked(let why):
            (activeDrafts[ref], refusal) = (nil, why)
            taps.forget(ref)
        case .outOfReach:
            activeDrafts[ref] = nil
            taps.forget(ref)
        }
        return end
    }

    /// His change to one of the page's drafts, a quick edit's words or what he typed under "Change something…": the
    /// card's own `revise` (`answer_request_for_owner`), never Ask Life. It sends nothing, so it needs Life alone.
    /// `cardVersion`, the card he saw: Life refuses a change to words edited since (`card_moved`), said as `refusal`.
    public func reviseDraft(_ ref: String, words: String, cardVersion: String?) async -> ChatAnswerEnd {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return .notAsked("Say what to change.") }
        guard !answeringDrafts.contains(ref) else { return .answered(ref: ref, .anotherAnswerRunning) }
        revising[ref] = words
        stoppedChanges[ref] = nil
        defer { revising[ref] = nil }
        let end = await answerDraft(.sendsNothing(.revising(ref, words, cardVersion: cardVersion)), ref: ref)
        if case .answered(_, .failed(let failure, _)) = end { refusal = failure.reason }
        return end
    }

    /// His "Change something…" sent from the chat's composer: its words revise the card; nil for a hand edit (Send's).
    public func change(_ submission: DraftEditSubmission) async -> ChatAnswerEnd? {
        guard case .byWords = submission.edit.kind else { return nil }
        return await reviseDraft(
            submission.edit.ref, words: submission.words.first ?? "", cardVersion: submission.edit.cardVersion)
    }

    /// Life wrote new words for the cards the page shows: their redraft is over. A draft he sent stands in until its
    /// messages land, whatever the page's draft became.
    public func redrafted(_ shown: [ChatPage.DraftCard] = []) {
        let still = redrafting.filter { ref in shown.contains { $0.requestForOwner == ref && $0.isRedrafting } }
        if still.isEmpty, !redrafting.isEmpty { movedBy = nil }
        redrafting = still
    }

    /// Whether a send of `ref` is under way or just went from this page or another (it stands in for its messages).
    public func activeDraft(_ ref: String) -> ActiveDraftSend? {
        activeDrafts[ref] ?? activeDrafts.values.first { $0.activeRef == ref }
    }

    /// Reach went away (Life, or the chat's network), or he left the page: every held Send back to the composer, and a
    /// sent draft whose answer ended no longer stands in (the page shows its messages as they land).
    public func stopHolding() {
        activeDrafts = activeDrafts.filter { answeringDrafts.contains($0.key) }
        let held = outgoing.filter { $0.phase == .held }
        guard !held.isEmpty else { return }
        outgoing.removeAll { $0.phase == .held }
        giveBack(held.map(\.card.returned))
    }

    /// A file can arrive before its caption. Only file-only sends count that as their bubble.
    func shown(messages: [ChatMessage]) {
        guard !outgoing.isEmpty || !activeDrafts.isEmpty else { return }
        let filesOnly = Set(outgoing.compactMap { $0.card.words == [""] ? $0.ref : nil })
        var counts: [String: Int] = [:]
        for message in messages {
            guard let ref = message.sentByCard else { continue }
            if message.hasWords || (filesOnly.contains(ref) && !message.files.isEmpty) { counts[ref, default: 0] += 1 }
        }
        shown(byCards: counts)
    }

    func shown(byCards counts: [String: Int]) {
        landedByCard = counts
        dropShown()
    }
    /// How many of `ref`'s messages the page shows: its first ones, which no longer stand in at the foot.
    public func landed(_ ref: String?) -> Int { isRising(ref) ? 0 : arrived(ref) }
    /// How many of `ref`'s messages came, drawn or still held back by its rise: each one went.
    public func arrived(_ ref: String?) -> Int { ref.flatMap { landedByCard[$0] } ?? 0 }
    /// Whether the bubble rising from the field is this message, not drawn a second time.
    func standsIn(for message: ChatMessage) -> Bool { isRising(message.sentByCard) }
    private func isRising(_ ref: String?) -> Bool {
        guard let ref, !rising.isEmpty else { return false }
        return outgoing.contains { one in
            guard one.ref == ref, rising.contains(one.id) else { return false }
            if case .ended = one.phase { return false }
            return true
        }
    }
    /// The Sends drawn at the foot: not one whose every message shows while Life still confirms it.
    public var standing: [Outgoing] {
        outgoing.filter { $0.phase != .going || landed($0.ref) < $0.card.words.count }
    }
    public func shown(texts: [MessageRef: String]) {
        shownTexts = texts
        dropShown()
    }

    private func dropShown() {
        // `landed` reads `outgoing`: never from inside its own removal.
        outgoing = outgoing.filter { $0.phase != .sent || landed($0.ref) < $0.card.words.count }
        edits = edits.filter { !($0.value.isSent && shownTexts[$0.key] == $0.value.words) }
        activeDrafts = activeDrafts.filter { landed($0.value.activeRef) < $0.value.words.count }
    }
    private func edit(_ message: MessageRef, _ card: OwnerComposedMessage) async {
        edits[message] = Edit(words: card.words.first ?? "", isSent: false)
        let end = await answerSend(.typed(card), nil) { _, _ in /* his typed card: its ref is the send's own */ }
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
                AnswerRequest(ref: ref, options: [OwnerComposedMessage.send], cardVersion: outgoing[at].cardVersion)
                    .retried(after: failure.map { .failed($0, steps: []) } ?? .idle))
        } else {
            // Never asked, or past its lapse: the same words asked anew, seen up to the newest now (§5.1 "Outcomes").
            if outgoing[at].ref != nil {
                outgoing[at].card.seenUpTo = newest(outgoing[at].card.chat) ?? outgoing[at].card.seenUpTo
            }
            answer = .typed(outgoing[at].card)
        }
        let end = await answerSend(answer, nil) { [weak self, now] ref, cardVersion in
            guard let self, let at = outgoing.firstIndex(where: { $0.id == id }) else { return }
            (outgoing[at].ref, outgoing[at].cardVersion, outgoing[at].askedAt) = (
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
                // An unconfirmed send releases held messages back to the composer.
                let failure =
                    if case .failed(let failure, _) = state { failure } else {
                        ActionFailure(reason: "It wasn’t confirmed", retry: .no, mayHaveHappened: true)
                    }
                outgoing[at].phase = .ended(failure)
                rose()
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

extension OwnerComposedMessage {
    /// The outgoing option on an owner-composed request.
    public static let send = "send"
}
