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
    public private(set) var queued = QueuedAnswers()
    /// The ref whose queued answer is actively in flight to Life during `flush`; Cancel is disabled while it sends.
    public private(set) var flushingRef: String?
    /// Refs whose queued answer was reported `.running` by `flush` so Cancel stays hidden while that send lands.
    private var inFlightQueuedRefs: Set<String> = []

    /// True while a queued answer for `ref` is actively sending (either in `flush` or already `.running`).
    public func isSavingQueued(_ ref: String) -> Bool {
        flushingRef == ref || inFlightQueuedRefs.contains(ref)
    }
    /// Whether the queued answer row of `ref` shows it going (a spinner, "Saving…", no Cancel): its flush is sending
    /// it, or its answer is running. Every place that draws a queued answer reads it here: the card page and every
    /// draft card (the matter page, the chat page).
    public func isSendingQueued(_ ref: String, isAnswerRunning: Bool) -> Bool {
        isSavingQueued(ref) || isAnswerRunning
    }
    /// What the last flush of `queued` did, said once in the notice that settles: how many went, how many were dropped.
    public var caughtUp: Catchup?
    /// Reuse the tap key after a dropped connection so a retry cannot send twice.
    public var taps = AnswerTaps()
    /// The Ask pages mounted now and what the field may target on each.
    private var openedAsks = OpenedCards()

    /// Only the top mounted Ask page can be targeted. While loading or after closing it hides every page beneath it.
    public func openRef(onTop pages: [UUID]) -> String? {
        pages.last { openedAsks[$0] != nil }.flatMap(openedAsk(for:))
    }

    /// Registers a newly mounted Ask page.
    public func registerOpenedAsk(id: UUID, isCard: Bool = true) { openedAsks.register(id, isCard: isCard) }

    /// Ignore dismissed pages. Clearing a target ends its draft and naming session.
    public func changeOpenedAsk(id: UUID, _ change: CardViewResolution.OpenedAskChange) {
        let before = openedAsks.change(id, change)
        guard change == .clear || change == .unresolve, let ref = before else { return }
        if change == .clear || draftEdits[ref]?.chat == nil { setAsideDraftEdit(ref) }
        if naming == ref { (naming, namingWords) = (nil, "") }
    }

    /// Removes `id` on dismissal so any card underneath regains focus.
    public func closeOpenedAsk(id: UUID) {
        resolutions[id] = nil
        openedAsks.remove(id)
        pushedCards.pruneWithdrawn(keeping: Set(openedAsks.cardRefs.map(latestRef(from:))))
    }

    /// Reconciles mounted Ask pages on Life's stack: closes dismissed pages and ends naming or Life-field
    /// draft edits (releasing their Matter hold) only when their owning page is no longer mounted.
    public func reconcileMountedAskPages(mountedIDs: Set<UUID>, mountedRefs: Set<String>) {
        for id in openedAsks.ids where !mountedIDs.contains(id) {
            closeOpenedAsk(id: id)
        }
        if let naming, !mountedRefs.contains(naming) {
            self.naming = nil
            self.namingWords = ""
        }
        if let edit = draftEdit(), edit.isAnsweringCard || !mountedRefs.contains(edit.ref) {
            setAsideDraftEdit(edit.ref)
        }
    }

    /// The resolved ref for a specific mounted Ask presentation `id`, or `nil` once settled, withdrawn, or closed.
    public func openedAsk(for id: UUID) -> String? {
        guard let page = openedAsks[id], !page.isSettled, let ref = page.ref, !(page.isCard && isClosedCard(ref))
        else { return nil }
        return ref
    }

    /// What Ask page `id` shows, answered or withdrawn too, by the card that replaced it; `nil` on "Already handled".
    public func shownAsk(for id: UUID) -> String? {
        openedAsks[id]?.ref.map(latestRef(from:))
    }

    private func isClosedCard(_ ref: String) -> Bool {
        isWithdrawn(ref) || ask(latestRef(from: ref))?.isAnswerable == false
    }

    /// Whether the mounted overlay `id` has settled ("Already handled") or its card was withdrawn or closed.
    public func isOpenedAskSettled(id: UUID) -> Bool {
        guard let page = openedAsks[id] else { return false }
        return page.isSettled || (page.isCard && (page.ref.map(isClosedCard) ?? false))
    }
    /// The thread's rows on screen, top to bottom, each turn with its entry: read when he asks (`threadScreen`).
    @ObservationIgnored public var readRowsInView: @MainActor () -> [(id: UUID, turn: ThreadEntry?)] = { [] }
    /// The cards on screen. Distinct row IDs allow repeated refs. Only outgoing context uses this scroll state.
    @ObservationIgnored private var shownRows: [(ref: String, row: UUID)] = []
    /// Voice or person being named, with the words entered in Ask Life.
    public var naming: String?
    public var namingWords = ""
    /// The voices he answered since the app started, oldest first, one per voice: the list's "Named just now".
    public private(set) var namedVoices: [NamedVoice] = []
    /// One edit per request and field. A manual edit holds its matter until all changed bubbles are released.
    public private(set) var draftEdits: [String: OpenDraftEdit] = [:]

    /// One draft edit as it is open.
    public struct OpenDraftEdit: Equatable, Sendable {
        public fileprivate(set) var edit: DraftEdit
        /// Where it is open: a chat page's field, or nil for Life's.
        public fileprivate(set) var chat: ChatPageTarget?
        /// Moves between fields preserve this ID. Reopening changes it to fence out stale submissions.
        public let session: UUID
        /// Every message of the draft as he has it; the field holds `edit.bubble`'s. Kept until he leaves or it is saved.
        public fileprivate(set) var bubbles: [ComposerBubble]
        /// What he writes goes in the chat's language.
        public fileprivate(set) var isTranslated = false
        fileprivate var submission: DraftEditSubmission {
            DraftEditSubmission(session: session, edit: edit, bubbles: bubbles, isTranslated: isTranslated)
        }
        fileprivate var active: Int? { bubbles.indices.contains(edit.bubble) ? edit.bubble : nil }

        /// Message `i` as Life drafted it.
        fileprivate mutating func restore(_ i: Int) {
            guard case .byHand(let original) = edit.kind, original.indices.contains(i) else { return }
            bubbles[i] = ComposerBubble(drafted: original[i])
        }

        /// Leaving the message in the field: one he had emptied is as it was.
        fileprivate mutating func restoreEmptied() {
            guard let active, bubbles[active].words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return
            }
            restore(active)
        }

        /// The messages he changed in `mine`, over the ones here, but for those in `newer`. One the draft no longer has
        /// joins its last.
        fileprivate mutating func takeBack(_ mine: DraftEditSubmission, except newer: [Int] = []) {
            let mine = chat == nil ? mine.untranslated : mine
            for i in mine.changed where !newer.contains(i) {
                if bubbles.indices.contains(i) {
                    bubbles[i] = mine.bubbles[i]
                } else if let last = bubbles.indices.last {
                    bubbles[last].words += "\n" + mine.bubbles[i].words
                }
            }
            if !mine.changed.isEmpty { isTranslated = mine.isTranslated }
        }

        /// The draft reads otherwise now: his changes stand over its new words.
        fileprivate mutating func follow(_ words: [String], cardVersion: String) {
            edit.cardVersion = cardVersion
            guard edit.isByHand, edit.kind != .byHand(original: words) else { return }
            let mine = submission
            edit.kind = .byHand(original: words)
            edit.bubble = max(0, min(edit.bubble, words.count - 1))
            bubbles = words.map { ComposerBubble(drafted: $0) }
            takeBack(mine)
        }
    }

    // Until Life has them, the words he wrote in a draft are here and nowhere else: open in a field (`draftEdits`), on
    // their way (`savedEdits`, `asked`), or set aside when their field went to something else (`keptEdits`,
    // `heldChanges`). No caller puts any back.

    /// A hand edit Life was given: what the draft shows until a read brings the version it made.
    private struct SavedEdit {
        let submission: DraftEditSubmission
        let chat: ChatPageTarget?
        let words: [ComposerBubble.Outgoing]
        /// The version it made, once Life says it.
        var made: String?
        var isTaken = false
        /// A page shows another version than the one he edited.
        var isReplaced = false
    }
    private var savedEdits: [String: SavedEdit] = [:]
    /// The change he asked of Life, on its way.
    private var asked: (submission: DraftEditSubmission, chat: ChatPageTarget?)?
    /// His hand edits left unsaved, by card: back when he writes in that draft again.
    private var keptEdits: [String: DraftEditSubmission] = [:]
    /// What he had begun asking Life to change, by card: back when he asks again.
    private var heldChanges: [String: String] = [:]
    private var heldAnswers: [String: String] = [:]
    /// The version of each card he left to choose its calendar: his words for it follow to the next one.
    private var calendarSteps: [String: String] = [:]
    /// What he wrote in a draft that went meanwhile, by chat: shown over its composer to copy, never put in it.
    public private(set) var strandedEdits: [ChatPageTarget: String] = [:]

    /// The draft edit open in a field (`chat`, nil for Life's).
    public func draftEdit(in chat: ChatPageTarget? = nil) -> DraftEdit? { openDraftEdit(in: chat)?.edit }

    public func composerRef(onMatter requests: [RequestForOwner]) -> String? {
        if let edit = draftEdit(), edit.isAnsweringCard {
            guard requests.contains(where: { latestRef(from: $0.ref) == edit.ref }),
                let live = askOnAMatter(edit.ref)?.requestForOwner, live.cardVersion == edit.cardVersion
            else { return nil }
            return edit.ref
        }
        return requests.first { $0.draft != nil && ($0.reviewFiles ?? []).isEmpty }?.ref
    }

    public func activeCardAnswer(_ ref: String) -> DraftEdit? {
        guard let open = draftEdits[ref], open.chat == nil, open.edit.isAnsweringCard else { return nil }
        return open.edit
    }

    /// Whether he is editing card `ref` in the field this place shows (`chat`, nil for Life's): an edit left open in
    /// another field is not this one's, so it never holds this place's Send.
    public func isEditingDraft(_ ref: String, in chat: ChatPageTarget? = nil) -> Bool {
        draftEdit(in: chat)?.ref == ref
    }

    /// The field's words while a draft edit is open there: the message he edits, or what to change; empty when none is.
    public func draftEditWords(in chat: ChatPageTarget? = nil) -> String {
        openDraftEdit(in: chat).flatMap { open in open.active.map { open.bubbles[$0].words } } ?? ""
    }

    /// He typed in the field while a draft edit is open there.
    public func setDraftEditWords(_ words: String, in chat: ChatPageTarget? = nil) {
        guard let open = openDraftEdit(in: chat), let i = open.active else { return }
        draftEdits[open.edit.ref]?.bubbles[i].words = words
    }

    /// Every message of the draft he edits in a field, for its translation.
    public func draftEditBubbles(in chat: ChatPageTarget? = nil) -> [ComposerBubble] {
        openDraftEdit(in: chat)?.bubbles ?? []
    }
    public func setDraftEditBubble(_ i: Int, _ bubble: ComposerBubble, in chat: ChatPageTarget? = nil) {
        guard let open = openDraftEdit(in: chat), open.bubbles.indices.contains(i) else { return }
        draftEdits[open.edit.ref]?.bubbles[i] = bubble
    }
    public func setDraftEditTranslated(_ isTranslated: Bool, in chat: ChatPageTarget? = nil) {
        guard let open = openDraftEdit(in: chat), open.isTranslated != isTranslated else { return }
        draftEdits[open.edit.ref]?.isTranslated = isTranslated
    }

    /// Another message of the draft he edits comes into the field; what he wrote in the last one stays, unless he had
    /// emptied it: that one is as it was.
    public func editDraftBubble(_ i: Int, in chat: ChatPageTarget? = nil) {
        guard var open = openDraftEdit(in: chat), open.edit.isByHand, open.bubbles.indices.contains(i) else { return }
        if open.active != i { open.restoreEmptied() }
        open.edit.bubble = i
        draftEdits[open.edit.ref] = open
    }

    /// ✕ over the field: the message there is as it was. The edit ends unless he changed others: those are for the caller
    /// to save.
    public func undoDraftBubble(in chat: ChatPageTarget? = nil) {
        guard var open = openDraftEdit(in: chat) else { return }
        open.restore(open.edit.bubble)
        if open.submission.changed.isEmpty {
            cancelDraftEdit(in: chat)
        } else {
            draftEdits[open.edit.ref] = open
        }
    }

    /// The words the draft `ref` shows in place of the ones read: his edit open in this place's field, as he types, then
    /// the one on its way to Life until its version is read. Nil: as read.
    public func editedWords(of ref: String, cardVersion: String?, in chat: ChatPageTarget? = nil)
        -> [ComposerBubble.Outgoing]?
    {
        if let open = draftEdits[ref], open.chat == chat, open.edit.isByHand {
            return open.bubbles.map { $0.shown(isTranslated: open.isTranslated) }
        }
        return isSavingEdit(of: ref, cardVersion: cardVersion) ? savedEdits[ref]?.words : nil
    }

    /// His edit of the draft at this version is on its way: its Send waits for the version it makes.
    public func isSavingEdit(of ref: String, cardVersion: String?) -> Bool {
        savedEdits[ref].map { $0.submission.edit.cardVersion == cardVersion } ?? false
    }

    /// A page shows the draft `ref` at `cardVersion`, reading `words`: an edit saved over an older version stands in for
    /// it no more. The edit open in a field goes on over these words, so Done names a version Life takes.
    public func draftShown(_ ref: String, words: [String], cardVersion: String) {
        guard !isSavingEdit(of: ref, cardVersion: cardVersion) else { return }
        savedEdits[ref]?.isReplaced = true
        dropReplaced(ref)
        guard !words.isEmpty, var open = draftEdits[ref], open.edit.cardVersion != cardVersion else { return }
        if open.edit.isAnsweringCard {
            setAsideDraftEdit(ref)
            return
        }
        open.follow(words, cardVersion: cardVersion)
        draftEdits[ref] = open
    }

    /// A card's version changed or it is no longer answerable: an open card-answer bar closes and sets its words aside.
    /// `hasCalendar`: its event has one now. Any other change while he was choosing keeps his words with the old version.
    public func cardVersionChanged(_ ref: String, cardVersion: String?, hasCalendar: Bool = false) {
        if let open = draftEdits[ref], open.edit.isAnsweringCard,
            cardVersion == nil || open.edit.cardVersion != cardVersion
        {
            setAsideDraftEdit(ref)
        }
        guard let cardVersion, let left = calendarSteps[ref], left != cardVersion else { return }
        calendarSteps[ref] = nil
        guard hasCalendar else { return }
        let (prefix, old) = ("\(ref):answer:", ":\(left.utf8.count):\(left)")
        for (key, words) in heldAnswers where key.hasPrefix(prefix) && key.hasSuffix(old) {
            heldAnswers[key] = nil
            heldAnswers[String(key.dropLast(old.count)) + ":\(cardVersion.utf8.count):\(cardVersion)"] = words
        }
    }

    /// He leaves card `ref` to choose its calendar, which changes its version: what he wrote for it is still his answer.
    public func choosesCalendar(_ ref: String, cardVersion: String?) { calendarSteps[ref] = cardVersion }

    /// A refusal leaves the exact submitted text editable. A later receipt cannot clear a different answer.
    @discardableResult
    public func settleCardAnswer(
        _ submission: DraftEditSubmission, request: AnswerRequest, as outcome: ActionState<ActionProof>
    ) -> Bool {
        guard outcome.isConfirmed(isSend: false) || queued.entry(for: request.ref)?.request == request,
            captureDraftEditSubmission() == submission
        else { return false }
        endDraftEdit(request.ref)
        return true
    }

    /// The microphone finished after he closed this answer or opened another one.
    public func holdTranscript(_ words: String, for key: String) {
        let previous = heldAnswers[key] ?? ""
        heldAnswers[key] = previous.isEmpty ? words : previous + " " + words
    }

    private func dropReplaced(_ ref: String) {
        if let saved = savedEdits[ref], saved.isTaken, saved.isReplaced { savedEdits[ref] = nil }
    }

    private func openDraftEdit(in chat: ChatPageTarget?) -> OpenDraftEdit? {
        draftEdits.values.first { $0.chat == chat }
    }

    /// Captures a field's edit session and exact visible words at Send tap time.
    public func captureDraftEditSubmission(in chat: ChatPageTarget? = nil) -> DraftEditSubmission? {
        openDraftEdit(in: chat)?.submission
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
    /// Each matter's take for his open hand edits: by the first naming it, released when the last ends.
    @ObservationIgnored private var matterTakes: [String: MatterHoldLease.Take] = [:]
    /// Sessions awaiting hand-back cannot reacquire a hold or be dismissed during submission.
    private var committingDraftSessions: [UUID: String] = [:]
    private var pushedCards = PushedCards()
    /// Keep answered rows settled in place even after Life drops its own requests from the read.
    private var answeredAsks: [String: RequestThreadItem] = [:] { didSet { indexLocalRemainders() } }
    /// Only the matter page supplies ending checks and hidden your-move cards absent from the thread.
    private var matterChecks: [String: [RequestThreadItem]] = [:]
    private var isFlushing = false
    /// Bumped by `startOver`: work begun under an earlier pairing (a flush, an answer's settling) touches nothing after.
    public private(set) var pairing = 0
    private let cache: ReadCache?
    @ObservationIgnored private var restoredQueue = false
    @ObservationIgnored private var restoredDismissedAppearances = false
    private static let queuedKey = "queued_answers"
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
        calendarSteps = [:]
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
    private var localRemainders: [String: RequestThreadItem] = [:] { didSet { indexLocalRemainders() } }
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

    // MARK: Answers

    /// An answer settles the card only if Life confirmed it and the request leaves nothing open.
    public static func settles(by request: AnswerRequest, as state: ActionState<ActionProof>) -> Bool {
        state.isConfirmed(isSend: false) && !request.leavesOpen
    }

    /// `shown` as he left it, settled by `request` at `at`, until Life's read says otherwise.
    public func keepAnswered(_ shown: RequestThreadItem, by request: AnswerRequest, at: Date, pairing: Int) {
        guard pairing == self.pairing else { return }
        inFlightQueuedRefs.remove(shown.ref)
        localRemainders.removeValue(forKey: shown.ref)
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
        namedVoices.removeAll { $0.ref == ref }
        matterChecks = matterChecks.mapValues {
            $0.map { $0.ref == ref ? $0.requestForOwner.map(RequestThreadItem.init(requestForOwner:)) ?? $0 : $0 }
        }
    }

    /// His answer kept for when Life (`origin`, `clientID`) is back, under its tap's key.
    public func queue(_ request: AnswerRequest, origin: URL, clientID: String, at: Date) {
        queued.add(request, key: taps.key(for: request), origin: origin, clientID: clientID, at: at)
        saveQueued()
    }

    /// Cancels a queued answer taken while out of reach so the card returns to its choices (SHARED-RULES §5).
    /// Ignored if that entry is already saving (`isSavingQueued(ref)`) so the card never reopens while its send lands.
    public func cancelQueued(_ ref: String) {
        guard !isSavingQueued(ref), queued.holds(ref) else { return }
        queued.remove(ref)
        namedVoices.removeAll { $0.ref == ref }
        saveQueued()
    }

    /// Flush in order by tap key. Drop stale or unpaired answers, retry only failures without an effect.
    public func flush(
        origin: URL, clientID: String, now: () -> Date = Date.init,
        send: (QueuedAnswers.Entry) async -> ActionState<ActionProof>
    ) async {
        restoreQueuedIfNeeded()
        guard cache == nil || restoredQueue, !isFlushing, !queued.entries.isEmpty else { return }
        isFlushing = true
        defer {
            flushingRef = nil
            isFlushing = false
        }
        var (sent, dropped) = (0, 0)
        let pairing = pairing
        for entry in queued.entries {
            let ref = entry.request.ref
            // Re-check live queue state and tap key before sending: the owner may have cancelled or replaced this entry
            // while an earlier queued answer was awaiting Life's reply.
            guard queued.holds(ref), queued.entry(for: ref)?.key == entry.key else { continue }
            let expired: Bool = entry.request.until.map { (Date(wire: $0) ?? .distantPast) <= now() } ?? false
            guard !expired, entry.origin == origin, !entry.clientID.isEmpty, entry.clientID == clientID else {
                queued.remove(ref)
                dropped += 1
                continue
            }
            flushingRef = ref
            let (shown, state) = (ask(ref), await send(entry))
            if flushingRef == ref { flushingRef = nil }
            // Another Life, or none, since this one went: nothing of the old queue touches the new one.
            guard pairing == self.pairing else { return }
            if let shown, Self.settles(by: entry.request, as: state) {
                keepAnswered(shown, by: entry.request, at: entry.at, pairing: pairing)
            }
            switch state {
            case .succeeded:
                inFlightQueuedRefs.remove(ref)
                sent += 1
            case .running:
                // Keep the entry in the saving state so Cancel cannot reappear while the in-flight send lands.
                inFlightQueuedRefs.insert(ref)
                continue
            case .failed(let failure, _) where failure.retry == .allowed && failure.mayHaveHappened == false:
                inFlightQueuedRefs.remove(ref)
                continue
            default:
                inFlightQueuedRefs.remove(ref)
                dropped += 1
            }
            if queued.entry(for: ref)?.key == entry.key { queued.remove(ref) }
        }
        saveQueued()
        if sent + dropped > 0 { caughtUp = Catchup(sent: sent, dropped: dropped) }
    }

    private func saveQueued() {
        restoreQueuedIfNeeded()
        if restoredQueue { cache?.storeJSON(queued, key: Self.queuedKey) }
    }

    // MARK: Naming

    /// Starts naming who `requestForOwner` is about: the Ask Life field becomes the search.
    public func startNaming(_ requestForOwner: RequestForOwner) {
        (namingWords, naming) = ("", requestForOwner.ref)
    }

    /// End naming: the field stops searching people.
    public func endNaming() {
        (naming, namingWords) = (nil, "")
    }

    /// A voice's answer Life took or kept for later, remembered for the list, replacing an earlier answer to the same
    /// voice; never before it was taken, so an answer Life refused is never shown as named.
    public func named(_ requestForOwner: RequestForOwner, who: String?) {
        guard let who, requestForOwner.group == .voice else { return }
        let heard = requestForOwner.clips.max { ($0.at ?? .distantPast) < ($1.at ?? .distantPast) }
        namedVoices.removeAll { $0.ref == requestForOwner.ref }
        namedVoices.append(NamedVoice(ref: requestForOwner.ref, who: who, heard: heard))
    }

    /// Suggest likely matches first, exclude the owner and allow a new person for an unmatched name.
    public func namingPeople(for requestForOwner: RequestForOwner, among people: PeopleList?) -> (
        suggested: [Party], others: [Party], newName: String?
    ) {
        let words = namingWords.trimmingCharacters(in: .whitespacesAndNewlines)
        // Close people head the list and come again under their letter: each once.
        var seen = Set<String>()
        let everyone = (people?.sections(kind: .people, query: words).flatMap(\.rows).map(\.party) ?? [])
            .filter { seen.insert($0.ref).inserted }
        let suggested = requestForOwner.namingSuggestions.filter {
            !$0.isOwner && (words.isEmpty || $0.name.localizedStandardContains(words))
        }
        let others = Array(
            requestForOwner.peopleToPick(among: everyone).dropFirst(requestForOwner.namingSuggestions.count))
        let isNamed = (suggested + others).contains { $0.name.localizedCaseInsensitiveCompare(words) == .orderedSame }
        return (suggested, others, words.isEmpty || isNamed ? nil : words)
    }

    /// While naming, Send picks an exact match or proposes a new person. Otherwise it returns nil.
    public func typedName(among people: PeopleList?) -> (
        requestForOwner: RequestForOwner, answer: AnswerRequest?, who: String
    )? {
        guard let ref = naming, let requestForOwner = ask(ref)?.requestForOwner else { return nil }
        let (suggested, others, newName) = namingPeople(for: requestForOwner, among: people)
        if let newName { return (requestForOwner, requestForOwner.answer(naming: .name(newName)), newName) }
        let words = namingWords.trimmingCharacters(in: .whitespacesAndNewlines)
        let match = (suggested + others).first { $0.name.localizedCaseInsensitiveCompare(words) == .orderedSame }
        return match.map { (requestForOwner, requestForOwner.answer(naming: .person($0.ref)), $0.name) }
    }

    // MARK: Draft edit

    /// An edit of the same words already open is the same one, wherever it was: it moves here with its words, session and
    /// hold, on this card version and message. Any other edit in the destination is set aside, its words kept.
    /// Manual edits share one hold per matter until the last edit ends.
    public func beginDraftEdit(_ edit: DraftEdit, in chat: ChatPageTarget? = nil) {
        if let other = draftEdit(in: chat), other.ref != edit.ref { setAsideDraftEdit(other.ref) }
        var edit = edit
        // The page still shows the version his last Done replaced: this edit is of the one it made.
        if !edit.isAnsweringCard, isSavingEdit(of: edit.ref, cardVersion: edit.cardVersion),
            let made = savedEdits[edit.ref]?.made
        {
            edit.cardVersion = made
        }
        if var open = draftEdits[edit.ref], open.edit.kind == edit.kind,
            !edit.isAnsweringCard || open.edit.cardVersion == edit.cardVersion
        {
            // Life's field translates nothing: what each message says goes there as his words.
            if chat == nil { (open.bubbles, open.isTranslated) = (open.submission.untranslated.bubbles, false) }
            (open.chat, open.edit) = (chat, edit)
            draftEdits[edit.ref] = open
            return
        }
        setAsideDraftEdit(edit.ref)
        let isHeld = edit.matter.map(isHolding) ?? false
        let bubbles =
            switch edit.kind {
            case .byHand(let original): original.map { ComposerBubble(drafted: $0) }
            case .byWords, .toWrite: [ComposerBubble(words: heldChanges.removeValue(forKey: edit.ref) ?? "")]
            case .answeringCard:
                [ComposerBubble(words: heldAnswers.removeValue(forKey: edit.composerKey) ?? "")]
            }
        var open = OpenDraftEdit(edit: edit, chat: chat, session: UUID(), bubbles: bubbles)
        if edit.isByHand, let kept = keptEdits.removeValue(forKey: edit.ref) { open.takeBack(kept) }
        draftEdits[edit.ref] = open
        guard edit.isByHand, let matter = edit.matter, !isHeld else { return }
        matterTakes[matter] = lease.reuse(matter, pairing: pairing) ?? takeMatter(matter, pairing: pairing)
    }

    /// From his own writing to asking Life for a change. What he changed is Life's to change too, so it is saved first:
    /// the submission to save, the ask opening once that is on its way; nil when it opened at once.
    public func askForChange(_ edit: DraftEdit, in chat: ChatPageTarget? = nil) -> DraftEditSubmission? {
        guard var open = openDraftEdit(in: chat), open.edit.ref == edit.ref, open.edit.isByHand else {
            beginDraftEdit(edit, in: chat)
            return nil
        }
        open.restoreEmptied()
        draftEdits[edit.ref] = open
        guard !open.submission.changed.isEmpty else {
            beginDraftEdit(edit, in: chat)
            return nil
        }
        var submission = open.submission
        submission.next = edit
        return submission
    }

    /// The field leaves this edit for something else, or its draft for a discard he may undo: his unsaved words wait until
    /// he comes back to it.
    public func setAsideDraftEdit(_ ref: String) {
        guard var open = draftEdits[ref] else { return }
        open.restoreEmptied()
        switch open.edit.kind {
        case .answeringCard:
            let words = open.bubbles.first?.words ?? ""
            heldAnswers[open.edit.composerKey] = words.isEmpty ? nil : words
        case .byWords, .toWrite:
            heldChanges[ref] = open.bubbles.first?.words
        case .byHand:
            if !open.submission.changed.isEmpty { keptEdits[ref] = open.submission }
        }
        endDraftEdit(ref)
    }

    /// Life did not take his edit. Still writing in that draft, what he saved joins what he writes now, all unsaved
    /// again; else it opens again as he had it, or waits when its field holds another draft.
    private func putBack(_ saved: SavedEdit) {
        let (mine, ref) = (saved.submission, saved.submission.edit.ref)
        if var open = draftEdits[ref], open.edit.isByHand {
            let newer = open.submission.changed
            open.takeBack(mine, except: newer)
            // Begun over the words Life refused: they are his, not the draft's.
            if open.edit.cardVersion == mine.edit.cardVersion {
                open.edit = DraftEdit(
                    ref: ref, title: open.edit.title, matter: open.edit.matter, kind: mine.edit.kind,
                    cardVersion: mine.edit.cardVersion, bubble: open.edit.bubble)
            }
            draftEdits[ref] = open
            return
        }
        keptEdits[ref] = mine
        if draftEdit(in: saved.chat).map({ $0.ref == ref }) ?? true { beginDraftEdit(mine.edit, in: saved.chat) }
    }

    /// Life did not take the change he asked for: it opens again with his words, or waits when the field is taken.
    public func putBackChange(_ mine: DraftEditSubmission, in chat: ChatPageTarget? = nil) {
        heldChanges[mine.edit.ref] = mine.words.first
        if draftEdit(in: chat) == nil { beginDraftEdit(mine.edit, in: chat) }
    }

    /// Whether an open hand edit names `matter`: its hold is his.
    private func isHolding(_ matter: String) -> Bool {
        draftEdits.values.contains { $0.edit.isByHand && $0.edit.matter == matter }
    }

    /// After hand-back, acquire only for the same pairing and take with a manual edit still awaiting work.
    private func takeMatter(_ matter: String, pairing startPairing: Int) -> MatterHoldLease.Take {
        lease.take(matter, pairing: startPairing) { [weak self] token in
            guard let self else { return false }
            return startPairing == pairing && matterTakes[matter]?.token == token && isHolding(matter)
                && !draftEdits.values.contains {
                    $0.edit.matter == matter && self.committingDraftSessions[$0.session] != nil
                }
        }
    }

    /// Leaves the edit open in a field (`chat`, nil for Life's). For a card answer, words are set aside so tapping
    /// that answer again restores them.
    public func cancelDraftEdit(in chat: ChatPageTarget? = nil) {
        guard let edit = draftEdit(in: chat) else { return }
        if edit.isAnsweringCard {
            setAsideDraftEdit(edit.ref)
            return
        }
        (heldChanges[edit.ref], keptEdits[edit.ref]) = (nil, nil)
        endDraftEdit(edit.ref)
    }

    /// The draft `ref` went (sent, removed, replaced by another) while he wrote in it: the edit closes. What he wrote in a
    /// chat's composer waits in `strandedEdits`, never among the words he can send.
    public func draftGone(_ ref: String) {
        keptEdits[ref] = nil
        guard let open = draftEdits[ref] else { return }
        if let chat = open.chat {
            let mine = open.submission
            let words = (mine.edit.isByHand ? mine.changed.map { mine.words[$0] } : mine.words)
                .joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            strand(words, in: chat)
        }
        endDraftEdit(ref)
    }

    /// What he wrote for a draft that went, kept to copy.
    public func strand(_ words: String, in chat: ChatPageTarget) {
        if !words.isEmpty { strandedEdits[chat] = words }
    }

    /// He copied the words of an edit whose draft went, or let them go.
    public func forgetStrandedEdit(in chat: ChatPageTarget) { strandedEdits[chat] = nil }

    /// The draft `ref` is discarded, its Undo over: nothing he wrote in it comes back, even if a save on its way fails.
    public func forgetDraftEdit(_ ref: String) {
        (heldChanges[ref], keptEdits[ref], savedEdits[ref]) = (nil, nil, nil)
        let prefix = "\(ref):"
        heldAnswers = heldAnswers.filter { !$0.key.hasPrefix(prefix) }
        if asked?.submission.edit.ref == ref { asked = nil }
        endDraftEdit(ref)
    }

    /// Release only the final manual edit’s acquired hold, on the same pairing and without a newer edit.
    private func endDraftEdit(_ ref: String) {
        guard let open = draftEdits.removeValue(forKey: ref), open.edit.isByHand, let matter = open.edit.matter,
            !isHolding(matter), let take = matterTakes.removeValue(forKey: matter)
        else { return }
        lease.release(take, of: matter) { [weak self] in self?.matterTakes[matter]?.token == take.token }
    }

    /// His words sent from a field (`chat`, nil for Life's; `text`, the field's own text when given): by hand, one
    /// answer saving every message he changed; by words, what to change, kept as `sentChange` until
    /// `changeSettled`. Nil when a bubble is empty, when another answer is already running on the card (`isCardBusy`),
    /// or when a hand edit is unchanged (handed back, as Cancel).
    public func commitDraftEdit(_ text: String? = nil, in chat: ChatPageTarget? = nil, isCardBusy: Bool = false)
        -> AnswerRequest?
    {
        draftEdit(in: chat).flatMap { commitDraftEdit($0.ref, text: text, isCardBusy: isCardBusy) }
    }

    /// Commit only the session and text seen at Send. A newer edit remains open.
    private func commitDraftEdit(
        _ ref: String, text: String?, isCardBusy: Bool, expected: DraftEditSubmission? = nil
    ) -> AnswerRequest? {
        guard !isCardBusy, var open = draftEdits[ref] else { return nil }
        if let expected, expected.session != open.session || expected.words != open.bubbles.map(\.words) { return nil }
        if let text, let i = open.active { open.bubbles[i].words = text }
        guard let going = open.submission.going, !going.isEmpty else { return nil }
        switch open.edit.kind {
        case .byHand:
            let changed = open.submission.changed
            guard !changed.isEmpty else {
                endDraftEdit(ref)
                return nil
            }
            // Sent, his edit keeps the matter his: no hand-back, the take forgotten once no open edit names it.
            draftEdits[ref] = nil
            savedEdits[ref] = SavedEdit(submission: open.submission, chat: open.chat, words: going)
            if let matter = open.edit.matter, !isHolding(matter), let take = matterTakes.removeValue(forKey: matter) {
                lease.keep(matter, token: take.token)
            }
            if let next = expected?.next { beginDraftEdit(next, in: open.chat) }
            return .editing(
                ref,
                bubbles: changed.map { .init(i: $0, text: going[$0].text, translation: going[$0].translation) },
                cardVersion: open.edit.cardVersion)
        case .byWords:
            draftEdits[ref] = nil
            sentChange = SentChange(ref: ref, words: going[0].text)
            asked = (open.submission, open.chat)
            return .revising(ref, going[0].text, cardVersion: open.edit.cardVersion)
        case .toWrite, .answeringCard:
            // Not a draft revision: `.toWrite` asks Life on the chat page; `.answeringCard` goes through `answerTapped`.
            return nil
        }
    }

    /// Fence reacquisition while waiting for hand-back. Recheck pairing, session, text and card availability.
    @preconcurrency
    public func waitForHandBackAndCommit(
        _ submission: DraftEditSubmission, isCardBusy: @MainActor () -> Bool = { false }
    ) async -> AnswerRequest? {
        let (startPairing, ref) = (pairing, submission.edit.ref)
        committingDraftSessions[submission.session] = ref
        if submission.edit.isByHand { await waitForMatterHandBack(submission.edit.matter) }
        committingDraftSessions.removeValue(forKey: submission.session)
        guard startPairing == pairing else { return nil }
        if let request = commitDraftEdit(
            ref, text: nil, isCardBusy: isCardBusy(), expected: submission)
        {
            return request
        }
        if submission.edit.isByHand, let matter = submission.edit.matter,
            draftEdits[ref]?.session == submission.session, !lease.isTaking(matter)
        {
            matterTakes[matter] = takeMatter(matter, pairing: startPairing)
        }
        return nil
    }

    /// Finish a pending hand-back before sending so the Mac cannot apply it after the edit.
    public func waitForMatterHandBack(_ matter: String?) async { await lease.waitForHandBack(matter) }

    /// His words on what to change in the card `ref`, while on their way.
    public func sentChange(_ ref: String) -> String? { sentChange?.ref == ref ? sentChange?.words : nil }

    /// Life answered his change: the card now carries it, or says why not and his words are back with him.
    /// Taken, `made` is the version it made: an edit begun meanwhile is of that one.
    public func changeSettled(_ ref: String, isTaken: Bool, made: String? = nil) {
        if sentChange?.ref == ref { sentChange = nil }
        if let mine = asked, mine.submission.edit.ref == ref {
            asked = nil
            if !isTaken { putBackChange(mine.submission, in: mine.chat) }
            return
        }
        guard var saved = savedEdits[ref], !saved.isTaken else { return }
        guard isTaken else {
            savedEdits[ref] = nil
            putBack(saved)
            return
        }
        (saved.isTaken, saved.made) = (true, made)
        savedEdits[ref] = saved
        dropReplaced(ref)
        if let made, draftEdits[ref]?.edit.cardVersion == saved.submission.edit.cardVersion {
            draftEdits[ref]?.edit.cardVersion = made
        }
    }
}

extension ReadCache {
    internal func loadJSON<T: Decodable>(_ key: String, restored: inout Bool) -> T? {
        switch loadForMigration(key) {
        case .missing: restored = true
        // Locked before first unlock: keep the file authoritative and try again once it opens.
        case .unavailable: break
        // A file no build can read again (a changed shape, a cut-off write) counts as none, or nothing saves again.
        case .unreadable: restored = true
        case let .loaded(text, _):
            restored = true
            return try? JSONDecoder.json().decode(T.self, from: Data(text.utf8))
        }
        return nil
    }

    internal func storeJSON(_ value: some Encodable, key: String) {
        if let data = try? JSONEncoder().encode(value) { store(String(decoding: data, as: UTF8.self), key: key) }
    }
}
