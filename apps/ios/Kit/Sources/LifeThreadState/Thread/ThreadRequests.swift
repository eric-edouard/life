import LifeCache
import Wire
import LifeReadState
import LifeTransport
import LifeWire
import Foundation
import Observation

/// Phone state for thread requests, tapped pushes, pending answers, naming and draft edits. Reset on pairing change.
@preconcurrency
@MainActor @Observable
public final class ThreadRequests {
    /// The newest page of his thread, of which only the asks are read here (the entries are `LifeThread`'s).
    public var resolutions: [UUID: CardViewResolution] = [:]
    public let readStore: ReadStore<ThreadRead>
    public var read: ReadState<ThreadRead> {
        get { readStore[""] }
        set { readStore.replace(newValue) }
    }
    /// When Life last answered the thread's read, new or unchanged (`ReadStore.confirmedAt`).
    public var readConfirmedAt: Date? { readStore.confirmedAt() }
    /// His answers taken while Life was out of reach, in order, each sent once with its own tap's key when it is back.
    public internal(set) var queued = QueuedAnswers()
    /// The ref whose queued answer is actively in flight to Life during `flush`; Cancel is disabled while it sends.
    public internal(set) var flushingRef: String?
    /// Refs whose queued answer was reported `.running` by `flush` so Cancel stays hidden while that send lands.
    var inFlightQueuedRefs: Set<String> = []
    /// What the last flush of `queued` did, said once in the notice that settles: how many went, how many were dropped.
    public var caughtUp: Catchup?
    /// Reuse the tap key after a dropped connection so a retry cannot send twice.
    public var taps = AnswerTaps()
    /// The Ask pages mounted now and what the field may target on each.
    var openedAsks = OpenedCards()
    /// The thread's rows on screen, top to bottom, each turn with its entry: read when he asks (`threadScreen`).
    @ObservationIgnored public var readRowsInView: @MainActor () -> [(id: UUID, turn: ThreadEntry?)] = { [] }
    /// The cards on screen. Distinct row IDs allow repeated refs. Only outgoing context uses this scroll state.
    @ObservationIgnored private var shownRows: [(ref: String, row: UUID)] = []
    /// Voice or person being named, with the words entered in Ask Life.
    public var naming: String?
    public var namingWords = ""
    /// The voices he answered since the app started, oldest first, one per voice: the list's "Named just now".
    public internal(set) var namedVoices: [NamedVoice] = []
    /// One edit per request and field. A manual edit holds its matter until all changed bubbles are released.
    public internal(set) var draftEdits: [String: OpenDraftEdit] = [:]

    // Until Life has them, the words he wrote in a draft are here and nowhere else: open in a field (`draftEdits`), on
    // their way (`savedEdits`, `asked`), or set aside when their field went to something else (`keptEdits`,
    // `heldChanges`). No caller puts any back.
    var savedEdits: [String: SavedEdit] = [:]
    /// The change he asked of Life, on its way.
    var asked: (submission: DraftEditSubmission, chat: ChatPageTarget?)?
    /// His hand edits left unsaved, by card: back when he writes in that draft again.
    var keptEdits: [String: DraftEditSubmission] = [:]
    /// What he had begun asking Life to change, by card: back when he asks again.
    var heldChanges: [String: String] = [:]
    var heldAnswers: [String: String] = [:]
    /// The version of each card he left to choose its calendar: his words for it follow to the next one.
    var calendarSteps: [String: String] = [:]
    /// The versions a calendar's choice took each card between, until it is answered or changes again: words still being
    /// written follow.
    var calendarMoves: [String: (from: String, to: String)] = [:]
    /// What he wrote in a draft that went meanwhile, by chat: shown over its composer to copy, never put in it.
    public internal(set) var strandedEdits: [ChatPageTarget: String] = [:]
    /// His words on what to change, on their way, until Life's card carries them as `revision`.
    public internal(set) var sentChange: SentChange?
    /// Who moves next on a matter, he (`true`) or Life: whether Life wrote it (`LifeStore.holdMatter`).
    public var holdMatter: (String, Bool) async -> Bool {
        get { lease.hold }
        set { lease.hold = newValue }
    }

    /// His hand edit's hold of its matter and its hand-back.
    let lease = MatterHoldLease()
    /// Each matter's take for his open hand edits: by the first naming it, released when the last ends.
    @ObservationIgnored var matterTakes: [String: MatterHoldLease.Take] = [:]
    /// Sessions awaiting hand-back cannot reacquire a hold or be dismissed during submission.
    var committingDraftSessions: [UUID: String] = [:]
    var pushedCards = PushedCards()
    /// Keep answered rows settled in place even after Life drops its own requests from the read.
    var answeredAsks: [String: RequestThreadItem] = [:] { didSet { indexLocalRemainders() } }
    /// Only the matter page supplies ending checks and hidden your-move cards absent from the thread.
    var matterChecks: [String: [RequestThreadItem]] = [:]
    var isFlushing = false
    /// Bumped by `startOver`: work begun under an earlier pairing (a flush, an answer's settling) touches nothing after.
    public private(set) var pairing = 0
    let cache: ReadCache?
    @ObservationIgnored var restoredQueue = false
    @ObservationIgnored private var restoredDismissedAppearances = false
    static let queuedKey = "queued_answers"
    private static let dismissedAppearancesKey = "dismissed_thread_appearances"
    /// Pairing-scoped local presentation state for quietly dismissed independent `From Life` appearances.
    public private(set) var dismissedAppearances = DismissedThreadAppearances()

    public struct Catchup: Equatable, Sendable {
        public let sent, dropped: Int
    }

    /// A voice he answered: who he said it is (a name, or his answer's own words, "TV or video"), and the
    /// moment it was heard last, for where and when.
    public struct NamedVoice: Equatable, Sendable {
        public let ref: String, who: String
        public let heard: RequestForOwner.Clip?
    }

    public struct SentChange: Equatable, Sendable {
        public let ref: String, words: String
    }

    /// `cache` keeps `queued` and `dismissedAppearances` across launches.
    public init(cache: ReadCache?, readStore: ReadStore<ThreadRead>? = nil) {
        self.readStore = readStore ?? ReadStore(generation: PairingGeneration())
        self.cache = cache
        lease.pairing = { [weak self] in self?.pairing ?? -1 }
        restoreQueuedIfNeeded()
        restoreDismissedAppearancesIfNeeded()
    }

    /// Binds dismissed-appearance presentation state to the active pairing (`origin` + `clientID`), discarding any
    /// state from another pairing.
    public func setPairingScope(origin: URL?, clientID: String?) {
        let scope = DismissedThreadAppearances.pairingScope(origin: origin, clientID: clientID)
        guard dismissedAppearances.scope != scope else { return }
        dismissedAppearances = DismissedThreadAppearances(scope: scope)
        restoredDismissedAppearances = false
        restoreDismissedAppearancesIfNeeded()
    }

    /// Restores dismissed independent appearances once protected storage is readable, without letting an empty locked
    /// launch overwrite persisted state or leak across pairings.
    public func restoreDismissedAppearancesIfNeeded() {
        guard !restoredDismissedAppearances, let cache else { return }
        guard
            let saved: DismissedThreadAppearances = cache.loadJSON(
                Self.dismissedAppearancesKey, restored: &restoredDismissedAppearances)
        else { return }
        dismissedAppearances.mergeMatching(saved)
        restoredDismissedAppearances = true
    }

    /// Do not let an empty background launch replace answers held on the locked phone.
    public func restoreQueuedIfNeeded() {
        guard !restoredQueue, let cache else { return }
        guard var saved: QueuedAnswers = cache.loadJSON(Self.queuedKey, restored: &restoredQueue) else { return }
        for entry in queued.entries {
            saved.add(entry.request, key: entry.key, origin: entry.origin, clientID: entry.clientID, at: entry.at)
        }
        queued = saved
        restoredQueue = true
    }

    /// Another Life, or none: nothing of the last one's asks or answers stays.
    public func startOver() {
        restoredQueue = true
        restoredDismissedAppearances = true
        dismissedAppearances = DismissedThreadAppearances(scope: dismissedAppearances.scope)
        resolutions = [:]
        pairing += 1
        matterTakes.values.forEach { $0.task.cancel() }
        matterTakes.removeAll()
        committingDraftSessions.removeAll()
        lease.startOver()
        (read, queued, flushingRef, caughtUp, taps, pushedCards, answeredAsks, matterChecks, openedAsks) = (
            ReadState(), QueuedAnswers(), nil, nil, AnswerTaps(), PushedCards(), [:], [:], OpenedCards()
        )
        localRemainders.removeAll()
        openDrafts.removeAll()
        matterRefs.removeAll()
        inFlightQueuedRefs.removeAll()
        (naming, namingWords, namedVoices, draftEdits, sentChange, shownRows) = (nil, "", [], [:], nil, [])
        (savedEdits, keptEdits, heldChanges, heldAnswers, asked) = ([:], [:], [:], [:], nil)
        (calendarSteps, calendarMoves) = ([:], [:])
        strandedEdits = [:]
    }

    /// Clears cached read/card state and fences in-flight thread reads after a hidden-visibility reset, while preserving
    /// durable offline queued answers, tap keys, and the active pairing counter.
    public func clearRevealedReads() {
        readStore.startOver()
        resolutions = [:]
        (pushedCards, answeredAsks, matterChecks) = (PushedCards(), [:], [:])
        localRemainders.removeAll()
        openDrafts.removeAll()
        matterRefs.removeAll()
    }

    // MARK: Asks

    /// Local remainder cards synthesized between a partial stop and the host's refresh (replaced on read).
    var localRemainders: [String: RequestThreadItem] = [:] { didSet { indexLocalRemainders() } }
    /// `ThreadRead.remainderChild` for the few cards only this phone knows, until the host's read has them.
    private var localRemainderByParent: [String: String] = [:]

    private func indexLocalRemainders() {
        let index = RequestThreadItem.remainderByParent(Array(answeredAsks.values) + Array(localRemainders.values))
        if localRemainderByParent != index { localRemainderByParent = index }
    }

    /// Records the closed parent and local open remainder between a partial stop and the host's refresh.
    public func recordStoppedRemainder(
        parent: RequestThreadItem, stopped: AnswerResult.Stopped, request: AnswerRequest, words: [String], at: Date
    ) {
        guard let pair = parent.stopped(stopped, request: request, words: words, at: at) else { return }
        answeredAsks[parent.ref] = pair.closedParent
        localRemainders.removeValue(forKey: parent.ref)
        localRemainders[pair.remainder.ref] = pair.remainder
    }

    /// Something that shows requests is in front of him (`RootView`).
    public var isLookedAt = false { didSet { if isLookedAt != oldValue { letGoOfReplaced() } } }
    /// Each open draft as the last read had it.
    private var openDrafts: [String: RequestThreadItem] = [:]

    /// How draft `ref` ended when his own message took its place while he looked. `ask` still gives the open card, so
    /// nothing on screen moves; once he looks elsewhere it is the closed one.
    public func replacedInView(_ ref: String) -> RequestThreadItem? {
        guard isLookedAt, openDrafts[ref] != nil, let ended = known(ref), ended.ownMessage != nil else { return nil }
        return ended
    }

    /// The refs a matter's page lists: `shown`, as Life reads them now, and where it last stood each replaced in view.
    public func withReplacedInView(_ shown: [String], of matter: String) -> [String] {
        var refs = shown
        for (place, ref) in matterRefs[matter, default: []].enumerated()
        where !refs.contains(ref) && replacedInView(ref) != nil { refs.insert(ref, at: min(place, refs.count)) }
        matterRefs[matter] = refs
        return refs
    }
    @ObservationIgnored private var matterRefs: [String: [String]] = [:]

    private func letGoOfReplaced() {
        openDrafts = openDrafts.filter { known($0.key)?.ownMessage == nil }
    }

    private func keepOpenDrafts(_ read: ThreadRead) {
        var open = openDrafts.filter { replacedInView($0.key) != nil }
        for item in pushedCards.cards + read.cards where item.isAnswerable && item.requestForOwner?.draft != nil {
            open[item.ref] = item
        }
        if open != openDrafts { openDrafts = open }
    }

    public func ask(_ ref: String) -> RequestThreadItem? {
        replacedInView(ref) == nil ? known(ref) : openDrafts[ref]
    }

    /// A network's open sign-in card, while he can still answer it.
    public func signInCard(for source: String) -> RequestForOwner? {
        let ask = self.ask("fix:signed-out/\(source)")
        return ask?.isAnswerable == true ? ask?.requestForOwner : nil
    }

    /// Prefer a local answer (including a closed parent from a stop) over a stale read or local remainder;
    /// otherwise prefer the host read over a local remainder once it lands.
    private func known(_ ref: String) -> RequestThreadItem? {
        if let answered = answeredAsks[ref] { return answered }
        if let local = localRemainders[ref] { return read.value?.ask(ref) ?? local }
        return read.value?.ask(ref) ?? pushedCards.cards.first { $0.ref == ref }
    }

    /// Only matter pages and their Ask pages fall back to matter checks. Routing still uses `ask`.
    public func askOnAMatter(_ ref: String) -> RequestThreadItem? {
        ask(ref) ?? matterChecks.values.lazy.flatMap(\.self).first { $0.ref == ref }
    }

    /// The checks `matter`'s newest read lists and the thread's doesn't, in place of those its last read did.
    public func keep(matterChecks requestsForOwner: [RequestForOwner], of matter: String) {
        matterChecks[matter] = requestsForOwner.filter { read.value?.ask($0.ref) == nil }.map(RequestThreadItem.init)
    }

    /// Only the checks of the matter pages `kept` (`LifeStore.matters`) stay.
    public func trimMatterChecks(to kept: some Collection<String>) {
        matterChecks = matterChecks.filter { kept.contains($0.key) }
    }

    /// Every known card across the host read, local answers, and local remainders, deduplicated by ref so no card
    /// can appear twice when a local remainder is closed or superseded before a host read lands.
    private var knownCards: [RequestThreadItem] {
        var seen = Set<String>()
        var out: [RequestThreadItem] = []
        for item in (read.value?.cards ?? []) + Array(answeredAsks.values) + Array(localRemainders.values)
        where seen.insert(item.ref).inserted {
            out.append(ask(item.ref) ?? item)
        }
        return out
    }

    /// A lookup, never a scan: every row, the composer and the withdrawn check ask it on each redraw of the thread.
    private func remainderChild(of ref: String) -> String? {
        read.value?.remainderChild(of: ref) ?? localRemainderByParent[ref]
    }

    /// The newest card standing in for `ref` (`replacedBy` or `remainderOf` child), or `ref` itself.
    public func latestRef(from ref: String) -> String {
        RequestThreadItem.latestRef(from: ref, ask: ask, remainderChild: remainderChild(of:))
    }

    /// Confirmed bubbles and stop reason from closed `remainderOf` ancestors of `ref`.
    public func remainderChain(of ref: String) -> RemainderChain? {
        ask(ref).flatMap { RemainderChain.of($0, ask: ask) }
    }

    /// Voices still to name; one answered leaves at once (`answeredAsks`, or queued while Life is out of reach).
    public var voiceAsks: [RequestThreadItem] {
        let pushed = pushedCards.cards.filter { $0.requestForOwner?.group == .voice && read.value?.ask($0.ref) == nil }
        return ((read.value?.voices ?? []) + pushed).filter {
            $0.isAnswerable && answeredAsks[$0.ref] == nil && !isQueued($0.ref)
        }
    }

    /// Who someone is, still to answer (a voice, a name, a guess), for the page that gathers these questions.
    public var whoAsks: [RequestThreadItem] {
        (read.value?.cards ?? []).filter {
            $0.isAnswerable && $0.requestForOwner?.isAboutWho == true && answeredAsks[$0.ref] == nil
                && !isQueued($0.ref)
        }
    }

    /// What Life needs set up or repaired: a broken one put off or not, any other while it is asked.
    public var fixes: [RequestForOwner] {
        (read.value?.cards ?? []).compactMap { card in
            guard let request = card.requestForOwner, request.group == .fix, !isQueued(card.ref),
                request.isBrokenSetup || card.isAnswerable
            else { return nil }
            return request
        }
    }

    /// Agents' questions and drafts in the thread at their own time: open requests wait inline, and once answered/sent
    /// they collapse in place into persistent receipt rows so the owner never loses track of what happened.
    /// Resolves to one live revision per chain; drops superseded, withdrawn, broken-setup, and discarded cards,
    /// never a draft his own message took the place of: it settles as answered.
    public func threadRows(isDiscarded: (RequestForOwner) -> Bool) -> [RequestThreadItem] {
        var seen = Set<String>()
        let candidates = knownCards
        func row(for item: RequestThreadItem) -> RequestThreadItem? {
            guard !isWithdrawn(item.ref) else { return nil }
            if item.isAnswerable {
                guard let card = item.requestForOwner,
                    card.isWaitingOnOwner == true,
                    card.replacedBy == nil,
                    !card.isBrokenSetup,
                    !isQueued(item.ref),
                    !isDiscarded(card)
                else { return nil }
                return item
            }
            guard
                item.ownMessage != nil
                    || (item.closed?.withdrawn == nil
                        && [.settled, .later, .scheduled, .underWay, .waitingOnSomeone].contains(item.state))
            else { return nil }
            let source = item.asked ?? item.requestForOwner
            guard source?.isBrokenSetup != true, source?.group != .voice else { return nil }
            return item
        }
        return candidates.compactMap { candidate in
            let liveRef = latestRef(from: candidate.ref)
            if let live = ask(liveRef), let drawn = row(for: live) {
                return seen.insert(drawn.ref).inserted ? drawn : nil
            }
            // Hide a closed root only when its remainder is really drawn; if the remainder was withdrawn or discarded,
            // fall back to the closed card itself (honest end of chain, never a Send).
            guard liveRef != candidate.ref, !candidate.isAnswerable, let fallback = row(for: candidate) else {
                return nil
            }
            return seen.insert(fallback.ref).inserted ? fallback : nil
        }
    }

    /// Whether `ref` is currently a live, answerable card in the main Life thread at `cardVersion`.
    public func canAnswerCardInThread(_ ref: String, cardVersion: String?) -> Bool {
        guard latestRef(from: ref) == ref, let live = ask(ref), live.isAnswerable,
            let card = live.requestForOwner, answeredAsks[ref] == nil, !isWithdrawn(ref), !isQueued(ref),
            replacedInView(ref) == nil
        else { return false }
        return cardVersion == nil || card.cardVersion == cardVersion
    }

    /// Whether `ref` is currently a live, inline-eligible draft in the main Life thread that the persistent composer can edit.
    public func canEditDraftInThread(_ ref: String, isDiscarded: (RequestForOwner) -> Bool) -> Bool {
        let liveRef = latestRef(from: ref)
        guard liveRef == ref, let live = ask(ref), let card = live.requestForOwner, answeredAsks[ref] == nil,
            replacedInView(ref) == nil
        else {
            return false
        }
        guard
            case .inlineDraft = ThreadRequestPresentation.evaluate(
                ask: live,
                latestRef: liveRef,
                isWithdrawn: isWithdrawn(ref),
                isQueued: isQueued(ref),
                isDiscarded: isDiscarded(card)
            )
        else { return false }
        return true
    }

    /// Whether a draft edit for `ref` is waiting for matter hand-back before committing (`waitForHandBackAndCommit`).
    public func isCommittingDraftEdit(_ ref: String) -> Bool {
        committingDraftSessions.values.contains(ref)
    }

    /// Whether `ask` has no in-flight save, hand-back commit, queued flush, draft send, or redraft blocking quiet
    /// thread dismissal.
    public func canDismissIndependentAppearance(
        _ ask: RequestThreadItem,
        isActionRunning: Bool = false,
        isAnsweringDraft: Bool = false,
        isRedrafting: Bool? = nil
    ) -> Bool {
        let liveRef = latestRef(from: ask.ref)
        let live = self.ask(liveRef) ?? ask
        let card = live.requestForOwner
        let redrafting = isRedrafting ?? (card?.isRedoing ?? false)
        guard !isActionRunning, !isAnsweringDraft, !redrafting else { return false }
        let refs = live.ref == ask.ref ? [live.ref] : [live.ref, ask.ref]
        return !refs.contains { ref in
            isSavingQueued(ref)
                || isCommittingDraftEdit(ref)
                || isSavingEdit(of: ref, cardVersion: card?.cardVersion)
                || savedEdits[ref]?.isTaken == false
                || sentChange(ref) != nil
        }
    }

    /// Quietly hides an independent `From Life` appearance for its current version and decision evidence without
    /// modifying the underlying request, authorization, badge or notifications. Preserves any in-progress thread draft
    /// edit while releasing the composer; refuses while a save, hand-back commit, send, or redraft is in flight.
    @discardableResult
    public func dismissIndependentAppearance(
        _ ask: RequestThreadItem,
        isActionRunning: Bool = false,
        isAnsweringDraft: Bool = false,
        isRedrafting: Bool? = nil
    ) -> Bool {
        guard
            canDismissIndependentAppearance(
                ask,
                isActionRunning: isActionRunning,
                isAnsweringDraft: isAnsweringDraft,
                isRedrafting: isRedrafting
            )
        else { return false }
        let liveRef = latestRef(from: ask.ref)
        let live = self.ask(liveRef) ?? ask
        guard dismissedAppearances.dismiss(live) else { return false }
        if draftEdits[live.ref]?.chat == nil { setAsideDraftEdit(live.ref) }
        if live.ref != ask.ref, draftEdits[ask.ref]?.chat == nil { setAsideDraftEdit(ask.ref) }
        saveDismissedAppearances()
        return true
    }

    /// Reverses quiet dismissal for `ref` if the pairing has not changed since dismissal.
    @discardableResult
    public func undoDismissIndependentAppearance(_ ref: String, pairing: Int) -> Bool {
        guard pairing == self.pairing else { return false }
        let liveRef = latestRef(from: ref)
        var removed = dismissedAppearances.undo(ref: ref)
        if liveRef != ref { removed = dismissedAppearances.undo(ref: liveRef) || removed }
        if removed { saveDismissedAppearances() }
        return removed
    }

    /// Whether `ask`'s independent `From Life` appearance is currently dismissed for its version and decision evidence.
    public func isIndependentAppearanceDismissed(_ ask: RequestThreadItem) -> Bool {
        dismissedAppearances.isDismissed(ask)
    }

    /// Refs among `asks` whose independent `From Life` appearance is currently dismissed.
    /// The older requests that `asks` replaced and this phone still holds: an answer listing one draws its replacement.
    public func replacedHere(by asks: [RequestThreadItem]) -> Set<String> {
        Set(
            asks.compactMap { ask in
                (ask.requestForOwner?.replaces ?? ask.asked?.replaces).flatMap {
                    latestRef(from: $0) == ask.ref ? $0 : nil
                }
            })
    }

    public func dismissedIndependentRefs(among asks: [RequestThreadItem]) -> Set<String> {
        Set(asks.filter { dismissedAppearances.isDismissed($0) }.map(\.ref))
    }

    private func saveDismissedAppearances() {
        restoreDismissedAppearancesIfNeeded()
        if restoredDismissedAppearances {
            cache?.storeJSON(dismissedAppearances, key: Self.dismissedAppearancesKey)
        }
    }

    /// Whether his answer to `ref` waits for Life to be back.
    public func isQueued(_ ref: String) -> Bool { queued.holds(ref) }

    /// How many requests wait on him now, less those he answered, discarded, or hid in Life: the app's badge.
    public func waitingCount(
        isDiscarded: (RequestForOwner) -> Bool,
        isHidden: (RequestForOwner) -> Bool = { _ in false }
    ) -> Int? {
        read.value.map { read in
            read.waiting.filter { item in
                !queued.holds(item.ref)
                    && item.requestForOwner.map { isDiscarded($0) || isHidden($0) } != true
            }.count
        }
    }

    /// What the thread shows him, with nothing over it, sent with his words: each turn (`entry:<id>`) and the cards under
    /// it, top to bottom, at most the lowest 20. Read when he asks, never while drawing.
    public func threadScreen() -> MainSessionScreen {
        let shown = shownRows.map(\.ref)
        var refs = readRowsInView().flatMap { row -> [String] in
            guard let turn = row.turn else {
                return shown.filter { ThreadTimeline.rowID(ofRequest: $0) == row.id }
            }
            return (turn.entry.map { ["entry:\($0)"] } ?? []) + turn.refs.filter(shown.contains)
        }
        refs = (refs + shown).reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
        return MainSessionScreen(tab: "thread", visible: refs.isEmpty ? nil : Array(refs.suffix(20)))
    }

    /// A thread row of the ask `ref` came on screen or left it.
    public func show(_ ref: String, row: UUID, isShown: Bool) {
        shownRows.removeAll { $0.row == row }
        if isShown { shownRows.append((ref, row)) }
    }

    /// Drop pushes adopted by the read. Keep unlisted answers and open matter checks.
    public func reconcile(_ read: ThreadRead, asked: Date) {
        // A check the thread now lists is the thread's: kept before its first read, it leaves the matter's.
        matterChecks = matterChecks.mapValues { $0.filter { read.ask($0.ref) == nil } }
        let onMatters = Set(matterChecks.values.flatMap { $0.map(\.ref) })
        pushedCards.reconcile(
            read, asked: asked,
            watching: openedAsks.cardRefs.map(latestRef(from:)).filter { !onMatters.contains($0) })
        for ref in Set(draftEdits.keys).union(keptEdits.keys) where isClosed(ref, in: read) {
            draftGone(ref)
        }
        // A name he is typing also ends when nothing knows its ask any more.
        if let naming,
            isClosed(naming, in: read)
                || (read.ask(naming) == nil && read.ask(latestRef(from: naming)) == nil && ask(naming) == nil)
        {
            (self.naming, namingWords) = (nil, "")
        }
        // ponytail: one Life reopens on its own reads settled until the next pairing; drop answeredAsks with #2224.
        answeredAsks = answeredAsks.filter { read.ask($0.key).map { $0.state == .needsYou } ?? true }
        localRemainders = localRemainders.filter { read.ask($0.key) == nil }
        keepOpenDrafts(read)
        // Safe bounded cleanup: drop dismissed signatures for requests that closed, moved, or changed evidence.
        let liveWaiting = read.waiting.compactMap { candidate -> RequestThreadItem? in
            let liveRef = RequestThreadItem.latestRef(from: candidate.ref) { read.ask($0) }
            guard let live = read.ask(liveRef),
                live.isAnswerable,
                !isWithdrawn(liveRef),
                let card = live.requestForOwner,
                card.replacedBy == nil,
                !card.isBrokenSetup,
                answeredAsks[live.ref] == nil,
                !isQueued(live.ref)
            else { return nil }
            return live
        }
        if dismissedAppearances.prune(liveAsks: liveWaiting) {
            saveDismissedAppearances()
        }
    }

    /// Whether `ref` closed in `read`: withdrawn, or it or its newest card no longer answerable.
    private func isClosed(_ ref: String, in read: ThreadRead) -> Bool {
        isWithdrawn(ref) || [read.ask(ref), read.ask(latestRef(from: ref))].contains { $0?.isAnswerable == false }
    }

    /// Hold the tapped card unless a newer thread read confirmed it absent.
    @discardableResult
    public func hold(_ ask: RequestThreadItem, at: Date) -> Bool {
        if ask.isAnswerable, ask.requestForOwner?.draft != nil { openDrafts[ask.ref] = ask }
        return pushedCards.hold(ask, at: at)
    }

    /// Whether a later thread read confirmed the pushed card or its replacement absent.
    public func isWithdrawn(_ ref: String) -> Bool {
        pushedCards.withdrawn.contains(latestRef(from: ref)) || pushedCards.withdrawn.contains(ref)
    }

    /// The card a notification matching the current pairing names: the latest read's, a held push or the notification's own.
    /// Writes nothing, so a view may ask while it draws: a write there redraws it without end (watchdog, 22 Dec 2026).
    public func askNamed(
        pushId: String, kept: String?, origin: String?, client: String? = nil, pairedWith: PairingTarget?
    ) -> RequestThreadItem? {
        if PairingStamp(life: origin, client: client).isMismatched(pairedWith) { return nil }
        let isNamed = { (item: RequestThreadItem) in item.requestForOwner?.pushId == pushId }
        return read.value?.cards.first(where: isNamed) ?? pushedCards.cards.first(where: isNamed)
            ?? OwnerRequestNotification.decodeRequestForOwner(
                kept, pushId: pushId, life: origin, client: client, pairedWith: pairedWith
            ).map(RequestThreadItem.init(requestForOwner:))
    }

    /// `askNamed`, held from `at` so the card stays when a read lacks it.
    public func notifiedAsk(
        pushId: String, kept: String?, origin: String?, client: String? = nil,
        pairedWith: PairingTarget?, at: Date, clearNaming: Bool = true
    ) -> RequestThreadItem? {
        if PairingStamp(life: origin, client: client).isMismatched(pairedWith) { return nil }
        if clearNaming, let naming, ask(naming)?.requestForOwner?.pushId != pushId { self.naming = nil }
        guard let named = askNamed(pushId: pushId, kept: kept, origin: origin, client: client, pairedWith: pairedWith)
        else { return nil }
        // A push already held keeps the time of its own lookup.
        let isInRead = read.value?.cards.contains { $0.ref == named.ref } == true
        if isInRead || !pushedCards.cards.contains(where: { $0.ref == named.ref }) { pushedCards.hold(named, at: at) }
        return named
    }
}
