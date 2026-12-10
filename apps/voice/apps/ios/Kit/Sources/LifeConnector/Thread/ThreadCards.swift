import Foundation
import Observation

/// The thread's asks as the phone holds them (Life's read, a tapped push's card, the ones he answered as he left them)
/// and his part in them: his answers kept while Life is out of reach, the ask he is naming, the draft he is editing.
/// The phone's state alone: `LifeStore` reads Life and sends his answers; another pairing starts it over.
@MainActor @Observable
public final class ThreadCards {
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
        if change == .clear || draftEdits[ref]?.chat == nil { endDraftEdit(ref) }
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
    public var holdMatter: (String, Bool) async -> Bool {
        get { lease.hold }
        set { lease.hold = newValue }
    }

    /// His hand edit's hold of its matter and its hand-back.
    private let lease = MatterHoldLease()
    /// Each matter's take for his open hand edits: by the first naming it, released when the last ends.
    @ObservationIgnored private var matterTakes: [String: MatterHoldLease.Take] = [:]
    /// Edit sessions currently awaiting an in-flight hand-back in order to commit, so a waking reopen-hold never
    /// reacquires the matter right before commit runs.
    @ObservationIgnored private var committingDraftSessions: Set<UUID> = []
    private var pushedCards = PushedCards()
    /// The asks he answered, as he left them: Life's own decisions leave its read once answered, and a row keeps its place
    /// settled, like an agent's card Life still lists.
    private var answeredAsks: [String: ThreadCard] = [:]
    /// Each matter page's checks the thread's read doesn't list, as the page's newest read has them, by matter id: its
    /// ending check and a hidden your-move card. The thread stays the one owner of the decisions it lists. Only
    /// `askOnAMatter` reads them.
    private var matterChecks: [String: [ThreadCard]] = [:]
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
        public let cardVersion: String?

        public enum Kind: Equatable, Sendable {
            /// He rewrites the draft himself, starting from its text.
            case byHand(original: [String])
            /// He says what to change; Life redrafts.
            case byWords
        }

        public init(
            ref: String, title: String, matter: String?, kind: Kind, cardVersion: String? = nil
        ) {
            (self.ref, self.title, self.matter, self.kind, self.cardVersion) = (
                ref, title, matter, kind, cardVersion
            )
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
        matterTakes.values.forEach { $0.task.cancel() }
        matterTakes.removeAll()
        committingDraftSessions.removeAll()
        lease.startOver()
        (items, queued, caughtUp, taps, pushedCards, answeredAsks, matterChecks) = (
            ReadState(), QueuedAnswers(), nil, AnswerTaps(), PushedCards(), [:], [:]
        )
        (openedAsks, naming, namingWords, namedVoice, draftEdits, sentChange) = (OpenedAsks(), nil, "", nil, [:], nil)
        shownRows = []
    }

    // MARK: Asks

    /// The ask `ref`: as he left it once Life took his answer (shown at once, before Life's next read says so), else as
    /// the newest read has it, else a tapped push's.
    public func ask(_ ref: String) -> ThreadCard? {
        answeredAsks[ref] ?? items.value?.ask(ref) ?? pushedCards.asks.first { $0.ref == ref }
    }

    /// `ask(ref)`, else a check a matter page's newest read holds (`keep(matterChecks:of:)`): for the matter page and
    /// the Ask page opened from it only. Routing keeps `ask`, so a matter id still opens its matter.
    public func askOnAMatter(_ ref: String) -> ThreadCard? {
        ask(ref) ?? matterChecks.values.lazy.flatMap(\.self).first { $0.ref == ref }
    }

    /// The checks `matter`'s newest read lists and the thread's doesn't, in place of those its last read did.
    public func keep(matterChecks decisions: [Decision], of matter: String) {
        matterChecks[matter] = decisions.filter { items.value?.ask($0.ref) == nil }.map(ThreadCard.init(decision:))
    }

    /// Only the checks of the matter pages `kept` (`LifeStore.matters`) stay.
    public func trimMatterChecks(to kept: some Collection<String>) {
        matterChecks = matterChecks.filter { kept.contains($0.key) }
    }

    /// The newest card standing in for `ref` (a hand-edit or a redraft replaced it), or `ref` itself.
    public func latestRef(from ref: String) -> String { ThreadCard.latestRef(from: ref, ask: ask) }

    /// Voices still to name; one answered leaves at once (`answeredAsks`, or queued while Life is out of reach).
    public var voiceAsks: [ThreadCard] {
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
        for ref in draftEdits.keys where isClosed(ref, in: read) { endDraftEdit(ref) }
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
    public func hold(_ ask: ThreadCard, at: Date) -> Bool {
        pushedCards.hold(ask, at: at)
    }

    /// Whether `ref` (or its latest replacement) was held from a notification and confirmed absent by a subsequent
    /// thread read.
    public func isWithdrawn(_ ref: String) -> Bool {
        pushedCards.withdrawn.contains(latestRef(from: ref)) || pushedCards.withdrawn.contains(ref)
    }

    /// A tapped notification's card at once, with no read: the newest read's, a held push's, or the one its
    /// notification kept (`kept`) when its stamp matches `pairedWith`.
    public func notifiedAsk(
        pushId: String, kept: String?, origin: String?, client: String? = nil,
        pairedWith: PairingTarget?, at: Date, clearNaming: Bool = true
    ) -> ThreadCard? {
        if PairingStamp(life: origin, client: client).isMismatched(pairedWith) {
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
                kept, pushId: pushId, life: origin, client: client, pairedWith: pairedWith)
        else {
            return nil
        }
        let ask = ThreadCard(decision: decision)
        pushedCards.hold(ask, at: at)
        return ask
    }

    // MARK: Answers

    /// Whether his answer `request` to `shown`, ended as `state`, settled it: Life took it and nothing leaves it open
    /// (his side, the card's, or Life's look).
    public static func settles(_ shown: ThreadCard, by request: AnswerRequest, as state: ActionState<ActionProof>)
        -> Bool
    {
        state.isConfirmed(isSend: false) && !request.leavesOpen
    }

    /// `shown` as he left it, settled by `request` at `at`, until Life's read says otherwise.
    public func keepAnswered(_ shown: ThreadCard, by request: AnswerRequest, at: Date, pairing: Int) {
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
            $0.map { $0.ref == ref ? $0.decision.map(ThreadCard.init(decision:)) ?? $0 : $0 }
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

    /// Opens his change of a draft in a field (`chat`, nil for Life's), ending that field's other edit. Open already in
    /// the other field, the edit moves here with its words, session and hold. By hand, the first open edit naming a
    /// matter holds it for him (`holdMatter`), only if the pairing active when he opened the edit is still current when
    /// the take runs; it reuses an in-flight take of the same matter and waits for any in-flight hand-back on that
    /// matter before taking it again.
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
        matterTakes[matter] = lease.reuse(matter, pairing: pairing) ?? takeMatter(matter, pairing: pairing)
    }

    /// Whether an open hand edit names `matter`: its hold is his.
    private func isHolding(_ matter: String) -> Bool {
        draftEdits.values.contains { $0.edit.isByHand && $0.edit.matter == matter }
    }

    /// Holds `matter` for the edits open now: after a hand-back in flight, only while they still want it (the same
    /// pairing and take, an open hand edit naming it, none of them being sent).
    private func takeMatter(_ matter: String, pairing startPairing: Int) -> MatterHoldLease.Take {
        lease.take(matter, pairing: startPairing) { [weak self] token in
            guard let self else { return false }
            return startPairing == self.pairing && self.matterTakes[matter]?.token == token && self.isHolding(matter)
                && !self.draftEdits.values.contains {
                    $0.edit.matter == matter && self.committingDraftSessions.contains($0.session)
                }
        }
    }

    /// Leaves the edit open in a field (`chat`, nil for Life's).
    public func cancelDraftEdit(in chat: ChatPageTarget? = nil) {
        if let ref = draftEdit(in: chat)?.ref { endDraftEdit(ref) }
    }

    /// Ends the edit of the card `ref`: the last open hand edit naming its matter hands the matter back to Life, only
    /// when the hold was acquired, the pairing that acquired it is still active, and no newer edit names the matter.
    private func endDraftEdit(_ ref: String) {
        guard let open = draftEdits.removeValue(forKey: ref), open.edit.isByHand, let matter = open.edit.matter,
            !isHolding(matter), let take = matterTakes.removeValue(forKey: matter)
        else { return }
        lease.release(take, of: matter) { [weak self] in self?.matterTakes[matter]?.token == take.token }
    }

    /// Hands `matter` back to Life (`holdMatter(matter, false)`) unless an open hand edit names it again or a hand-back
    /// is already on its way; a take begun meanwhile waits for it. A changed draft's matter once a new message stopped
    /// its send: his sent edit had kept the matter his (`commitDraftEdit`), and Life redrafts it now.
    public func handBackMatter(_ matter: String) async {
        guard !isHolding(matter) else { return }
        await lease.handBack(matter)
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
            // Sent, his edit keeps the matter his: no hand-back, the take forgotten once no open edit names it.
            draftEdits[ref] = nil
            if let matter = open.edit.matter, !isHolding(matter), let take = matterTakes.removeValue(forKey: matter) {
                lease.keep(matter, token: take.token)
            }
            return .editing(
                ref, bubbles: changed.map { .init(i: $0, text: trimmed[$0]) }, cardVersion: open.edit.cardVersion)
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
            draftEdits[ref]?.session == submission.session, !lease.isTaking(matter)
        {
            matterTakes[matter] = takeMatter(matter, pairing: startPairing)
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

extension Array {
    fileprivate subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}
