import Foundation
import LifeWire
import Observation

/// Hold later sends at 60% until the last bubble of the current send is confirmed; restore held sends on any stop.
/// Pure settlement, delivery, lapse, and draft-slot rules live in `ChatSendRules` and `ChatDraftTracker`.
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
        /// His tap on Send, or on Try again: when its date line says it goes.
        public var sentAt: Date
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
        /// How it stands in for its messages, never how it ended (`DraftDelivery`). Only `ChatSends` moves it on:
        /// `answerDraft` and `settle` say when.
        public enum Stage: Sendable {
            /// From his tap: messages of it are still to show, or Life still answers it.
            case going
            /// Every message shows: its row says so for a beat.
            case landed
            /// Nothing came after it: how far it went stands in its row's room, and the line over it and the status of
            /// the message before it wait. Nothing moves for a send done, only as something new moves the chat anyway
            /// (the owner, 31 Dec 2026).
            case rested
        }
        public let originalRef: String
        public var activeRef: String
        public let draft: ChatPage.DraftCard
        public let words: [String]
        public let sentAt: Date
        public fileprivate(set) var stage = Stage.going
    }

    /// Row-local draft activity in this chat for `card` (and optional `originalRef` across replacement chains),
    /// honoring Stop so one busy check serves collapse, Show less, and quiet dismissal consistently.
    public struct DraftActivity: Equatable, Sendable {
        public let isAnswering: Bool
        public let isRedrafting: Bool
        public let isRevising: Bool
    }

    public typealias RefusalCopy = ChatSendRules.RefusalCopy
    /// A typed card lapses 1 h after its ask (`onSilence: drop`).
    public static let lapse: TimeInterval = ChatSendRules.lapse

    public static func humanizeRefusal(_ raw: String, recipient: String?) -> RefusalCopy {
        ChatSendRules.humanizeRefusal(raw, recipient: recipient)
    }

    /// Confirmed sends are reloadable from Life; unfinished or uncertain work pins its composer.
    public var hasUnfinishedWork: Bool {
        outgoing.contains { $0.phase != .sent } || edits.values.contains { !$0.isSent } || !answeringDrafts.isEmpty
    }
    /// Pending and confirmed sends waiting for their own message IDs.
    public private(set) var outgoing: [Outgoing] = []
    /// How many he sent from here: a new one rises from the field, and nothing moves as one becomes its message.
    public private(set) var launched = 0

    /// The drafts each message of his takes the place of, by the message's id (`takesPlace(of:)`).
    private struct InPlace {
        let drafts: Set<String>
        /// His words, one per message, as the draft's card shows them in its place.
        let words: [String]
        /// Nothing went: they are back until he tries again.
        private(set) var isBack = false
        /// When Life answered that it went, or may have.
        private(set) var answered: Date?
        /// The chat's own list says what is open from here; Life's thread and the draft's card wait for the thread's read.
        var isReadOnPage = false

        mutating func goes() { (isBack, answered, isReadOnPage) = (false, nil, false) }
        mutating func went(at now: Date) { (isBack, answered) = (false, now) }
        mutating func didNotGo() { (isBack, answered) = (true, nil) }
    }

    private var inPlaceOf: [UUID: InPlace] = [:] {
        didSet { replacedChanged() }
    }
    /// The drafts a message of his took the place of, by ref, with his words: until Life's thread has read how they ended.
    var replaced: [String: [String]] {
        inPlaceOf.values.reduce(into: [:]) { all, one in
            if !one.isBack { for ref in one.drafts { all[ref] = one.words } }
        }
    }
    @ObservationIgnored var replacedChanged: @MainActor () -> Void = {}
    /// Every draft he sent that stands at the foot, by the ref he sent it from, whatever its stage.
    private var standIns: [String: ActiveDraftSend] = [:]
    /// Each draft card sending or sent, by its ref, until the page shows each of its messages.
    public var activeDrafts: [String: ActiveDraftSend] { standIns.filter { $0.value.stage != .rested } }
    /// The one at rest, if any.
    public var rested: ActiveDraftSend? { standIns.values.first { $0.stage == .rested } }
    /// Edits waiting for the page to show their new words.
    public private(set) var edits: [MessageRef: Edit] = [:]
    /// Life's refusal of his last Send, shown inside the composer until dismissed or his next Send.
    public private(set) var refusal: String?
    /// The draft cards being answered: double taps are fenced per card.
    public private(set) var answeringDrafts: Set<String> = []
    /// His change to a draft on its way (a quick edit or "Change something…"), his words by the card's ref, until Life
    /// answers it; then the page's `revision` says where it stands.
    public private(set) var revising: [String: String] = [:]
    /// Pure value tracker for draft slots, sweeps, and stopped revisions.
    private var draftTracker = ChatDraftTracker()

    public var draftAskID: UUID? { draftTracker.draftAskID }
    public var askSlot: String? { draftTracker.askSlot }
    public var isAskEmpty: Bool { draftTracker.isAskEmpty }
    public var endedAsks: Set<UUID> { draftTracker.endedAsks }
    public var lateDrafts: Set<String> { draftTracker.lateDrafts }

    private let answerSend: AnswerSend
    private let taps: DraftTaps
    private let now: @Sendable () -> Date
    private let newest: @MainActor (ChatRef) -> MessageRef?
    private var landedByCard: [String: Int] = [:]
    /// The uploads of theirs the page shows: files can land in any order.
    private var landedFiles: [String: [String]] = [:]
    /// The upload each file of his came from, by its token on the page: its picture is already on the phone.
    @ObservationIgnored private var uploads: [String: String] = [:]
    /// The cards whose bubbles stood at the foot here (`stoodIn(for:)`).
    @ObservationIgnored private var stood: Set<String> = []
    /// The Sends still rising from the field. Their message can come first: swapped in then, the bubble would jump.
    private var rising: Set<UUID> = []
    private let rise: @Sendable () async -> Void
    private let rest: @Sendable () async -> Void
    /// Long enough to see Send's tick before the row goes.
    private static let restTime = Duration.milliseconds(700)
    /// The drafts sent from here whose every message shows: the date line over their first opens as the rest ends, once.
    public private(set) var settledDrafts: Set<String> = []
    /// The card that sent the page's last message.
    @ObservationIgnored private var newestCard: String?
    /// The rise of a bubble from the field (`Motion.turn`), all but its last unseen settling.
    private static let riseTime = Duration.milliseconds(650)
    /// A Send reached its place: the page can show the messages it held back (`standsIn(for:)`).
    @ObservationIgnored var rose: @MainActor () -> Void = {}
    private var shownTexts: [MessageRef: String] = [:]
    @ObservationIgnored public var giveBack: @MainActor ([ReturnedSend]) -> Void = { _ in }

    init(
        now: @escaping @Sendable () -> Date, newest: @escaping @MainActor (ChatRef) -> MessageRef?,
        taps: DraftTaps = .shared,
        rise: @escaping @Sendable () async -> Void = {
            do { try await Task.sleep(for: riseTime) } catch { return }
        },
        rest: @escaping @Sendable () async -> Void = {
            do { try await Task.sleep(for: restTime) } catch { return }
        },
        answerSend: @escaping AnswerSend
    ) {
        (self.rise, self.rest) = (rise, rest)
        (self.now, self.newest, self.answerSend) = (now, newest, answerSend)
        self.taps = taps
    }

    public func clearRefusal() { refusal = nil }

    // MARK: Life's drafts on this page

    public func asked(_ id: UUID?, inPlace: Bool = false) { draftTracker.asked(id, inPlace: inPlace) }
    public func askEndedEmpty() { draftTracker.askEndedEmpty() }
    public func endAsk(isStopped: Bool = false) { draftTracker.endAsk(isStopped: isStopped) }
    public func newestChanged() { draftTracker.newestChanged() }
    public func slot(of ref: String, in drafts: [ChatPage.DraftCard]) -> String {
        draftTracker.slot(of: ref, in: drafts)
    }
    public static func slot(of ask: UUID) -> String { ChatDraftTracker.slot(of: ask) }
    public func reads(_ drafts: [ChatPage.DraftCard]) { draftTracker.reads(drafts) }
    public func isNew(_ draft: ChatPage.DraftCard) -> Bool { draftTracker.isNew(draft) }
    public func takesSweep(_ draft: ChatPage.DraftCard, in drafts: [ChatPage.DraftCard]) -> Bool {
        draftTracker.takesSweep(draft, in: drafts)
    }
    public func stopChange(of ref: String, cardVersion: String) {
        draftTracker.stopChange(of: ref, cardVersion: cardVersion)
    }
    public func isChangeStopped(of ref: String, cardVersion: String) -> Bool {
        draftTracker.isChangeStopped(of: ref, cardVersion: cardVersion)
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
            && card.change(sent: sentChange)?.state == .redoing
        return DraftActivity(isAnswering: isAnswering, isRedrafting: isRedrafting, isRevising: isRevising)
    }

    /// Whether a Send is on its way: a failed one's Try again waits for it.
    public var isGoing: Bool { outgoing.contains { $0.phase == .going } }

    /// Whether a message of his took the place of draft `ref`: from his tap until a read of the page begun after Life
    /// answered it, whose list is then the truth. It shows again at once when nothing went.
    public func takesPlace(of ref: String) -> Bool {
        inPlaceOf.values.contains { !$0.isBack && !$0.isReadOnPage && $0.drafts.contains(ref) }
    }

    /// A read of the page asked at `asked` landed: it lists what his answered messages left open.
    func readPage(asked: Date) {
        for (id, one) in inPlaceOf where !one.isReadOnPage && one.answered.map({ $0 < asked }) == true {
            inPlaceOf[id]?.isReadOnPage = true
        }
    }

    /// A read of Life's thread asked at `asked` landed: with the page's own, every place knows how the draft ended.
    func readThread(asked: Date) {
        guard inPlaceOf.values.contains(where: \.isReadOnPage) else { return }
        inPlaceOf = inPlaceOf.filter { !($0.value.isReadOnPage && $0.value.answered.map { $0 < asked } == true) }
    }

    // MARK: The room of the draft he sent his own over

    /// His message took a draft's place here: the foot keeps that draft's room, so nothing over it moves, until something
    /// new moves the chat or he leaves (`endDraftRoom`).
    public private(set) var keepsDraftRoom = false
    /// Which room is kept: another with each message of his that takes a draft's place.
    public private(set) var draftRoom = 0
    /// How many were given back.
    public private(set) var draftRoomsEnded = 0
    @ObservationIgnored private var newestShown: MessageRef?
    @ObservationIgnored private var roomSince: MessageRef?
    /// The messages that said how far they went while the room is kept: their lines fade and keep their place.
    @ObservationIgnored private var captions: Set<MessageRef> = []

    private func takesDraftRoom() {
        (keepsDraftRoom, roomSince) = (true, newestShown)
        draftRoom += 1
    }
    public func endDraftRoom() {
        guard keepsDraftRoom else { return }
        keepsDraftRoom = false
        draftRoomsEnded += 1
    }
    /// Whether the line under this message of his, no longer the last, keeps its place.
    public func keepsCaption(of message: MessageRef) -> Bool { keepsDraftRoom && captions.contains(message) }

    /// Submit now or hold behind the active send. `drafts`: the ones it takes the place of, by ref.
    public func send(_ card: OwnerComposedMessage, over drafts: Set<String> = [], id: UUID = UUID()) async {
        refusal = nil
        if let message = card.editedMessage { await edit(message, card); return }
        if !drafts.isEmpty {
            inPlaceOf[id] = InPlace(drafts: drafts, words: card.shownWords)
            takesDraftRoom()
        }
        outgoing.append(Outgoing(id: id, card: card, sentAt: now(), phase: .held))
        launched += 1
        rising.insert(id)
        Task { [weak self, rise] in
            await rise()
            guard let self else { return }
            rising.remove(id)
            dropShown()
            rose()
        }
        guard !isGoing else { return }
        await go(id)
    }

    /// Retry only on his tap, using the remainder after a partial send.
    public func tryAgain(_ id: UUID, over drafts: Set<String> = []) async {
        guard let one = outgoing.first(where: { $0.id == id }), case .ended(let failure) = one.phase,
            failure.canTryAgain, !isGoing
        else { return }
        if !drafts.isEmpty {
            inPlaceOf[id] = InPlace(drafts: drafts, words: one.card.shownWords)
            takesDraftRoom()
        }
        // Some went: from here it is the rest alone, on its own card, whatever becomes of this try.
        if let stopped = failure.stopped, let remainder = stopped.remainder,
            let at = outgoing.firstIndex(where: { $0.id == id })
        {
            outgoing[at].card = one.card.remainder(after: stopped.sent)
            (outgoing[at].ref, outgoing[at].cardVersion) = (remainder, stopped.remainderCardVersion)
            outgoing[at].askedAt = now()
        }
        if let at = outgoing.firstIndex(where: { $0.id == id }) { outgoing[at].sentAt = now() }
        await go(id)
    }

    /// His Delete of a Send that did not go: only this phone still held it. One that may have gone stays.
    public func delete(_ id: UUID) {
        outgoing.removeAll { one in
            if case .ended(let failure) = one.phase { one.id == id && !failure.mayHaveHappened } else { false }
        }
        if inPlaceOf[id]?.isBack == true { inPlaceOf[id] = nil }
    }

    /// The draft a send stands in for as his sent bubbles (`answerDraft`'s `shown`): only from the chat page itself. Sent
    /// from the card or matter page, no stand-in is kept for a chat page that isn't open (it would go stale at its foot).
    nonisolated public static func standIn(_ draft: ChatPage.DraftCard?, isOnChatPage: Bool) -> ChatPage.DraftCard? {
        isOnChatPage ? draft : nil
    }

    public func answerDraft(
        _ answer: ChatAnswer, ref: String, shown: ChatPage.DraftCard? = nil, channel: String? = nil
    ) async -> ChatAnswerEnd {
        guard !answeringDrafts.contains(ref) else { return .answered(ref: ref, .anotherAnswerRunning) }
        answeringDrafts.insert(ref)
        defer { answeringDrafts.remove(ref) }
        refusal = nil
        // Only words stand in as his sent bubbles; a file or a reaction stays its draft, which says where its send stands.
        if case .card = answer, let shown, let draft = shown.draft, draft.isWordsOnly {
            endRest()
            standIns[ref] = ActiveDraftSend(
                originalRef: ref, activeRef: ref, draft: shown, words: draft.bubbleWords, sentAt: now())
        }
        if case .card(let request) = answer {
            taps.tap(request.options.first ?? OwnerComposedMessage.send, on: ref, cardVersion: request.cardVersion)
        } else {
            taps.forget(ref)
        }
        let end = await answerSend(answer, channel ?? shown?.draft?.channel) { [weak self] newRef, _ in
            guard let self, activeDrafts[ref] != nil else { return }
            standIns[ref]?.activeRef = newRef
        }
        answeringDrafts.remove(ref)
        switch end {
        case let .answered(sentRef, state):
            if activeDrafts[ref] != nil {
                standIns[ref]?.activeRef = sentRef
                // One that may have gone stays as he sent it: he looks in its app, never sends it again.
                let delivery = DraftDelivery(state)
                if delivery != .sent && !delivery.isMayHaveGone { letGo(ref) }
            }
            dropShown()
        case .notAsked(let why):
            letGo(ref)
            refusal = why
            taps.forget(ref)
        case .outOfReach:
            letGo(ref)
            taps.forget(ref)
        }
        return end
    }

    /// It did not go: nothing stands in for it. One at rest went, whatever becomes of another answer to its card.
    private func letGo(_ ref: String) { if activeDrafts[ref] != nil { standIns[ref] = nil } }

    /// His change to one of the page's drafts, a quick edit's words or what he typed under "Change something…": the
    /// card's own `revise` (`answer_request_for_owner`), never Ask Life. It sends nothing, so it needs Life alone.
    /// `cardVersion`, the card he saw: Life refuses a change to words edited since (`card_moved`), said as `refusal`.
    public func reviseDraft(_ ref: String, words: String, cardVersion: String?) async -> ChatAnswerEnd {
        let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return .notAsked("Say what to change.") }
        guard !answeringDrafts.contains(ref) else { return .answered(ref: ref, .anotherAnswerRunning) }
        revising[ref] = words
        draftTracker.clearStoppedChange(of: ref)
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

    /// Whether a send of `ref` is under way or just went from this page or another (it stands in for its messages).
    public func activeDraft(_ ref: String) -> ActiveDraftSend? {
        activeDrafts[ref] ?? activeDrafts.values.first { $0.activeRef == ref }
    }

    /// Reach went away (Life, or the chat's network), or he left the page: every held Send back to the composer, and a
    /// sent draft whose answer ended no longer stands in (the page shows its messages as they land).
    public func stopHolding() {
        standIns = standIns.filter { $0.value.stage == .rested || answeringDrafts.contains($0.key) }
        returnHeld()
    }

    /// Every held Send back to the composer: the one before it did not go. A draft's own bubbles are none of its business.
    private func returnHeld() {
        let held = outgoing.filter { $0.phase == .held }
        guard !held.isEmpty else { return }
        outgoing.removeAll { $0.phase == .held }
        for one in held { inPlaceOf[one.id] = nil }
        giveBack(held.map(\.card.returned))
    }

    /// A file can arrive before its caption. Only file-only sends count that as their bubble.
    func shown(messages: [ChatMessage]) {
        newestShown = messages.last?.id
        if keepsDraftRoom, let last = messages.last, !last.fromMe, last.id != roomSince { endDraftRoom() }
        guard !outgoing.isEmpty || !standIns.isEmpty else { return }
        let matched = ChatSendRules.matchLanded(messages: messages, outgoing: outgoing)
        for (token, upload) in matched.uploads { uploads[token] = upload }
        newestCard = messages.last?.sentByCard
        if let rested, newestCard != rested.activeRef { endRest() }
        shown(byCards: matched.counts, files: matched.files)
    }

    /// Something new stands under what he sent, or he left: its row's room goes, its line opens.
    public func endRest() {
        if let rested { standIns[rested.originalRef] = nil }
    }

    func shown(byCards counts: [String: Int], files: [String: [String]] = [:]) {
        (landedByCard, landedFiles) = (counts, files)
        dropShown()
    }

    /// The messages of `one` the page does not show yet: they stand in at the foot.
    public func left(of one: Outgoing) -> [OwnerComposedMessage.Part] {
        guard let ref = one.ref, !isRising(ref) else { return one.card.parts }
        return ChatSendRules.remainingParts(
            of: one.card, landedWords: landedByCard[ref] ?? 0, landedFiles: landedFiles[ref] ?? [])
    }

    /// The upload a file of his came from, by its token on the page.
    public func upload(of token: String) -> String? { uploads[token] }
    /// How many of `ref`'s messages the page shows: its first ones, which no longer stand in at the foot.
    public func landed(_ ref: String?) -> Int { isRising(ref) ? 0 : arrived(ref) }
    /// How many of `ref`'s messages came, drawn or still held back by its rise: each one went.
    public func arrived(_ ref: String?) -> Int { ref.flatMap { landedByCard[$0] } ?? 0 }
    /// Whether the bubble rising from the field is this message, not drawn a second time.
    func standsIn(for message: ChatMessage) -> Bool { isRising(message.sentByCard) }
    /// Whether his typed bubble stood here for this message, its date line over it: the message takes their place at once.
    public func stoodIn(for message: ChatMessage) -> Bool { message.sentByCard.map(stood.contains) ?? false }
    /// Whether the draft that sent this message still stands: its date line waits for the row to close, so nothing moves
    /// from his tap to the last message (the owner, 30 Dec 2026), nor after it (`rested`).
    public func holdsLine(over message: ChatMessage) -> Bool {
        message.sentByCard.map(isStanding) ?? false
    }
    private func isStanding(_ ref: String) -> Bool {
        standIns.values.contains { $0.activeRef == ref }
    }
    /// Whether every message of this sent draft shows: only its row is left.
    public func isAllLanded(_ sent: ActiveDraftSend) -> Bool { landed(sent.activeRef) >= sent.words.count }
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
        outgoing.filter { $0.phase != .going || !left(of: $0).isEmpty }
    }
    /// The message that says how far it went: the chat's last, unless what he types still stands under it. A set of
    /// messages says so once, under its last (the owner, 29 Dec 2026), also as the rest of one that stopped goes. While
    /// a draft goes, the one before it keeps its own: gone, it would move the chat.
    public func captioned(in shown: some BidirectionalCollection<ChatMessage>) -> MessageRef? {
        guard standing.isEmpty, let last = shown.last(where: { !holdsLine(over: $0) }) else { return nil }
        let isStopped = last.sentByCard.map { ref in activeDrafts.values.contains { $0.draft.remainderOf == ref } }
        guard isStopped != true else { return nil }
        if !keepsDraftRoom { captions = [] }
        captions.insert(last.id)
        return last.id
    }
    /// When the Send standing before `id` went (nil: before what follows them all); one that failed never comes between.
    public func sentBefore(_ id: UUID?) -> Date? {
        standing.prefix { $0.id != id }.last { one in
            guard case .ended(let failure) = one.phase else { return true }
            return DraftDelivery(.failed(failure, steps: [])).isMayHaveGone
        }?.sentAt
    }
    public func shown(texts: [MessageRef: String]) {
        shownTexts = texts
        dropShown()
    }

    private func dropShown() {
        stood.formUnion(outgoing.compactMap(\.ref))
        // `landed` reads `outgoing`: never from inside its own removal. One Life could not confirm went once all shows.
        outgoing = outgoing.filter { one in
            !ChatSendRules.isComplete(one.phase) || !left(of: one).isEmpty
        }
        edits = edits.filter { !($0.value.isSent && shownTexts[$0.key] == $0.value.words) }
        for (ref, sent) in standIns where sent.stage == .going && isAllLanded(sent) && !answeringDrafts.contains(ref) {
            settle(ref)
        }
    }

    /// Every message of `ref` shows and Life confirmed it: its row says so for a beat, then rests.
    private func settle(_ ref: String) {
        standIns[ref]?.stage = .landed
        Task { [weak self, rest] in
            await rest()
            guard let self, let sent = standIns[ref], sent.stage == .landed else { return }
            // One of its messages went from the page meanwhile: it stands in for that one again.
            guard isAllLanded(sent) else { standIns[ref]?.stage = .going; return }
            settledDrafts.insert(sent.activeRef)
            if newestCard == sent.activeRef { standIns[ref]?.stage = .rested } else { standIns[ref] = nil }
        }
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

    private func go(_ id: UUID) async {
        guard let at = outgoing.firstIndex(where: { $0.id == id }) else { return }
        outgoing[at].phase = .going
        inPlaceOf[id]?.goes()
        let answer: ChatAnswer
        if let ref = outgoing[at].ref, !ChatSendRules.isLapsed(askedAt: outgoing[at].askedAt, now: now()) {
            answer = .card(
                AnswerRequest(ref: ref, options: [OwnerComposedMessage.send], cardVersion: outgoing[at].cardVersion))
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
                inPlaceOf[id]?.went(at: now())
                dropShown()
                if let next = outgoing.first(where: { $0.phase == .held }) { await go(next.id) }
            } else {
                // An unconfirmed send releases held messages back to the composer.
                let (failure, didNotGo) = ChatSendRules.failureOutcome(of: state)
                outgoing[at].phase = .ended(failure)
                // Anything that went, or may have, withdrew them in Life.
                if didNotGo { inPlaceOf[id]?.didNotGo() } else { inPlaceOf[id]?.went(at: now()) }
                dropShown()
                rose()
                returnHeld()
            }
        }
    }

    /// The Send at `at` and every one held behind it, back to the composer in order.
    private func giveBackAll(from at: Int) {
        let back = [outgoing[at]] + outgoing.filter { $0.phase == .held && $0.id != outgoing[at].id }
        let ids = Set(back.map(\.id))
        outgoing.removeAll { ids.contains($0.id) }
        for id in ids { inPlaceOf[id] = nil }
        giveBack(back.map(\.card.returned))
    }
}
