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
    private struct OpenedAsk {
        let id: UUID
        var ref: String?
        var isCard: Bool
        var isSettled = false
    }

    /// Full-screen Ask overlays currently mounted, in stack order (`id` = `AskPresentation.id`), each holding its
    /// resolved ref once known. Registering on appear and removing on disappear guarantees a late read from a
    /// dismissed overlay can never re-open itself onto the stack.
    private var openedAskStack: [OpenedAsk] = []
    /// Ref of the topmost ask shown in the full-screen Ask view (`nil` while a newly registered overlay on top is
    /// still loading or after it settled/closed so the covered card underneath or a closed card is never targeted).
    public var openedAskRef: String? {
        get {
            guard let top = openedAskStack.last, !top.isSettled, let ref = top.ref else { return nil }
            if top.isCard && isClosedCard(ref) { return nil }
            return ref
        }
        set {
            openedAskStack = newValue.map { [OpenedAsk(id: UUID(), ref: $0, isCard: true)] } ?? []
        }
    }

    /// Registers a newly mounted Ask overlay on top of the stack.
    public func registerOpenedAsk(id: UUID, isCard: Bool = true) {
        guard !openedAskStack.contains(where: { $0.id == id }) else { return }
        openedAskStack.append(OpenedAsk(id: id, ref: nil, isCard: isCard))
    }

    /// Updates the resolved ref for a still-mounted overlay `id`; ignored once `id` has been dismissed.
    public func setOpenedAsk(id: UUID, ref: String) {
        guard let index = openedAskStack.firstIndex(where: { $0.id == id }) else { return }
        openedAskStack[index].ref = ref
        openedAskStack[index].isSettled = false
    }

    /// Promotes a mounted overlay `id` to an evidence page (`isCard = false`) once `fetch` succeeds, retaining its
    /// `ref` for the composer even though it is absent from the inbox ask list.
    public func markOpenedAsEvidence(id: UUID, ref: String) {
        guard let index = openedAskStack.firstIndex(where: { $0.id == id }) else { return }
        openedAskStack[index].ref = ref
        openedAskStack[index].isCard = false
        openedAskStack[index].isSettled = false
    }

    /// Clears the composer target for a mounted overlay `id` while keeping it unresolved (not settled), e.g. when an
    /// evidence fetch fails or is unreachable so Send stays blocked until retry succeeds or dismissal.
    public func unresolveOpenedAsk(id: UUID) {
        guard let index = openedAskStack.firstIndex(where: { $0.id == id }) else { return }
        if let ref = openedAskStack[index].ref {
            if draftEdit?.ref == ref { cancelDraftEdit() }
            if naming == ref {
                naming = nil
                namingWords = ""
            }
        }
        openedAskStack[index].ref = nil
        openedAskStack[index].isSettled = false
    }

    /// Clears the composer target for a mounted overlay `id` once it settles ("Already handled"), keeping its slot on
    /// top of the stack so nothing underneath leaks through, and ends any draft edit or naming targeting that ref.
    public func clearOpenedAsk(id: UUID) {
        guard let index = openedAskStack.firstIndex(where: { $0.id == id }) else { return }
        if let ref = openedAskStack[index].ref {
            if draftEdit?.ref == ref { cancelDraftEdit() }
            if naming == ref {
                naming = nil
                namingWords = ""
            }
        }
        openedAskStack[index].ref = nil
        openedAskStack[index].isSettled = true
    }

    /// Removes `id` from the open-ask stack on dismissal so any card underneath regains focus.
    public func closeOpenedAsk(id: UUID) {
        openedAskStack.removeAll { $0.id == id }
        let activeRefs = Set(openedAskStack.filter(\.isCard).compactMap(\.ref).map(latestRef(from:)))
        pushedCards.pruneWithdrawn(keeping: activeRefs)
    }

    /// The resolved ref for a specific mounted Ask presentation `id`, or `nil` once settled, withdrawn, or closed.
    public func openedAsk(for id: UUID) -> String? {
        guard let entry = openedAskStack.first(where: { $0.id == id }), !entry.isSettled, let ref = entry.ref else {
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
        guard let entry = openedAskStack.first(where: { $0.id == id }) else { return false }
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
    /// The draft he is changing in the Ask Life field, the one text input: by hand (opening holds its matter so Life
    /// stops redrafting; leaving it unchanged hands it back; sending replaces the card with his exact text,
    /// `answer_decision` `edit`), or by saying what to change (`revise`: the card's agent redoes it in place).
    public private(set) var draftEdit: DraftEdit?
    /// What he has typed or edited for `draftEdit`: the one source of truth for the field's visible text while editing
    /// a draft, cleared only when cancelled or accepted for submission.
    public var draftEditWords = ""
    /// Distinct per `beginDraftEdit` opening so a pending submission from an earlier edit session never commits a
    /// cancelled-and-reopened edit on the same card.
    public private(set) var draftEditSession = UUID()

    public struct DraftEditSubmission: Sendable, Equatable {
        public let session: UUID
        public let edit: DraftEdit
        public let words: String
    }

    /// Captures the active edit session and exact visible words at Send tap time.
    public func captureDraftEditSubmission() -> DraftEditSubmission? {
        guard let edit = draftEdit else { return nil }
        return DraftEditSubmission(session: draftEditSession, edit: edit, words: draftEditWords)
    }
    /// His words on what to change, on their way, until Life's card carries them as `revision`.
    public private(set) var sentChange: SentChange?
    /// Who moves next on a matter, he (`true`) or Life: whether Life wrote it (`LifeStore.holdMatter`).
    @ObservationIgnored public var holdMatter: (String, Bool) async -> Bool = { _, _ in false }
    /// Rich outcome variant wired by `LifeStore` so draft edits distinguish `.written` (editor acquired hold),
    /// `.alreadyInState` (owner already held manually / already released), and `.failed` (lost reply / unreachable).
    @ObservationIgnored public var holdMatterOutcome: ((String, Bool) async -> MatterHoldOutcome)?

    @ObservationIgnored private var draftEditTake: (token: UUID, pairing: Int, task: Task<MatterHoldOutcome, Never>)?
    @ObservationIgnored private var pendingMatterTakes:
        [String: (token: UUID, pairing: Int, task: Task<MatterHoldOutcome, Never>)] =
            [:]
    @ObservationIgnored private var pendingRelease: [String: (token: UUID, task: Task<Void, Never>)] = [:]
    @ObservationIgnored private var inFlightHandBacks:
        [String: (token: UUID, waiters: [CheckedContinuation<Void, Never>])] =
            [:]
    /// Matters whose draft-edit hand-back failed (e.g., offline) under a pairing, persisted across app termination and
    /// retried on reconnect until the Mac confirms release or a newer hold.
    private struct PendingHandBack: Codable, Equatable {
        let matter: String
        let origin: URL?
        let clientID: String?
    }
    @ObservationIgnored private var pendingHandBacks: [String: PendingHandBack] = [:]
    /// The currently paired `(origin, clientID)` supplied by `LifeStore` so persisted pending hand-backs are bound to
    /// their issuing pairing across relaunches.
    @ObservationIgnored public var pairingIdentity: () -> (origin: URL, clientID: String)? = { nil }
    /// Edit sessions currently awaiting an in-flight hand-back in order to commit, so a waking reopen-hold never
    /// reacquires the matter right before commit runs.
    @ObservationIgnored private var committingDraftSessions: Set<UUID> = []
    private var pushedCards = PushedCards()
    /// The asks he answered, as he left them: Life's own decisions leave its read once answered, and a row keeps its place
    /// settled, like an agent's card Life still lists.
    private var answeredAsks: [String: ThreadAsk] = [:]
    private var isFlushing = false
    private var isFlushingHandBacks = false
    private var isFlushingAll = false
    /// Bumped by `startOver`: work begun under an earlier pairing (a flush, an answer's settling) touches nothing after.
    public private(set) var pairing = 0
    private let cache: ReadCache?
    private static let queuedKey = "queued_answers"
    private static let pendingHandBacksKey = "pending_hand_backs"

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
            /// He rewrites the draft himself, starting from its text.
            case byHand(originalText: String)
            /// He says what to change; Life redrafts.
            case byWords
        }

        public init(ref: String, title: String, matter: String?, kind: Kind) {
            (self.ref, self.title, self.matter, self.kind) = (ref, title, matter, kind)
        }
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
        if let kept = cache?.load(Self.pendingHandBacksKey),
            let entries = try? JSONDecoder().decode([PendingHandBack].self, from: Data(kept.text.utf8))
        {
            pendingHandBacks = Dictionary(uniqueKeysWithValues: entries.map { ($0.matter, $0) })
        }
    }

    /// Another Life, or none: nothing of the last one's asks or answers stays.
    public func startOver() {
        pairing += 1
        draftEditTake?.task.cancel()
        draftEditTake = nil
        pendingMatterTakes.values.forEach { $0.task.cancel() }
        pendingMatterTakes.removeAll()
        pendingRelease.values.forEach { $0.task.cancel() }
        pendingRelease.removeAll()
        let pendingWaiters = inFlightHandBacks.values.flatMap(\.waiters)
        inFlightHandBacks.removeAll()
        pendingHandBacks.removeAll()
        savePendingHandBacks()
        committingDraftSessions.removeAll()
        for waiter in pendingWaiters { waiter.resume() }
        (items, queued, caughtUp, taps, pushedCards, answeredAsks) = (
            ReadState(), QueuedAnswers(), nil, AnswerTaps(), PushedCards(), [:]
        )
        draftEditSession = UUID()
        (openedAskRef, naming, namingWords, namedVoice, draftEdit, draftEditWords, sentChange) = (
            nil, nil, "", nil, nil, "", nil
        )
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
        let pushed = pushedCards.asks.filter { $0.check?.group == .voice && items.value?.ask($0.ref) == nil }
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

    /// What he has on screen, sent with his words: read when he asks, never while drawing.
    public var threadScreen: MainSessionScreen {
        var screen = queued.threadScreen(open: openedAskRef)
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
        let watching = openedAskStack.filter(\.isCard).compactMap(\.ref).map(latestRef(from:))
        pushedCards.reconcile(read, asked: asked, scroll: &scroll, watching: watching)
        if let edit = draftEdit {
            let original = read.ask(edit.ref)
            let latest = read.ask(latestRef(from: edit.ref))
            let isClosed =
                isWithdrawn(edit.ref)
                || (original != nil && original?.isAnswerable == false)
                || (latest != nil && latest?.isAnswerable == false)
            if isClosed { cancelDraftEdit() }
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
        if let cached = items.value?.asks.first(where: { $0.check?.pushId == pushId }) { return cached.ref }
        if let held = pushedCards.asks.first(where: { $0.check?.pushId == pushId }) { return held.ref }
        return DecisionNotification.check(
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
        if clearNaming, let naming, ask(naming)?.check?.pushId != pushId { self.naming = nil }
        if let cached = items.value?.asks.first(where: { $0.check?.pushId == pushId }) {
            pushedCards.hold(cached, at: at)
            return cached
        }
        if let held = pushedCards.asks.first(where: { $0.check?.pushId == pushId }) { return held }
        guard
            let check = DecisionNotification.check(
                kept, pushId: pushId, life: origin, client: client, pairedWith: pairedWith, clientID: clientID)
        else {
            return nil
        }
        let ask = ThreadAsk(check: check)
        pushedCards.hold(ask, at: at)
        return ask
    }

    // MARK: Answers

    /// Whether his answer `request` to `shown`, ended as `state`, settled it: Life took it and nothing leaves it open
    /// (his side, the card's, or Life's look), nor a goal edit.
    public static func settles(_ shown: ThreadAsk, by request: AnswerRequest, as state: ActionState<ActionProof>)
        -> Bool
    {
        state.isConfirmed(isSend: false) && !request.leavesOpen && shown.check?.keepsOpen(after: request) != true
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
            // Keep a queued draft edit waiting while any older draft hand-back is still unconfirmed so a later release
            // never reverses the owner's newer edit.
            if entry.request.edit != nil, !pendingHandBacks.isEmpty { continue }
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

    /// Starts naming who `check` is about: the Ask Life field becomes the search.
    public func startNaming(_ check: Decision) {
        namingWords = ""
        naming = check.ref
    }

    /// His answer naming who `check` is about went: who it is (`who`; on a voice, for the line above the next one) or
    /// no one.
    public func named(_ check: Decision, who: String?) {
        naming = nil
        namingWords = ""
        if let who, check.group == .voice { namedVoice = NamedVoice(ref: check.ref, who: who) }
    }

    /// Who naming `check` may pick among `people`, narrowed by the words typed: Life's suggestions (its likely people),
    /// then everyone else he knows (`peopleToPick`), never him; and the words as a new person when no one listed has
    /// that name.
    public func namingPeople(for check: Decision, among people: PeopleList?) -> (
        suggested: [Party], others: [Party], newName: String?
    ) {
        let words = namingWords.trimmingCharacters(in: .whitespacesAndNewlines)
        // Close people head the list and come again under their letter: each once.
        var seen = Set<String>()
        let everyone = (people?.sections(kind: .people, query: words).flatMap(\.rows).map(\.party) ?? [])
            .filter { seen.insert($0.ref).inserted }
        let suggested = check.namingSuggestions.filter {
            !$0.isOwner && (words.isEmpty || $0.name.localizedStandardContains(words))
        }
        let others = Array(check.peopleToPick(among: everyone).dropFirst(check.namingSuggestions.count))
        let isNamed = (suggested + others).contains { $0.name.localizedCaseInsensitiveCompare(words) == .orderedSame }
        return (suggested, others, words.isEmpty || isNamed ? nil : words)
    }

    /// The field's Send while naming: the one person whose name is the words, else a new person by that name; nil when
    /// nothing is being named.
    public func typedName(among people: PeopleList?) -> (check: Decision, answer: AnswerRequest?, who: String)? {
        guard let ref = naming, let check = ask(ref)?.check else { return nil }
        let (suggested, others, newName) = namingPeople(for: check, among: people)
        if let newName { return (check, check.answer(naming: .name(newName)), newName) }
        let words = namingWords.trimmingCharacters(in: .whitespacesAndNewlines)
        guard
            let party = (suggested + others).first(where: {
                $0.name.localizedCaseInsensitiveCompare(words) == .orderedSame
            })
        else { return nil }
        return (check, check.answer(naming: .person(party.ref)), party.name)
    }

    // MARK: Draft edit

    /// Opens his change of a draft: by hand, its matter, if any, is held for him (`holdMatter`) while he edits, only
    /// if the pairing active when he opened the edit is still current when the task runs. Reuses an in-flight hold for
    /// the same matter and waits for any in-flight hand-back on that matter before reacquiring.
    public func beginDraftEdit(_ edit: DraftEdit) {
        cancelDraftEdit()
        draftEditSession = UUID()
        draftEdit = edit
        draftEditWords =
            switch edit.kind {
            case .byHand(let originalText): originalText
            case .byWords: ""
            }
        let startPairing = pairing
        guard case .byHand = edit.kind, let matter = edit.matter else {
            draftEditTake = nil
            return
        }
        if let existing = pendingMatterTakes[matter], existing.pairing == startPairing {
            pendingRelease[matter]?.task.cancel()
            pendingRelease[matter] = nil
            draftEditTake = (existing.token, startPairing, existing.task)
            return
        }
        acquireMatterHold(matter: matter, startPairing: startPairing)
    }

    private func performHoldMatter(_ matter: String, isHis: Bool) async -> MatterHoldOutcome {
        if let holdMatterOutcome { return await holdMatterOutcome(matter, isHis) }
        return await holdMatter(matter, isHis) ? .written : .failed
    }

    private func acquireMatterHold(matter: String, startPairing: Int) {
        let hasInFlightHandBack = inFlightHandBacks[matter] != nil
        let token = UUID()
        let task = Task<MatterHoldOutcome, Never> { [weak self] in
            if hasInFlightHandBack {
                await self?.waitForMatterHandBack(matter)
                guard let self, startPairing == self.pairing, self.draftEditTake?.token == token,
                    !self.committingDraftSessions.contains(self.draftEditSession)
                else {
                    if let self, self.pendingMatterTakes[matter]?.token == token {
                        self.pendingMatterTakes[matter] = nil
                    }
                    return .alreadyInState
                }
            }
            guard let self, startPairing == self.pairing else { return .alreadyInState }
            let outcome = await self.performHoldMatter(matter, isHis: true)
            switch outcome {
            case .written, .alreadyInState:
                if self.pendingHandBacks.removeValue(forKey: matter) != nil {
                    self.savePendingHandBacks()
                }
            case .failed:
                if self.pendingMatterTakes[matter]?.token == token {
                    self.pendingMatterTakes[matter] = nil
                }
            }
            return outcome
        }
        draftEditTake = (token, startPairing, task)
        pendingMatterTakes[matter] = (token, startPairing, task)
    }

    /// Leaves his edit: a matter its opening held goes back to Life, only when this edit has proof it acquired the
    /// hold (`.written`), the pairing that acquired it is still active, and no newer edit on the same matter has taken
    /// over. Always clears its `pendingMatterTakes` entry once the edit ends (including `.alreadyInState`).
    public func cancelDraftEdit() {
        let (matter, take) = (draftEdit?.matter, draftEditTake)
        draftEditSession = UUID()
        (draftEdit, draftEditTake, draftEditWords) = (nil, nil, "")
        guard let matter, let take else { return }
        let releaseToken = UUID()
        let release = Task { [weak self] in
            guard let self else { return }
            let acquired = await take.task.value
            if self.pendingRelease[matter]?.token == releaseToken {
                self.pendingRelease[matter] = nil
            }
            if self.draftEditTake?.token != take.token, self.pendingMatterTakes[matter]?.token == take.token {
                self.pendingMatterTakes[matter] = nil
            }
            guard acquired == .written, !Task.isCancelled, take.pairing == self.pairing,
                self.draftEditTake?.token != take.token
            else {
                return
            }
            let handBackToken = UUID()
            self.inFlightHandBacks[matter] = (handBackToken, [])
            defer {
                if let entry = self.inFlightHandBacks[matter], entry.token == handBackToken {
                    self.inFlightHandBacks[matter] = nil
                    for waiter in entry.waiters { waiter.resume() }
                }
            }
            let identity = self.pairingIdentity()
            self.pendingHandBacks[matter] = PendingHandBack(
                matter: matter, origin: identity?.origin, clientID: identity?.clientID)
            self.savePendingHandBacks()
            let outcome = await self.performHoldMatter(matter, isHis: false)
            if outcome != .failed, take.pairing == self.pairing,
                self.pendingHandBacks.removeValue(forKey: matter) != nil
            {
                self.savePendingHandBacks()
            }
        }
        pendingRelease[matter] = (releaseToken, release)
    }

    /// Single ordered, serialized recovery entry point for both foreground refresh and reconnect: flushes pending
    /// draft-edit hand-backs first, rechecks pairing generation, then flushes queued card answers (retaining any
    /// queued draft edit while a hand-back remains pending).
    public func flushAll(
        origin: URL, clientID: String, send: (QueuedAnswers.Entry) async -> ActionState<ActionProof>
    ) async {
        guard !isFlushingAll else { return }
        isFlushingAll = true
        defer { isFlushingAll = false }
        let startPairing = pairing
        await flushPendingHandBacks(origin: origin, clientID: clientID)
        guard startPairing == pairing else { return }
        await flush(origin: origin, clientID: clientID, send: send)
    }

    /// Retries any draft-edit hand-backs that failed while offline (including across app termination), bound to their
    /// issuing `(origin, clientID)`. Serialized so overlapping foreground and reachability flushes never replay a
    /// completed hand-back.
    public func flushPendingHandBacks(origin: URL? = nil, clientID: String? = nil) async {
        guard !isFlushingHandBacks else { return }
        isFlushingHandBacks = true
        defer { isFlushingHandBacks = false }
        let startPairing = pairing
        let currentOrigin = origin ?? pairingIdentity()?.origin
        let currentClientID = clientID ?? pairingIdentity()?.clientID
        for (matter, entry) in Array(pendingHandBacks) {
            guard startPairing == pairing else { return }
            guard pendingHandBacks[matter] == entry else { continue }
            if let entryOrigin = entry.origin, let entryClient = entry.clientID {
                guard entryOrigin == currentOrigin, entryClient == currentClientID else {
                    pendingHandBacks.removeValue(forKey: matter)
                    savePendingHandBacks()
                    continue
                }
            } else if currentOrigin != nil || currentClientID != nil {
                // Legacy/unstamped persisted entry is never replayed to a different pairing.
                pendingHandBacks.removeValue(forKey: matter)
                savePendingHandBacks()
                continue
            }
            guard draftEdit?.matter != matter, inFlightHandBacks[matter] == nil else { continue }
            let handBackToken = UUID()
            inFlightHandBacks[matter] = (handBackToken, [])
            defer {
                if let inFlight = inFlightHandBacks[matter], inFlight.token == handBackToken {
                    inFlightHandBacks[matter] = nil
                    for waiter in inFlight.waiters { waiter.resume() }
                }
            }
            let outcome = await performHoldMatter(matter, isHis: false)
            if outcome != .failed, startPairing == pairing {
                pendingHandBacks.removeValue(forKey: matter)
                savePendingHandBacks()
            }
        }
    }

    private func savePendingHandBacks() {
        guard let cache else { return }
        if let data = try? JSONEncoder().encode(Array(pendingHandBacks.values)) {
            cache.store(String(decoding: data, as: UTF8.self), key: Self.pendingHandBacksKey)
        }
    }

    /// His text sent: by hand, the answer replacing the card with it; by words, what to change, kept as `sentChange`
    /// until `changeSettled`. Nil when empty, when another answer is already running on the card (`isCardBusy`), when
    /// the edit session or visible words changed since Send was tapped (`expectedSession` / `expectedWords`, leaving
    /// the newer edit open and untouched), or when a hand edit is unchanged (handed back, as Cancel).
    public func commitDraftEdit(
        _ text: String? = nil, isCardBusy: Bool = false, expectedSession: UUID? = nil, expectedWords: String? = nil
    ) -> AnswerRequest? {
        guard !isCardBusy, let edit = draftEdit else { return nil }
        if let expectedSession, expectedSession != draftEditSession { return nil }
        if let expectedWords, expectedWords != draftEditWords { return nil }
        let trimmed = (text ?? draftEditWords).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        switch edit.kind {
        case .byHand(let originalText):
            guard trimmed != originalText else {
                cancelDraftEdit()
                return nil
            }
            if let matter = edit.matter, let token = draftEditTake?.token,
                pendingMatterTakes[matter]?.token == token
            {
                pendingMatterTakes[matter] = nil
            }
            (draftEdit, draftEditTake, draftEditWords) = (nil, nil, "")
            return .editing(edit.ref, to: trimmed)
        case .byWords:
            (draftEdit, draftEditWords, sentChange) = (nil, "", SentChange(ref: edit.ref, words: trimmed))
            return .revising(edit.ref, trimmed)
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
        committingDraftSessions.insert(submission.session)
        if case .byHand = submission.edit.kind {
            await waitForMatterHandBack(submission.edit.matter)
        }
        committingDraftSessions.remove(submission.session)
        guard startPairing == pairing else { return nil }
        if let request = commitDraftEdit(
            isCardBusy: isCardBusy(), expectedSession: submission.session, expectedWords: submission.words)
        {
            return request
        }
        if case .byHand = submission.edit.kind,
            let matter = submission.edit.matter,
            draftEditSession == submission.session,
            pendingMatterTakes[matter] == nil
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
