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
    /// The Ask pages mounted now and what the field may target on each.
    private var openedAsks = OpenedAsks()

    /// The ref of the top Ask page: of `pages` (the door's Ask pages, oldest first), the newest one mounted. `nil`
    /// while it is still loading, or once it settled or its card closed, so the covered card underneath or a closed
    /// card is never targeted.
    public func openRef(onTop pages: [UUID]) -> String? {
        pages.last { openedAsks[$0] != nil }.flatMap(openedAsk(for:))
    }

    /// Registers a newly mounted Ask page.
    public func registerOpenedAsk(id: UUID, isCard: Bool = true) { openedAsks.register(id, isCard: isCard) }

    /// The one door for what a mounted Ask page `id` targets once its resolution lands (ignored once dismissed). Clearing
    /// it (settled, or not resolved yet) also ends any draft edit or naming of the ref it held.
    public func changeOpenedAsk(id: UUID, _ change: AskViewResolution.OpenedAskChange) {
        let before = openedAsks.change(id, change)
        guard change == .clear || change == .unresolve, let ref = before else { return }
        if draftEdit?.ref == ref { cancelDraftEdit() }
        if naming == ref { (naming, namingWords) = (nil, "") }
    }

    /// Removes `id` on dismissal so any card underneath regains focus.
    public func closeOpenedAsk(id: UUID) {
        openedAsks.remove(id)
        pushedCards.pruneWithdrawn(keeping: Set(openedAsks.cardRefs.map(latestRef(from:))))
    }

    /// The resolved ref for a specific mounted Ask presentation `id`, or `nil` once settled, withdrawn, or closed.
    public func openedAsk(for id: UUID) -> String? {
        guard let page = openedAsks[id], !page.isSettled, let ref = page.ref else { return nil }
        if page.isCard && isClosedCard(ref) { return nil }
        return ref
    }

    private func isClosedCard(_ ref: String) -> Bool {
        if isWithdrawn(ref) { return true }
        if let current = ask(latestRef(from: ref)), !current.isAnswerable { return true }
        return false
    }

    /// Whether the mounted overlay `id` has settled ("Already handled") or its card was withdrawn or closed.
    public func isOpenedAskSettled(id: UUID) -> Bool {
        guard let page = openedAsks[id] else { return false }
        if page.isSettled { return true }
        return page.isCard && (page.ref.map(isClosedCard) ?? false)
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
    public var holdMatter: (String, Bool) async -> Bool {
        get { lease.hold }
        set { lease.hold = newValue }
    }

    /// His hand edit's hold of its matter and its hand-back.
    private let lease = MatterHoldLease()
    @ObservationIgnored private var draftEditTake: MatterHoldLease.Take?
    /// Edit sessions currently awaiting an in-flight hand-back in order to commit, so a waking reopen-hold never
    /// reacquires the matter right before commit runs.
    @ObservationIgnored private var committingDraftSessions: Set<UUID> = []
    private var pushedCards = PushedCards()
    /// The asks he answered, as he left them: Life's own decisions leave its read once answered, and a row keeps its place
    /// settled, like an agent's card Life still lists.
    private var answeredAsks: [String: ThreadAsk] = [:]
    /// Each matter page's checks the thread's read doesn't list, as the page's newest read has them, by matter id: its
    /// ending check and a hidden your-move card. The thread stays the one owner of the decisions it lists. Only
    /// `askOnAMatter` reads them.
    private var matterChecks: [String: [ThreadAsk]] = [:]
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
        lease.pairing = { [weak self] in self?.pairing ?? -1 }
        if let kept = cache?.load(Self.queuedKey),
            let value = try? JSONDecoder().decode(QueuedAnswers.self, from: Data(kept.text.utf8))
        {
            queued = value
        }
    }

    /// Another Life, or none: nothing of the last one's asks or answers stays.
    public func startOver() {
        pairing += 1
        draftEditTake?.task.cancel()
        draftEditTake = nil
        committingDraftSessions.removeAll()
        lease.startOver()
        (items, queued, caughtUp, taps, pushedCards, answeredAsks, matterChecks) = (
            ReadState(), QueuedAnswers(), nil, AnswerTaps(), PushedCards(), [:], [:]
        )
        draftEditSession = UUID()
        (openedAsks, naming, namingWords, namedVoice, draftEdit, draftEditWords, sentChange) = (
            OpenedAsks(), nil, "", nil, nil, "", nil
        )
        shownRows = []
    }

    // MARK: Asks

    /// The ask `ref`: as he left it once Life took his answer (shown at once, before Life's next read says so), else as
    /// the newest read has it, else a tapped push's.
    public func ask(_ ref: String) -> ThreadAsk? {
        answeredAsks[ref] ?? items.value?.ask(ref) ?? pushedCards.asks.first { $0.ref == ref }
    }

    /// `ask(ref)`, else a check a matter page's newest read holds (`keep(matterChecks:of:)`): for the matter page and
    /// the Ask page opened from it only. Routing keeps `ask`, so a matter id still opens its matter.
    public func askOnAMatter(_ ref: String) -> ThreadAsk? {
        ask(ref) ?? matterChecks.values.lazy.flatMap(\.self).first { $0.ref == ref }
    }

    /// The checks `matter`'s newest read lists and the thread's doesn't, in place of those its last read did.
    public func keep(matterChecks decisions: [Decision], of matter: String) {
        matterChecks[matter] = decisions.filter { items.value?.ask($0.ref) == nil }.map(ThreadAsk.init(decision:))
    }

    /// Only the checks of the matter pages `kept` (`LifeStore.matters`) stay.
    public func trimMatterChecks(to kept: some Collection<String>) {
        matterChecks = matterChecks.filter { kept.contains($0.key) }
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
    /// closed is Life's again; one Life no longer lists stays as he left it. An open page on a matter's check is not
    /// withdrawn: the thread's read never lists those.
    public func reconcile(_ read: ThreadRead, asked: Date, scroll: inout ThreadScroll) {
        // A check the thread now lists is the thread's: kept before its first read, it leaves the matter's.
        matterChecks = matterChecks.mapValues { $0.filter { read.ask($0.ref) == nil } }
        let onMatters = Set(matterChecks.values.flatMap { $0.map(\.ref) })
        pushedCards.reconcile(
            read, asked: asked, scroll: &scroll,
            watching: openedAsks.cardRefs.map(latestRef(from:)).filter { !onMatters.contains($0) })
        if let edit = draftEdit, isClosed(edit.ref, in: read) { cancelDraftEdit() }
        // A name he is typing also ends when nothing knows its ask any more.
        if let naming,
            isClosed(naming, in: read)
                || (read.ask(naming) == nil && read.ask(latestRef(from: naming)) == nil && ask(naming) == nil)
        {
            (self.naming, namingWords) = (nil, "")
        }
        // ponytail: one Life reopens on its own reads settled until the next pairing; drop answeredAsks with #2224.
        answeredAsks = answeredAsks.filter { read.ask($0.key).map { $0.state == .needsYou } ?? true }
    }

    /// Whether `ref` closed in `read`: withdrawn, or it or its newest card no longer answerable.
    private func isClosed(_ ref: String, in read: ThreadRead) -> Bool {
        isWithdrawn(ref) || [read.ask(ref), read.ask(latestRef(from: ref))].contains { $0?.isAnswerable == false }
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
        let answered = shown.answered(request, at: at)
        // A matter-only check settles on its matter: a matter id in `answeredAsks` would route as an ask.
        if ask(shown.ref) == nil,
            let matter = matterChecks.first(where: { $0.value.contains { $0.ref == shown.ref } })?.key
        {
            matterChecks[matter] = matterChecks[matter]?.map { $0.ref == shown.ref ? answered : $0 }
        } else {
            answeredAsks[shown.ref] = answered
        }
    }

    /// His Undo: the ask is Life's again; a matter-only check is open again on its matter, as its page's read had it.
    public func unsettle(_ ref: String) {
        answeredAsks[ref] = nil
        matterChecks = matterChecks.mapValues {
            $0.map { $0.ref == ref ? $0.decision.map(ThreadAsk.init(decision:)) ?? $0 : $0 }
        }
    }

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
        draftEditTake = lease.reuse(matter, pairing: startPairing) ?? takeMatter(matter, pairing: startPairing)
    }

    /// Holds `matter` for the edit open now: after a hand-back in flight, only while this edit still wants it (the same
    /// pairing and take, its session not being sent).
    private func takeMatter(_ matter: String, pairing startPairing: Int) -> MatterHoldLease.Take {
        lease.take(matter, pairing: startPairing) { [weak self] token in
            guard let self else { return false }
            return startPairing == self.pairing && self.draftEditTake?.token == token
                && !self.committingDraftSessions.contains(self.draftEditSession)
        }
    }

    /// Leaves his edit: a matter its opening held goes back to Life, only when this edit acquired the hold, the
    /// pairing that acquired it is still active, and no newer edit on the same matter has taken over.
    public func cancelDraftEdit() {
        let (matter, take) = (draftEdit?.matter, draftEditTake)
        draftEditSession = UUID()
        (draftEdit, draftEditTake, draftEditWords) = (nil, nil, "")
        guard let matter, let take else { return }
        lease.release(take, of: matter) { [weak self] in self?.draftEditTake?.token == take.token }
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
            if let matter = edit.matter, let token = draftEditTake?.token { lease.keep(matter, token: token) }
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
            !lease.isTaking(matter)
        {
            draftEditTake = takeMatter(matter, pairing: startPairing)
        }
        return nil
    }

    /// Waits for any in-flight matter hand-back to finish before a sent draft edit goes, so the Mac never applies the
    /// hand-back after the edit.
    public func waitForMatterHandBack(_ matter: String?) async { await lease.waitForHandBack(matter) }

    /// His words on what to change in the card `ref`, while on their way.
    public func sentChange(_ ref: String) -> String? { sentChange?.ref == ref ? sentChange?.words : nil }

    /// Life answered his change: the card now carries it, or says why not.
    public func changeSettled(_ ref: String) {
        if sentChange?.ref == ref { sentChange = nil }
    }
}
