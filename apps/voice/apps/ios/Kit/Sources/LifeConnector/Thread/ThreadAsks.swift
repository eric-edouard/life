import Foundation
import Observation

/// The thread's asks as the phone holds them (Life's read, a tapped push's card, the ones he answered as he left them)
/// and his part in them: his answers kept while Life is out of reach, the ask he is naming, the draft he is editing.
/// The phone's state alone: `LifeStore` reads Life and sends his answers; another pairing starts it over.
@MainActor @Observable
public final class ThreadAsks {
    /// The newest page of his thread, of which only the asks are read here (the entries are `LifeThread`'s).
    public var items = ReadState<ThreadRead>()
    /// His answers taken while Life was out of reach, in order, each sent once with its own tap's key when it is back.
    public private(set) var queued = QueuedAnswers()
    /// What the last flush of `queued` did, said once in the notice that settles: how many went, how many were dropped.
    public var caughtUp: Catchup?
    /// The key of a tap whose call may have run (its connection failed): the same tap repeats with it, so Life sends
    /// nothing twice.
    public var taps = AnswerTaps()
    /// What the phone knows of one mounted Ask page (`id` = `AskPresentation.id`); the order of pages is the door's.
    private struct OpenedAsk {
        var ref: String?
        var isCard: Bool
        var isSettled = false
    }

    /// The Ask pages mounted now, each holding its resolved ref once known. Registering on appear and removing on
    /// disappear guarantees a late read from a dismissed page can never re-open it.
    private var openedAsks: [UUID: OpenedAsk] = [:]

    /// The ref of the top Ask page: of `pages` (the door's Ask pages, oldest first), the newest one mounted. `nil`
    /// while it is still loading, or once it settled or its card closed, so the covered card underneath or a closed
    /// card is never targeted.
    public func openRef(onTop pages: [UUID]) -> String? {
        pages.last { openedAsks[$0] != nil }.flatMap(openedAsk(for:))
    }

    /// Registers a newly mounted Ask page.
    public func registerOpenedAsk(id: UUID, isCard: Bool = true) {
        if openedAsks[id] == nil { openedAsks[id] = OpenedAsk(ref: nil, isCard: isCard) }
    }

    /// Updates the resolved ref for a still-mounted overlay `id`; ignored once `id` has been dismissed.
    public func setOpenedAsk(id: UUID, ref: String) {
        openedAsks[id]?.ref = ref
        openedAsks[id]?.isSettled = false
    }

    /// Promotes a mounted overlay `id` to an evidence page (`isCard = false`) once `fetch` succeeds, retaining its
    /// `ref` for the composer even though it is absent from the inbox ask list.
    public func markOpenedAsEvidence(id: UUID, ref: String) {
        openedAsks[id]?.ref = ref
        openedAsks[id]?.isCard = false
        openedAsks[id]?.isSettled = false
    }

    /// Clears the composer target for a mounted overlay `id` while keeping it unresolved (not settled), e.g. when an
    /// evidence fetch fails or is unreachable so Send stays blocked until retry succeeds or dismissal.
    public func unresolveOpenedAsk(id: UUID) {
        guard let entry = openedAsks[id] else { return }
        if let ref = entry.ref {
            if draftEdits[ref]?.chat == nil { endDraftEdit(ref) }
            if naming == ref {
                naming = nil
                namingWords = ""
            }
        }
        openedAsks[id] = OpenedAsk(ref: nil, isCard: entry.isCard, isSettled: false)
    }

    /// Clears the composer target for a mounted overlay `id` once it settles ("Already handled"), keeping its page
    /// mounted so nothing underneath leaks through, and ends any draft edit or naming targeting that ref.
    public func clearOpenedAsk(id: UUID) {
        guard let entry = openedAsks[id] else { return }
        if let ref = entry.ref {
            endDraftEdit(ref)
            if naming == ref {
                naming = nil
                namingWords = ""
            }
        }
        openedAsks[id] = OpenedAsk(ref: nil, isCard: entry.isCard, isSettled: true)
    }

    /// Removes `id` on dismissal so any card underneath regains focus.
    public func closeOpenedAsk(id: UUID) {
        openedAsks[id] = nil
        let activeRefs = Set(openedAsks.values.filter(\.isCard).compactMap(\.ref).map(latestRef(from:)))
        pushedCards.pruneWithdrawn(keeping: activeRefs)
    }

    /// The resolved ref for a specific mounted Ask presentation `id`, or `nil` once settled, withdrawn, or closed.
    public func openedAsk(for id: UUID) -> String? {
        guard let entry = openedAsks[id], !entry.isSettled, let ref = entry.ref else {
            return nil
        }
        if entry.isCard && isClosedCard(ref) { return nil }
        return ref
    }

    private func isClosedCard(_ ref: String) -> Bool {
        if isWithdrawn(ref) { return true }
        if let current = ask(latestRef(from: ref)), !current.isAnswerable { return true }
        return false
    }

    /// Whether the mounted overlay `id` has settled ("Already handled") or its card was withdrawn or closed.
    public func isOpenedAskSettled(id: UUID) -> Bool {
        guard let entry = openedAsks[id] else { return false }
        if entry.isSettled { return true }
        return entry.isCard && (entry.ref.map(isClosedCard) ?? false)
    }
    /// The thread's ask rows on screen now (an ask's ref, the row's own id: one ask may show twice), the latest seen
    /// last: their refs go with his words so Life knows which card he means. Not observed: rows set it while he
    /// scrolls, and nothing draws from it.
    @ObservationIgnored private var shownRows: [(ref: String, row: UUID)] = []
    /// The ask being named, a voice or his "Someone else…" (the Ask Life field is where he types or says the name), and
    /// the words typed so far.
    public var naming: String?
    public var namingWords = ""
    /// The voice he named last: the line above the next one ("Clara Hart: named · Undo").
    public private(set) var namedVoice: NamedVoice?
    /// The drafts he is changing, by card ref, each in one field (Life's, or a chat page's): by hand (opening holds its
    /// matter so Life stops redrafting; leaving it unchanged hands it back; sending replaces the card with his exact
    /// words, every bubble he changed in one `answer_decision` `edit`), or by saying what to change (`revise`: the card's agent redoes it in place).
    /// One edit per card wherever it shows, and at most one per field.
    public private(set) var draftEdits: [String: OpenDraftEdit] = [:]

    /// One draft edit as it is open.
    public struct OpenDraftEdit: Equatable, Sendable {
        public let edit: DraftEdit
        /// Where it is open: a chat page's field, or nil for Life's.
        public fileprivate(set) var chat: ChatPageTarget?
        /// Distinct per opening, so a pending submission from an earlier opening never commits a cancelled-and-reopened
        /// edit on the same card; kept when the edit moves to the other field.
        public let session: UUID
        /// What he has typed, one per bubble (his words to Life: one): the one source of truth for the field's
        /// visible text while editing, cleared only when cancelled or accepted for submission. The field's own text is
        /// the last; the bubbles before it are rows above it.
        public fileprivate(set) var words: [String]
    }

    /// The draft edit open in a field (`chat`, nil for Life's).
    public func draftEdit(in chat: ChatPageTarget? = nil) -> DraftEdit? { openDraftEdit(in: chat)?.edit }

    /// His words in the field's own text while a draft edit is open there (its last bubble); empty when none is.
    public func draftEditWords(in chat: ChatPageTarget? = nil) -> String {
        openDraftEdit(in: chat)?.words.last ?? ""
    }

    /// He typed in the field's own text while a draft edit is open there.
    public func setDraftEditWords(_ words: String, in chat: ChatPageTarget? = nil) {
        guard let open = openDraftEdit(in: chat), !open.words.isEmpty else { return }
        draftEdits[open.edit.ref]?.words[open.words.count - 1] = words
    }

    /// A hand edit's bubbles before the field's own text, each his words for that bubble, in order (none for a
    /// one-message draft or his words to Life).
    public func draftEditRows(in chat: ChatPageTarget? = nil) -> [String] {
        openDraftEdit(in: chat).map { Array($0.words.dropLast()) } ?? []
    }

    /// He typed in bubble row `i` above the field.
    public func setDraftEditRow(_ i: Int, _ words: String, in chat: ChatPageTarget? = nil) {
        guard let open = openDraftEdit(in: chat), i < open.words.count - 1 else { return }
        draftEdits[open.edit.ref]?.words[i] = words
    }

    private func openDraftEdit(in chat: ChatPageTarget?) -> OpenDraftEdit? {
        draftEdits.values.first { $0.chat == chat }
    }

    public struct DraftEditSubmission: Sendable, Equatable {
        public let session: UUID
        public let edit: DraftEdit
        public let words: [String]

        /// Whether every bubble has words: an emptied one is never sent (Send stays off).
        public var isComplete: Bool {
            words.allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        }
    }

    /// Captures a field's edit session and exact visible words at Send tap time.
    public func captureDraftEditSubmission(in chat: ChatPageTarget? = nil) -> DraftEditSubmission? {
        guard let open = openDraftEdit(in: chat) else { return nil }
        return DraftEditSubmission(session: open.session, edit: open.edit, words: open.words)
    }
    /// His words on what to change, on their way, until Life's card carries them as `revision`.
    public private(set) var sentChange: SentChange?
    /// Who moves next on a matter, he (`true`) or Life: whether Life wrote it (`LifeStore.holdMatter`).
    @ObservationIgnored public var holdMatter: (String, Bool) async -> Bool = { _, _ in false }

    /// Each matter's hold for his open hand edits: taken by the first naming it, handed back when the last ends.
    @ObservationIgnored private var pendingMatterTakes: [String: (token: UUID, pairing: Int, task: Task<Bool, Never>)] =
        [:]
    @ObservationIgnored private var pendingRelease: [String: (token: UUID, task: Task<Void, Never>)] = [:]
    @ObservationIgnored private var inFlightHandBacks:
        [String: (token: UUID, waiters: [CheckedContinuation<Void, Never>])] =
            [:]
    /// Edit sessions currently awaiting an in-flight hand-back in order to commit, so a waking reopen-hold never
    /// reacquires the matter right before commit runs.
    @ObservationIgnored private var committingDraftSessions: Set<UUID> = []
    private var pushedCards = PushedCards()
    /// The asks he answered, as he left them: Life's own decisions leave its read once answered, and a row keeps its place
    /// settled, like an agent's card Life still lists.
    private var answeredAsks: [String: ThreadAsk] = [:]
    private var isFlushing = false
    /// Bumped by `startOver`: work begun under an earlier pairing (a flush, an answer's settling) touches nothing after.
    public private(set) var pairing = 0
    private let cache: ReadCache?
    private static let queuedKey = "queued_answers"

    public struct Catchup: Equatable, Sendable {
        public let sent: Int
        public let dropped: Int
    }

    public struct NamedVoice: Equatable, Sendable {
        public let ref: String
        public let who: String
    }

    public struct DraftEdit: Equatable, Sendable {
        public let ref: String
        public let title: String
        public let matter: String?
        public let kind: Kind

        public enum Kind: Equatable, Sendable {
            /// He rewrites the draft himself, starting from its words, one per bubble (`Draft.bubbleWords`).
            case byHand(original: [String])
            /// He says what to change; Life redrafts.
            case byWords
        }

        public init(ref: String, title: String, matter: String?, kind: Kind) {
            (self.ref, self.title, self.matter, self.kind) = (ref, title, matter, kind)
        }

        var isByHand: Bool { if case .byHand = kind { true } else { false } }
    }

    public struct SentChange: Equatable, Sendable {
        public let ref: String
        public let words: String
    }

    /// `cache` keeps `queued` across launches.
    public init(cache: ReadCache?) {
        self.cache = cache
        if let kept = cache?.load(Self.queuedKey),
            let value = try? JSONDecoder().decode(QueuedAnswers.self, from: Data(kept.text.utf8))
        {
            queued = value
        }
    }

    /// Another Life, or none: nothing of the last one's asks or answers stays.
    public func startOver() {
        pairing += 1
        pendingMatterTakes.values.forEach { $0.task.cancel() }
        pendingMatterTakes.removeAll()
        pendingRelease.values.forEach { $0.task.cancel() }
        pendingRelease.removeAll()
        let pendingWaiters = inFlightHandBacks.values.flatMap(\.waiters)
        inFlightHandBacks.removeAll()
        committingDraftSessions.removeAll()
        for waiter in pendingWaiters { waiter.resume() }
        (items, queued, caughtUp, taps, pushedCards, answeredAsks) = (
            ReadState(), QueuedAnswers(), nil, AnswerTaps(), PushedCards(), [:]
        )
        (openedAsks, naming, namingWords, namedVoice, draftEdits, sentChange) = ([:], nil, "", nil, [:], nil)
        shownRows = []
    }

    // MARK: Asks

    /// The ask `ref`: as he left it once Life took his answer (shown at once, before Life's next read says so), else as
    /// the newest read has it, else a tapped push's.
    public func ask(_ ref: String) -> ThreadAsk? {
        answeredAsks[ref] ?? items.value?.ask(ref) ?? pushedCards.asks.first { $0.ref == ref }
    }

    /// The newest card standing in for `ref` (a hand-edit or a redraft replaced it), or `ref` itself.
    public func latestRef(from ref: String) -> String { ThreadAsk.latestRef(from: ref, ask: ask) }

    /// Voices still to name; one answered leaves at once (`answeredAsks`, or queued while Life is out of reach).
    public var voiceAsks: [ThreadAsk] {
        let pushed = pushedCards.asks.filter { $0.decision?.group == .voice && items.value?.ask($0.ref) == nil }
        return ((items.value?.voices ?? []) + pushed).filter {
            $0.isAnswerable && answeredAsks[$0.ref] == nil && !isQueued($0.ref)
        }
    }

    /// Whether his answer to `ref` waits for Life to be back.
    public func isQueued(_ ref: String) -> Bool { queued.holds(ref) }

    /// How many asks block him, less those he answered meanwhile: the app's badge and the Duo's Important count.
    public var waitingCount: Int? {
        items.value.map { read in read.nowAsks.filter { !queued.holds($0.ref) }.count }
    }

    /// What he has on screen, sent with his words: read when he asks, never while drawing. `pages`: the door's Ask
    /// pages, oldest first (`openRef(onTop:)`).
    public func threadScreen(onTop pages: [UUID]) -> MainSessionScreen {
        var screen = queued.threadScreen(open: openRef(onTop: pages))
        let refs = shownRows.reversed().map(\.ref).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } }
        if !refs.isEmpty { screen.visible = Array(refs.prefix(20).reversed()) }
        return screen
    }

    /// A thread row of the ask `ref` came on screen or left it.
    public func show(_ ref: String, row: UUID, isShown: Bool) {
        shownRows.removeAll { $0.row == row }
        if isShown { shownRows.append((ref, row)) }
    }

    /// A whole read of Life's, asked at `asked`: the pushed cards it now holds leave, and an answered ask it lists
    /// closed is Life's again; one Life no longer lists stays as he left it.
    public func reconcile(_ read: ThreadRead, asked: Date, scroll: inout ThreadScroll) {
        let watching = openedAsks.values.filter(\.isCard).compactMap(\.ref).map(latestRef(from:))
        pushedCards.reconcile(read, asked: asked, scroll: &scroll, watching: watching)
        for ref in draftEdits.keys {
            let original = read.ask(ref)
            let latest = read.ask(latestRef(from: ref))
            let isClosed =
                isWithdrawn(ref)
                || (original != nil && original?.isAnswerable == false)
                || (latest != nil && latest?.isAnswerable == false)
            if isClosed { endDraftEdit(ref) }
        }
        if let naming {
            let original = read.ask(naming)
            let latest = read.ask(latestRef(from: naming))
            let isClosed =
                isWithdrawn(naming)
                || (original != nil && original?.isAnswerable == false)
                || (latest != nil && latest?.isAnswerable == false)
                || (original == nil && latest == nil && ask(naming) == nil)
            if isClosed {
                self.naming = nil
                self.namingWords = ""
            }
        }
        // ponytail: one Life reopens on its own reads settled until the next pairing; drop answeredAsks with #2224.
        answeredAsks = answeredAsks.filter { read.ask($0.key).map { $0.state == .needsYou } ?? true }
    }

    /// A tapped push's card, held until a read has it. Returns `false` if a newer authoritative thread read already
    /// confirmed the card is absent.
    @discardableResult
    public func hold(_ ask: ThreadAsk, at: Date) -> Bool {
        pushedCards.hold(ask, at: at)
    }

    /// Whether `ref` (or its latest replacement) was held from a notification and confirmed absent by a subsequent
    /// thread read.
    public func isWithdrawn(_ ref: String) -> Bool {
        pushedCards.withdrawn.contains(latestRef(from: ref)) || pushedCards.withdrawn.contains(ref)
    }

    /// Pure read-only lookup of a notification's cached, held, or kept card ref without mutating `pushedCards` or
    /// `naming`. Used as a failure fallback when both targeted and whole-thread reads could not confirm absence.
    public func cachedNotifiedAskRef(
        pushId: String, kept: String?, origin: String?, client: String? = nil,
        pairedWith: URL?, clientID: String? = nil
    ) -> String? {
        if DecisionNotification.isMismatchedStamp(
            life: origin, client: client, pairedWith: pairedWith, clientID: clientID)
        {
            return nil
        }
        if let cached = items.value?.asks.first(where: { $0.decision?.pushId == pushId }) { return cached.ref }
        if let held = pushedCards.asks.first(where: { $0.decision?.pushId == pushId }) { return held.ref }
        return DecisionNotification.decision(
            kept, pushId: pushId, life: origin, client: client, pairedWith: pairedWith, clientID: clientID)?.ref
    }

    /// A tapped notification's card at once, with no read: the newest read's, a held push's, or the one its
    /// notification kept (`kept`) when read from the exact pairing (`pairedWith`, `clientID`) held now.
    public func notifiedAsk(
        pushId: String, kept: String?, origin: String?, client: String? = nil,
        pairedWith: URL?, clientID: String? = nil, at: Date, clearNaming: Bool = true
    ) -> ThreadAsk? {
        if DecisionNotification.isMismatchedStamp(
            life: origin, client: client, pairedWith: pairedWith, clientID: clientID)
        {
            return nil
        }
        if clearNaming, let naming, ask(naming)?.decision?.pushId != pushId { self.naming = nil }
        if let cached = items.value?.asks.first(where: { $0.decision?.pushId == pushId }) {
            pushedCards.hold(cached, at: at)
            return cached
        }
        if let held = pushedCards.asks.first(where: { $0.decision?.pushId == pushId }) { return held }
        guard
            let decision = DecisionNotification.decision(
                kept, pushId: pushId, life: origin, client: client, pairedWith: pairedWith, clientID: clientID)
        else {
            return nil
        }
        let ask = ThreadAsk(decision: decision)
        pushedCards.hold(ask, at: at)
        return ask
    }

    // MARK: Answers

    /// Whether his answer `request` to `shown`, ended as `state`, settled it: Life took it and nothing leaves it open
    /// (his side, the card's, or Life's look), nor a goal edit.
    public static func settles(_ shown: ThreadAsk, by request: AnswerRequest, as state: ActionState<ActionProof>)
        -> Bool
    {
        state.isConfirmed(isSend: false) && !request.leavesOpen && shown.decision?.keepsOpen(after: request) != true
    }

    /// `shown` as he left it, settled by `request` at `at`, until Life's read says otherwise.
    public func keepAnswered(_ shown: ThreadAsk, by request: AnswerRequest, at: Date, pairing: Int) {
        guard pairing == self.pairing else { return }
        answeredAsks[shown.ref] = shown.answered(request, at: at)
    }

    /// His Undo: the ask is Life's again.
    public func unsettle(_ ref: String) { answeredAsks[ref] = nil }

    /// His answer kept for when Life (`origin`, `clientID`) is back, under its tap's key.
    public func queue(_ request: AnswerRequest, origin: URL, clientID: String, at: Date) {
        queued.add(request, key: taps.key(for: request), origin: origin, clientID: clientID, at: at)
        saveQueued()
    }

    /// Back in reach, each answer taken meanwhile goes in order with its own tap's key (`send`), to the Life pairing
    /// (`origin`, `clientID`) it was decided for: one missing its client ID or belonging to another pairing is dropped,
    /// Life itself drops one whose ask went out of date, and one that failed with nothing done stays for next time.
    /// What went and what was dropped is said once.
    public func flush(
        origin: URL, clientID: String, send: (QueuedAnswers.Entry) async -> ActionState<ActionProof>
    ) async {
        guard !isFlushing, !queued.entries.isEmpty else { return }
        isFlushing = true
        defer { isFlushing = false }
        var (sent, dropped) = (0, 0)
        let pairing = pairing
        for entry in queued.entries {
            let ref = entry.request.ref
            guard entry.origin == origin, let entryClient = entry.clientID, !entryClient.isEmpty,
                entryClient == clientID
            else {
                queued.remove(ref)
                dropped += 1
                continue
            }
            let shown = ask(ref)
            let state = await send(entry)
            // Another Life, or none, since this one went: nothing of the old queue touches the new one.
            guard pairing == self.pairing else { return }
            if let shown, Self.settles(shown, by: entry.request, as: state) {
                keepAnswered(shown, by: entry.request, at: entry.at, pairing: pairing)
            }
            switch state {
            case .succeeded: sent += 1
            case .running: continue
            case .failed(let failure, _) where failure.retry == .allowed && failure.mayHaveHappened == false: continue
            default: dropped += 1
            }
            queued.remove(ref)
        }
        saveQueued()
        if sent + dropped > 0 { caughtUp = Catchup(sent: sent, dropped: dropped) }
    }

    private func saveQueued() {
        if let data = try? JSONEncoder().encode(queued) {
            cache?.store(String(decoding: data, as: UTF8.self), key: Self.queuedKey)
        }
    }

    // MARK: Naming

    /// Starts naming who `decision` is about: the Ask Life field becomes the search.
    public func startNaming(_ decision: Decision) {
        namingWords = ""
        naming = decision.ref
    }

    /// His answer naming who `decision` is about went: who it is (`who`; on a voice, for the line above the next one) or
    /// no one.
    public func named(_ decision: Decision, who: String?) {
        naming = nil
        namingWords = ""
        if let who, decision.group == .voice { namedVoice = NamedVoice(ref: decision.ref, who: who) }
    }

    /// Who naming `decision` may pick among `people`, narrowed by the words typed: Life's suggestions (its likely people),
    /// then everyone else he knows (`peopleToPick`), never him; and the words as a new person when no one listed has
    /// that name.
    public func namingPeople(for decision: Decision, among people: PeopleList?) -> (
        suggested: [Party], others: [Party], newName: String?
    ) {
        let words = namingWords.trimmingCharacters(in: .whitespacesAndNewlines)
        // Close people head the list and come again under their letter: each once.
        var seen = Set<String>()
        let everyone = (people?.sections(kind: .people, query: words).flatMap(\.rows).map(\.party) ?? [])
            .filter { seen.insert($0.ref).inserted }
        let suggested = decision.namingSuggestions.filter {
            !$0.isOwner && (words.isEmpty || $0.name.localizedStandardContains(words))
        }
        let others = Array(decision.peopleToPick(among: everyone).dropFirst(decision.namingSuggestions.count))
        let isNamed = (suggested + others).contains { $0.name.localizedCaseInsensitiveCompare(words) == .orderedSame }
        return (suggested, others, words.isEmpty || isNamed ? nil : words)
    }

    /// The field's Send while naming: the one person whose name is the words, else a new person by that name; nil when
    /// nothing is being named.
    public func typedName(among people: PeopleList?) -> (decision: Decision, answer: AnswerRequest?, who: String)? {
        guard let ref = naming, let decision = ask(ref)?.decision else { return nil }
        let (suggested, others, newName) = namingPeople(for: decision, among: people)
        if let newName { return (decision, decision.answer(naming: .name(newName)), newName) }
        let words = namingWords.trimmingCharacters(in: .whitespacesAndNewlines)
        guard
            let party = (suggested + others).first(where: {
                $0.name.localizedCaseInsensitiveCompare(words) == .orderedSame
            })
        else { return nil }
        return (decision, decision.answer(naming: .person(party.ref)), party.name)
    }

    // MARK: Draft edit

    /// Opens his change of a draft in a field (`chat`, nil for Life's), ending that field's other edit. Open already in
    /// the other field, the edit moves here with its words, session and hold. By hand, the first open edit naming a
    /// matter holds it for him (`holdMatter`), only if the pairing active when he opened the edit is still current when
    /// the task runs; it reuses an in-flight hold for the same matter and waits for any in-flight hand-back on that
    /// matter before reacquiring.
    public func beginDraftEdit(_ edit: DraftEdit, in chat: ChatPageTarget? = nil) {
        if let open = draftEdits[edit.ref], open.chat != chat, open.edit.kind == edit.kind {
            if let other = draftEdit(in: chat) { endDraftEdit(other.ref) }
            draftEdits[edit.ref]?.chat = chat
            return
        }
        endDraftEdit(edit.ref)
        if let other = draftEdit(in: chat) { endDraftEdit(other.ref) }
        let isHeld = edit.matter.map(isHolding) ?? false
        let words =
            switch edit.kind {
            case .byHand(let original): original
            case .byWords: [""]
            }
        draftEdits[edit.ref] = OpenDraftEdit(edit: edit, chat: chat, session: UUID(), words: words)
        guard edit.isByHand, let matter = edit.matter, !isHeld else { return }
        if let existing = pendingMatterTakes[matter], existing.pairing == pairing {
            pendingRelease[matter]?.task.cancel()
            pendingRelease[matter] = nil
            return
        }
        acquireMatterHold(matter: matter, startPairing: pairing)
    }

    /// Whether an open hand edit names `matter`: its hold is his.
    private func isHolding(_ matter: String) -> Bool {
        draftEdits.values.contains { $0.edit.isByHand && $0.edit.matter == matter }
    }

    private func acquireMatterHold(matter: String, startPairing: Int) {
        let hasInFlightHandBack = inFlightHandBacks[matter] != nil
        let token = UUID()
        let task = Task { [weak self] in
            if hasInFlightHandBack {
                await self?.waitForMatterHandBack(matter)
                guard let self, startPairing == self.pairing, self.pendingMatterTakes[matter]?.token == token,
                    self.isHolding(matter), !self.isCommitting(matter)
                else {
                    if let self, self.pendingMatterTakes[matter]?.token == token {
                        self.pendingMatterTakes[matter] = nil
                    }
                    return false
                }
            }
            guard let self, startPairing == self.pairing else { return false }
            let held = await self.holdMatter(matter, true)
            if !held, self.pendingMatterTakes[matter]?.token == token {
                self.pendingMatterTakes[matter] = nil
            }
            return held
        }
        pendingMatterTakes[matter] = (token, startPairing, task)
    }

    private func isCommitting(_ matter: String) -> Bool {
        draftEdits.values.contains { $0.edit.matter == matter && committingDraftSessions.contains($0.session) }
    }

    /// Leaves the edit open in a field (`chat`, nil for Life's).
    public func cancelDraftEdit(in chat: ChatPageTarget? = nil) {
        if let ref = draftEdit(in: chat)?.ref { endDraftEdit(ref) }
    }

    /// Ends the edit of the card `ref`: the last open hand edit naming its matter hands the matter back to Life, only
    /// when the hold was acquired, the pairing that acquired it is still active, and no newer edit names the matter.
    private func endDraftEdit(_ ref: String) {
        guard let open = draftEdits.removeValue(forKey: ref), open.edit.isByHand, let matter = open.edit.matter,
            !isHolding(matter), let take = pendingMatterTakes[matter]
        else { return }
        let releaseToken = UUID()
        let release = Task { [weak self] in
            guard let self else { return }
            let acquired = await take.task.value
            if self.pendingRelease[matter]?.token == releaseToken {
                self.pendingRelease[matter] = nil
            }
            if !self.isHolding(matter), self.pendingMatterTakes[matter]?.token == take.token {
                self.pendingMatterTakes[matter] = nil
            }
            guard acquired, !Task.isCancelled, take.pairing == self.pairing else { return }
            await self.handBackMatter(matter)
        }
        pendingRelease[matter] = (releaseToken, release)
    }

    /// Hands `matter` back to Life (`holdMatter(matter, false)`) unless an open hand edit names it again or a hand-back
    /// is already on its way; a hold taken meanwhile waits for it. Also a changed draft's matter once a new message
    /// stopped its send: his sent edit had kept the matter his (`commitDraftEdit`), and Life redrafts it now.
    public func handBackMatter(_ matter: String) async {
        guard !isHolding(matter), inFlightHandBacks[matter] == nil else { return }
        let token = UUID()
        inFlightHandBacks[matter] = (token, [])
        defer {
            if let entry = inFlightHandBacks[matter], entry.token == token {
                inFlightHandBacks[matter] = nil
                for waiter in entry.waiters { waiter.resume() }
            }
        }
        _ = await holdMatter(matter, false)
    }

    /// His words sent from a field (`chat`, nil for Life's; `text`, the field's own text when given): by hand, one
    /// answer replacing the card with every bubble he changed; by words, what to change, kept as `sentChange` until
    /// `changeSettled`. Nil when a bubble is empty, when another answer is already running on the card (`isCardBusy`),
    /// or when a hand edit is unchanged (handed back, as Cancel).
    public func commitDraftEdit(_ text: String? = nil, in chat: ChatPageTarget? = nil, isCardBusy: Bool = false)
        -> AnswerRequest?
    {
        guard let ref = draftEdit(in: chat)?.ref else { return nil }
        return commitDraftEdit(ref, text: text, isCardBusy: isCardBusy)
    }

    /// The card `ref`'s edit committed, wherever it is open; nil also when its session or visible words changed since
    /// Send was tapped (`expectedSession` / `expectedWords`, leaving the newer edit open and untouched).
    private func commitDraftEdit(
        _ ref: String, text: String?, isCardBusy: Bool, expectedSession: UUID? = nil, expectedWords: [String]? = nil
    ) -> AnswerRequest? {
        guard !isCardBusy, let open = draftEdits[ref] else { return nil }
        if let expectedSession, expectedSession != open.session { return nil }
        if let expectedWords, expectedWords != open.words { return nil }
        var words = open.words
        if let text, !words.isEmpty { words[words.count - 1] = text }
        let trimmed = words.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard !trimmed.isEmpty, !trimmed.contains(where: \.isEmpty) else { return nil }
        switch open.edit.kind {
        case .byHand(let original):
            let changed = trimmed.indices.filter { trimmed[$0] != original[safe: $0] }
            guard !changed.isEmpty else {
                endDraftEdit(ref)
                return nil
            }
            // Sent, his edit keeps the matter his: no hand-back, the hold forgotten once no open edit names it.
            draftEdits[ref] = nil
            if let matter = open.edit.matter, !isHolding(matter) { pendingMatterTakes[matter] = nil }
            return .editing(ref, bubbles: changed.map { .init(i: $0, text: trimmed[$0]) })
        case .byWords:
            draftEdits[ref] = nil
            sentChange = SentChange(ref: ref, words: trimmed[0])
            return .revising(ref, trimmed[0])
        }
    }

    /// Waits for any in-flight matter hand-back and then commits `submission` if its pairing, session, and visible
    /// words still match and the card is not busy. Marks the session as committing during the wait so a waking
    /// reopen-hold does not reacquire the matter right before commit runs; if submission aborts while the same edit
    /// remains open without a hold, reacquires the hold so Life never redrafts underneath the open editor.
    public func waitForHandBackAndCommit(
        _ submission: DraftEditSubmission, isCardBusy: @MainActor () -> Bool = { false }
    ) async -> AnswerRequest? {
        let startPairing = pairing
        let ref = submission.edit.ref
        committingDraftSessions.insert(submission.session)
        if submission.edit.isByHand {
            await waitForMatterHandBack(submission.edit.matter)
        }
        committingDraftSessions.remove(submission.session)
        guard startPairing == pairing else { return nil }
        if let request = commitDraftEdit(
            ref, text: nil, isCardBusy: isCardBusy(), expectedSession: submission.session,
            expectedWords: submission.words)
        {
            return request
        }
        if submission.edit.isByHand, let matter = submission.edit.matter,
            draftEdits[ref]?.session == submission.session, pendingMatterTakes[matter] == nil
        {
            acquireMatterHold(matter: matter, startPairing: startPairing)
        }
        return nil
    }

    /// Waits for any in-flight matter hand-back (`holdMatter(matter, false)`) to finish before submitting a committed
    /// draft edit so the Mac never applies the hand-back after the edit.
    public func waitForMatterHandBack(_ matter: String?) async {
        guard let matter, inFlightHandBacks[matter] != nil else { return }
        await withCheckedContinuation { continuation in
            inFlightHandBacks[matter]?.waiters.append(continuation)
        }
    }

    /// His words on what to change in the card `ref`, while on their way.
    public func sentChange(_ ref: String) -> String? { sentChange?.ref == ref ? sentChange?.words : nil }

    /// Life answered his change: the card now carries it, or says why not.
    public func changeSettled(_ ref: String) {
        if sentChange?.ref == ref { sentChange = nil }
    }
}

extension Array {
    fileprivate subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}
