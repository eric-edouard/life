import Foundation
import Incidents
import Library
import LifeConnector
import MacLink
import Observation
import os
import SwiftUI
import UserNotifications

/// The phone's side of Life: the thread's asks as Life reads them (`items`, one read), his answers, each an
/// `ActionState`, the ones taken while Life was out of reach (`queued`), the count on the round button, and the pairing
/// that makes them possible. The app holds no second API: everything goes through Life's connector (`LifeConnector`,
/// in Kit). A cold start fills the read from the last good answer, so with no Mac in reach a screen shows it, never blank.
@MainActor @Observable
final class LifeStore {
    /// The newest page of his thread, of which only the asks are read here (the entries are `thread`'s).
    private(set) var items = ReadState<ThreadRead>()
    private var designRead = ReadState<DesignCatalog>()
    var designCatalog: DesignCatalog { designRead.value ?? .builtIn }
    /// A person's or organization's page, by ref: what their profile shows.
    private(set) var person: [String: ReadState<PersonNow>] = [:]
    /// His directory (`PeopleList`), for the person picker.
    private(set) var people = ReadState<PeopleList>()
    /// What Life reads and what it can connect (`read_integrations`): the onboarding asks its steps from it.
    private(set) var integrations = ReadState<IntegrationList>()
    /// Everyone the reads name, and their pictures.
    let parties: PartyBook

    /// What an action acts on: the store makes every key itself, so a screen asks for the state of what it shows.
    nonisolated enum ActionKey: Hashable, Sendable {
        /// His answer to an ask, his Later or his Undo of it, by its ref.
        case answer(ref: String)
        /// His Remove or Undo of an appointment Life added to his calendar, by its id.
        case appointment(String)
        /// His "I'm handling it", hand-back, or close of a matter, by its id.
        case matter(String)
    }

    /// Every action by what it acts on: its steps as they stream, then its proof or why not.
    private(set) var actions = ActionBook<ActionKey>()
    /// His answers taken while Life was out of reach, in order, each sent once with its own tap's key when it is back.
    private(set) var queued = QueuedAnswers()
    /// What the last flush of `queued` did, said once in the notice that settles: how many went, how many were dropped.
    private(set) var caughtUp: Catchup?
    struct FocusRequest: Equatable {
        let id: UUID
        let ref: String
    }

    var focused: FocusRequest? {
        guard case .focus(let ref) = thread.scroll.target else { return nil }
        return FocusRequest(id: thread.scroll.request, ref: ref)
    }
    private var pushedCards = PushedCards()
    /// The asks he answered, as he left them: Life's own checks leave its read once answered, and a row keeps its place
    /// settled, like an agent's card Life still lists.
    private var answeredAsks: [String: ThreadAsk] = [:]
    private(set) var rowSlots = ThreadRowSlots()
    /// Ref of the ask currently shown in the full-screen Ask view.
    var openedAskRef: String?
    var opened: String? { openedAskRef ?? rowSlots.opened }
    /// What he has on screen, sent with his words: read when he asks, never while drawing.
    var threadScreen: MainSessionScreen { queued.threadScreen(open: opened) }
    /// An item armed for Tell Life; sending starts a normal visible turn.
    struct Telling: Equatable {
        let ref: String
        let title: String
        /// The matter whose conversation his words go to (its worker), else nil: Ask Life.
        var matter: String?
    }
    var telling: Telling?
    /// A draft currently being hand-edited in the persistent bottom `AskField`.
    /// Opening holds the matter so Life stops redrafting; leaving unchanged hands back;
    /// sending replaces the card with his exact text (`answer_check` `edit`).
    struct DraftEdit: Equatable {
        let ref: String
        let title: String
        let matter: String?
        let originalText: String
    }
    var draftEdit: DraftEdit?
    @ObservationIgnored private var draftEditTake: Task<Bool, Never>?

    func beginDraftEdit(ref: String, title: String, matter: String?, text: String) {
        draftEdit = DraftEdit(ref: ref, title: title, matter: matter, originalText: text)
        draftEditTake?.cancel()
        draftEditTake = nil
        guard let matter else { return }
        draftEditTake = Task { await holdMatter(matter, isHis: true) }
    }

    func cancelDraftEdit() {
        let matter = draftEdit?.matter
        let take = draftEditTake
        draftEdit = nil
        draftEditTake = nil
        guard let matter, let take else { return }
        Task {
            if await take.value {
                await holdMatter(matter, isHis: false)
            }
        }
    }

    func commitDraftEdit(_ newText: String) async {
        guard let edit = draftEdit else { return }
        let trimmed = newText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        if trimmed == edit.originalText {
            cancelDraftEdit()
            return
        }
        draftEdit = nil
        draftEditTake = nil
        await answer(.editing(edit.ref, to: trimmed))
    }
    /// The ask being named, a voice or his "Someone else…" (the Ask Life field is where he types or says the name), and
    /// the words typed so far.
    var naming: String?
    var namingWords = ""
    /// The voice he named last: the line above the next one ("Clara Hart: named · Undo").
    private(set) var namedVoice: NamedVoice?

    struct NamedVoice: Equatable {
        let ref: String
        let who: String
    }

    /// A pairing link he opened (the Camera, a paste): the pairing turn asks it, then checks it (`PairingCard`). A link
    /// could come from anywhere, so nothing is kept until he says so there.
    var pairOffer: PairOffer?

    struct Catchup: Equatable {
        let sent: Int
        let dropped: Int
    }

    /// The Life this phone is paired with: set by a pairing, gone once Life no longer knows it (a read says so).
    private(set) var pairedOrigin: URL?
    /// Since when Life cannot be reached, for the notice that says so.
    private(set) var lostSince: Date?

    /// Registers with Life and has the pairing code approve it (`LifeOAuth`); a test or a fixture gives its own.
    typealias Approve = @Sendable (LifePairing) async throws -> LifeCredentials

    private let tokens: any TokenStore
    private let approve: Approve
    private let api: any LifeAPI
    private let cache: ReadCache
    let runner: LifeActions
    /// His one conversation with Life's main session.
    let thread: LifeThread
    let now: @Sendable () -> Date
    private let setBadge: @MainActor (Int) -> Void
    /// The phone's network path, which the pendant's sync follows too.
    private let path: NetworkPath
    /// How the newest settled read ended: with the path, whether Life can be reached (`whyOutOfReach`).
    /// Kept out of observation (its `asked` moves on every read); `lost` is the part a screen watches, set only when it changes.
    @ObservationIgnored private var connection = LifeConnection()
    private var lost: MCPError?
    /// One read of each kind at a time, plus one more pass.
    @ObservationIgnored private let flights: ReadFlights
    /// The key of a tap whose call may have run (its connection failed): the same tap repeats with it, so Life sends nothing twice.
    private var taps = AnswerTaps()
    private var isFlushing = false
    @ObservationIgnored private var hasReadSinceLaunch = false

    /// The same key across wire changes: a cold start with no Mac in reach shows the copy kept (`ThreadAsk` reads both).
    private static let itemsKey = "read_thread"
    private static let queuedKey = "queued_answers"

    init(
        tokens: any TokenStore = LifeToken(), api: (any LifeAPI)? = nil,
        approve: @escaping Approve = { try await LifeOAuth().pair($0) },
        cache: ReadCache = ReadCache(directory: URL.applicationSupportDirectory.appending(path: "lifelog/life-reads")),
        pictures: URL = AppGroup.pictures,
        now: @escaping @Sendable () -> Date = { Date() },
        path: NetworkPath,
        setBadge: @escaping @MainActor (Int) -> Void = { count in
            Task { try? await UNUserNotificationCenter.current().setBadgeCount(count) }
        }
    ) {
        self.tokens = tokens
        self.approve = approve
        let api = api ?? MCPLifeAPI(client: MCPClient(session: LifeSession(store: tokens)))
        self.api = api
        parties = PartyBook(pictures: PictureCache(directory: pictures, api: api), generation: PairingGeneration())
        flights = ReadFlights(generation: parties.generation)
        runner = LifeActions(api: api, now: now)
        thread = LifeThread(
            api: api,
            cache: ReadCache(directory: URL.applicationSupportDirectory.appending(path: "lifelog/life-thread")),
            generation: parties.generation,
            now: now)
        self.cache = cache
        self.now = now
        self.setBadge = setBadge
        self.path = path
        let endpoint = tokens.load()?.endpoint
        pairedOrigin = endpoint?.origin
        if let endpoint, let kept = cache.load(DesignCatalog.cacheKey(clientID: endpoint.clientID)),
            let value = try? DesignCatalog.parsed(kept.text)
        {
            designRead.apply(.succeeded(value, kept.at))
        }
        if let kept = cache.load(Self.itemsKey), let value = try? ThreadRead.parsed(kept.text) {
            parties.remember(value.parties, at: kept.at, pairing: parties.generation.current)
            items.apply(.succeeded(value, kept.at))
        }
        if let kept = cache.load(Self.queuedKey),
            let value = try? JSONDecoder().decode(QueuedAnswers.self, from: Data(kept.text.utf8))
        {
            queued = value
        }
    }

    var isPaired: Bool { pairedOrigin != nil }
    /// Whether the phone has a network path at all; back, the reads are made again.
    var hasPath: Bool { path.network != .none }
    /// Why Life cannot be reached now (no internet, or the newest read found the Mac out of reach), nil when it can.
    var whyOutOfReach: String? {
        _ = lost  // the observed part of `connection`
        return connection.whyNot(hasPath: hasPath)
    }
    var isOutOfReach: Bool { whyOutOfReach != nil }
    /// Out of reach because the phone has no way out (not because the Mac does not answer).
    var isOffline: Bool { !hasPath || lost == .offline }
    /// Whether Life answers: its thread read, the one every screen starts from.
    var link: LinkState { outcome.link(hasRead: items.value != nil) }

    func state(of key: ActionKey) -> ActionState<ActionProof> { actions[key] ?? .idle }

    /// Forgets an action's result once the screen has shown it.
    func forget(_ key: ActionKey) { actions.forget(key) }

    // MARK: Reads

    /// Coming forward: the thread's asks, unless read in the last 30 s (a card's push says what changed since).
    func refreshOnForeground() async {
        await refreshDesignCatalog()
        // A read kept from the last launch is not one of this launch: Life may be gone since, and only a read says so.
        if hasReadSinceLaunch, let read = items.loadedAt, now().timeIntervalSince(read) < Self.foregroundReadsAfter {
            return
        }
        await refresh()
    }

    private static let foregroundReadsAfter: TimeInterval = 30

    /// The asks read again, then the answers taken meanwhile sent.
    func refresh() async {
        await refreshItems()
        await flushQueued()
    }

    /// The catalog changes without a push or build. A failed or older read leaves the last good design, which the cache
    /// keeps as it came: the phone draws what Life sent, never a copy it re-encoded.
    func refreshDesignCatalog() async {
        guard let endpoint = tokens.load()?.endpoint else { return }
        await load(
            { event in
                guard self.pairedOrigin != nil else { return }
                self.designRead.apply(event)
            }, key: DesignCatalog.cacheKey(clientID: endpoint.clientID), held: { self.designRead.value }
        ) {
            try await $0.readDesignCatalog(ifNot: $1)
        }
    }

    /// Whether the first read is still missing and worth trying again.
    var needsRetry: Bool { items.needsRetry }

    func retryFirstReads() async { if items.needsRetry { await refreshItems() } }

    /// Whether a tapped notification's read is under way: the thread says so until it lands.
    var isReadingForTap: Bool { tapReads > 0 }
    /// Tapped notifications' reads under way: two taps close together keep the notice until both land.
    private var tapReads = 0

    /// A tapped notification that opens the thread: its read, shown as under way.
    func readForTap() async {
        tapReads += 1
        defer { tapReads -= 1 }
        await refreshItems()
    }

    /// `sparingResults`: a read on Life's push naming the cards that left keeps his answers' results, as that push does.
    func refreshItems(sparingResults: Bool = false) async {
        hasReadSinceLaunch = true
        let before = items.loadedAt
        await load({ self.items.apply($0) }, key: Self.itemsKey, held: { self.items.value }) {
            try await $0.readThread(before: nil, ifNot: $1)
        }
        if items.value != nil { setBadge(waitingCount ?? 0) }
        // Only a whole read says what is no longer open: a cached or failed one does not.
        if items.loadedAt != before, let asked = items.loadedAt, let read = items.value {
            pushedCards.reconcile(read, asked: asked, scroll: &thread.scroll)
            // Once Life's read has it closed, its state is Life's again; one Life no longer lists stays as he left it.
            // ponytail: one Life reopens on its own reads settled until the next pairing; drop answeredAsks with #2224.
            answeredAsks = answeredAsks.filter { read.ask($0.key).map { $0.state == .needsYou } ?? true }
            thread.adopt(read.entries, asked: asked)
            let open = Set(read.asks.compactMap { $0.isAnswerable ? $0.check?.pushId : nil })
            await Self.removeNotifications(deliveredBefore: asked, sparingResults: sparingResults) {
                !open.contains($0)
            }
        }
    }

    /// A card answered anywhere (here, in another app, withdrawn) leaves his notifications too: on a read, only one
    /// delivered before the read was asked, or on Life's push naming the cards that left (`NotificationRoute.removed`),
    /// which spares the result of his answer from a notification (`sparingResults`).
    /// Off the main actor: the notification center's calls are synchronous IPC (`IncidentNotifier.remove`).
    @concurrent nonisolated static func removeNotifications(
        deliveredBefore asked: Date = .distantFuture, sparingResults: Bool = false,
        where isGone: @Sendable (String) -> Bool
    ) async {
        #if DEBUG
            if E2E.isOn { return }  // the simulator's notification center may never answer
        #endif
        let center = UNUserNotificationCenter.current()
        let gone = await center.deliveredNotifications().filter {
            let info = $0.request.content.userInfo
            guard $0.date < asked, !(sparingResults && info[IncidentNotifier.resultKey] != nil),
                case .card(let pushId, _, _)? = NotificationRoute(userInfo: info)
            else {
                return false
            }
            return isGone(pushId)
        }
        center.removeDeliveredNotifications(withIdentifiers: gone.map(\.request.identifier))
    }

    /// A person's or organization's page (`<ref>/now`), read when their profile opens.
    func refreshPerson(_ ref: String) async {
        await load({ self.person[ref, default: ReadState()].apply($0) }, key: "person-\(ref)", isKept: false) {
            try await $0.readPart("\(ref)/now")
        }
    }

    /// A matter's page (`read_matter`): read when its link opens, kept by the sheet.
    func readMatter(_ id: String, _ update: @escaping (ReadState<Matter>.Event) -> Void) async {
        await load(update, key: "read_matter-\(id)", isKept: false) { try await $0.readMatter(id) }
    }

    /// His directory, read when the person picker opens.
    func refreshPeople() async {
        await load({ self.people.apply($0) }, key: "people", isKept: false) { try await $0.readPeople() }
    }

    /// What Life reads on his Mac and what it can connect, read by the onboarding.
    func refreshIntegrations() async {
        await load({ self.integrations.apply($0) }, key: "integrations", isKept: false) {
            try await $0.readIntegrations()
        }
    }

    /// A `life:` link's page (`fetch`): read when opened, kept by the page that shows it.
    func fetch(_ ref: String, _ update: (ReadState<LifeLinkRead>.Event) -> Void) async {
        update(.started)
        guard let event = await LifeLinkRead.read(ref, api: api, generation: parties.generation, now: now) else {
            return
        }
        if case .failed(.notPaired) = event { clearPairingContext() }
        update(event)
    }

    /// An appointment Life added to his calendar (`read_appointments`): read when its sheet opens, kept by the sheet.
    func readAppointment(_ key: AppointmentKey, _ update: @escaping (ReadState<Appointment>.Event) -> Void) async {
        await load(update, key: "read_appointments-\(key.id)", isKept: false) {
            try await $0.readAppointment(key, at: nil)
        }
    }

    /// His Remove (`isOn` false) or Undo of one, from its sheet or its notification: Life's `failed` fails it, with
    /// Life's reason.
    @discardableResult
    func changeAppointment(_ id: String, isOn: Bool) async -> ActionState<ActionProof> {
        let api = api
        await perform(.appointment(id)) { [runner] in
            await runner.record(emit: $0) { _ in
                let text = try await api.changeAppointment(id, isOn: isOn, at: nil)
                try AppointmentChange.checked(text, isOn: isOn)
                return text
            }
        }
        return state(of: .appointment(id))
    }

    /// Who moves next on matter `id`: he (`isHis`, "I'm handling it", or his edit field opened on its draft) or Life
    /// (his hand-back). Whether Life wrote it, on the Life still paired: false when it was already so (or failed), so an
    /// edit field hands back only a matter its opening took.
    @discardableResult
    func holdMatter(_ id: String, isHis: Bool) async -> Bool {
        let (api, pairing, isWritten) = (api, actions.pairing, OSAllocatedUnfairLock(initialState: false))
        await perform(.matter(id)) { [runner] in
            await runner.record(emit: $0) { _ in
                let text = try await api.holdMatter(id, isHis: isHis)
                isWritten.withLock { $0 = MatterHolderAnswer.isWritten(text) }
                return text
            }
        }
        // Written on a Life paired before this one: nothing of it is this Life's to hand back.
        return pairing == actions.pairing && isWritten.withLock { $0 }
    }

    /// His word that matter `id` is done, or dropped (`isDropped`): its open steps end.
    func closeMatter(_ id: String, isDropped: Bool) async {
        let api = api
        await perform(.matter(id)) { [runner] in
            await runner.record(emit: $0) { _ in try await api.closeMatter(id, isDropped: isDropped) }
        }
    }

    /// His halo settings saved: the aura Life kept, as it answered.
    func saveAura(_ aura: AuraSetting) async throws -> AuraSetting {
        guard let kept = AuraSetting.saved(in: try await api.changeSetting(aura: aura)) else {
            throw MCPError.failed("Life did not keep it.")
        }
        return kept
    }

    /// The read `key`, one pass at a time (`ReadFlights`): its value applies as of when its pass began, and is kept for a
    /// cold start unless `isKept` is false. A read of the Life paired before this one applies nothing, not even its
    /// failure (`PairingGeneration`).
    private func load<V: ParsedRead & NamesParties>(
        _ update: @escaping (ReadState<V>.Event) -> Void, key: String, isKept: Bool = true,
        fetch: @escaping @Sendable (any LifeAPI) async throws -> String
    ) async {
        await load(update, key: key, isKept: isKept, held: { nil }) { api, _ in try await fetch(api) }
    }

    /// A versioned read (`VersionedRead`) is asked `ifNot` the version of the value `held` as its pass begins: while
    /// Life says nothing changed, that value holds, read as of now, and its kept copy stays as it is.
    private func load<V: ParsedRead & NamesParties>(
        _ update: @escaping (ReadState<V>.Event) -> Void, key: String, isKept: Bool = true, held: @escaping () -> V?,
        fetch: @escaping @Sendable (any LifeAPI, _ ifNot: String?) async throws -> String
    ) async {
        await flights.run(key) { [self] in
            let (asked, pairing, held) = (now(), parties.generation.current, held())
            let versioned = held as? any VersionedRead
            let ifNot = versioned?.version
            // Every read says whether Life could be reached (`whyOutOfReach`).
            let apply = { (event: ReadState<V>.Event) in
                self.connection.note(event, asked: asked)
                if self.lost != self.connection.lost {
                    self.lost = self.connection.lost
                    self.lostSince = self.lost == nil ? nil : self.lostSince ?? asked
                }
                update(event)
            }
            apply(.started)
            guard let text = await parties.generation.answer({ try await fetch(api, ifNot) }) else { return }
            do {
                let read = try text.get()
                if let held, versioned?.isUnchanged(by: read) == true { return apply(.succeeded(held, asked)) }
                let value: V? =
                    if isKept {
                        try await cache.decodeAndStore(
                            read, as: V.self, key: key, asked: asked,
                            generation: parties.generation, pairing: pairing)
                    } else {
                        try await Self.parsed(read, as: V.self)
                    }
                // Another Life paired while it was decoded: nothing of this one applies (and nothing was cached).
                guard let value, pairing == parties.generation.current else { return }
                parties.remember(value.parties, at: asked, pairing: pairing)
                apply(.succeeded(value, asked))
            } catch let error as MCPError {
                guard pairing == parties.generation.current else { return }
                if error == .notPaired { clearPairingContext() }
                apply(.failed(error))
            } catch {
                guard pairing == parties.generation.current else { return }
                apply(.failed(.failed("Life's answer was not what this app reads.")))
            }
        }
    }

    /// A read's text decoded off the main actor.
    @concurrent private nonisolated static func parsed<V: ParsedRead>(
        _ text: String, as: V.Type
    ) async throws -> V {
        try V.parsed(text)
    }

    // MARK: Files

    /// Where the photos and files of his asks are kept on the phone: a folder per Life id, the file under its name, so
    /// Quick Look reads its type. A cache: the system may clear it, and a file then comes from Life again.
    static func keptFile(_ file: ThreadFile) -> URL {
        let name = (file.name as NSString).lastPathComponent
        return URL.cachesDirectory.appending(path: "life-files").appending(path: file.id)
            .appending(path: name.isEmpty ? "file" : name)
    }

    /// Keeps a photo's or file's bytes on Life's Mac, and a copy here: the file his next ask carries.
    func upload(_ data: Data, name: String, type: String) async throws -> ThreadFile {
        let file = ThreadFile(id: try await api.uploadFile(data, type: type), name: name, type: type, size: data.count)
        keep(data, as: file)
        return file
    }

    /// A file of his thread on the phone: the copy kept, else Life's bytes, then kept. Nil when Life no longer has it.
    func fileOnPhone(_ file: ThreadFile) async -> URL? {
        let url = Self.keptFile(file)
        if FileManager.default.fileExists(atPath: url.path) { return url }
        guard let data = try? await api.readFile(file.id) else { return nil }
        keep(data, as: file)
        return url
    }

    /// Drops the phone's copies of files no entry of his thread shows any more (his deletion takes them back), but
    /// `ids`: those shown and those waiting in the tray.
    func dropFiles(except ids: Set<String>) {
        let folder = URL.cachesDirectory.appending(path: "life-files")
        for id in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] where !ids.contains(id) {
            try? FileManager.default.removeItem(at: folder.appending(path: id))
        }
    }

    private func keep(_ data: Data, as file: ThreadFile) {
        let url = Self.keptFile(file)
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
    }

    // MARK: Asks

    /// The ask `ref`: as he left it once Life took his answer, else as the newest read has it.
    func ask(_ ref: String) -> ThreadAsk? {
        // His answer Life took shows at once, before Life's next read says so.
        answeredAsks[ref] ?? items.value?.ask(ref) ?? pushedCards.asks.first { $0.ref == ref }
    }

    /// The newest card standing in for `ref` (a hand-edit or a redraft replaced it), or `ref` itself.
    func latestRef(from ref: String) -> String { ThreadAsk.latestRef(from: ref, ask: ask) }

    /// "How am I doing?" once a day: the first closed ask that offers it today keeps it, across launches.
    func isRatingOffered(on ref: String) -> Bool {
        let defaults = UserDefaults.standard
        guard defaults.string(forKey: Self.ratingDayKey) == ratingDay else { return true }
        return defaults.string(forKey: Self.ratingRefKey) == ref
    }

    func keepRatingOffered(on ref: String) {
        UserDefaults.standard.set(ratingDay, forKey: Self.ratingDayKey)
        UserDefaults.standard.set(ref, forKey: Self.ratingRefKey)
    }

    private var ratingDay: String { now().formatted(.iso8601.year().month().day()) }
    private static let ratingDayKey = "ratingDay", ratingRefKey = "ratingRef"

    var voiceAsks: [ThreadAsk] {
        let voices = items.value?.voices ?? []
        // One he answered leaves at once, as Life took it (`answeredAsks`) or as it waits in the queue while Life is out
        // of reach: the next voice comes up meanwhile, never the same card again.
        return
            (voices
            + pushedCards.asks.filter { ask in
                ask.isAnswerable && ask.check?.group == .voice && items.value?.ask(ask.ref) == nil
            }).filter { answeredAsks[$0.ref] == nil && !isQueued($0.ref) }
    }

    /// How many voices he named while Life was out of reach: their answers go when it is back.
    var heldVoices: Int { (items.value?.voices ?? []).count { isQueued($0.ref) } }

    /// Whether his answer to `ref` waits for Life to be back.
    func isQueued(_ ref: String) -> Bool { queued.holds(ref) }

    /// How many asks block him, less those he answered meanwhile: the app's badge and the Duo's Important count.
    var waitingCount: Int? { waitingRefs.map(\.count) }

    /// The `now` asks' refs, in Life's order.
    var waitingRefs: [String]? {
        items.value.map { read in read.nowAsks.filter { !queued.holds($0.ref) }.map(\.ref) }
    }

    /// Instant synchronous lookup for a notification card (cached inbox, held push, or notification payload).
    func cachedNotifiedAsk(pushId: String, kept: String?, origin: String?) -> ThreadAsk? {
        if let naming, ask(naming)?.check?.pushId != pushId { self.naming = nil }
        if let cached = items.value?.asks.first(where: { $0.check?.pushId == pushId }) {
            pushedCards.hold(cached, at: now())
            return cached
        }
        if let held = pushedCards.asks.first(where: { $0.check?.pushId == pushId }) {
            return held
        }
        if let check = CardNotification.check(kept, pushId: pushId, life: origin, pairedWith: pairedOrigin) {
            let ask = ThreadAsk(check: check)
            pushedCards.hold(ask, at: now())
            return ask
        }
        return nil
    }

    /// Resolves a notification card from Life when not yet cached, refreshing the inbox and falling back to direct fetch.
    func resolveNotifiedAsk(pushId: String, kept: String?, origin: String?) async -> String? {
        let at = now()
        // The card's own read (one card) and the whole thread's go side by side: the card shows as soon as its read lands.
        let whole = Task { await refreshItems() }
        if let result = await notifiedCard(pushId: pushId, kept: kept, life: origin),
            result.life.generation == parties.generation.current
        {
            pushedCards.hold(ThreadAsk(check: result.check), at: at)
            return result.check.ref
        }
        await whole.value
        if let ref = items.value?.asks.first(where: { $0.check?.pushId == pushId })?.ref {
            return ref
        }
        return cachedNotifiedAsk(pushId: pushId, kept: kept, origin: origin)?.ref
    }

    /// Reserve the focus at the tap, before an asynchronous notification read.
    func focus(pushId: String, kept: String?, origin: String?) {
        if let naming, ask(naming)?.check?.pushId != pushId { self.naming = nil }
        thread.scroll.go(.pendingFocus)
        let request = thread.scroll.request
        let at = now()
        let cached = items.value?.asks.first { $0.check?.pushId == pushId }
        if let cached {
            pushedCards.hold(cached, at: at)
            thread.scroll.resolve(cached.ref, request: request)
        } else if let check = CardNotification.check(kept, pushId: pushId, life: origin, pairedWith: pairedOrigin) {
            pushedCards.hold(ThreadAsk(check: check), at: at)
            thread.scroll.resolve(check.ref, request: request)
        }
        Task {
            await refreshItems()
            guard thread.scroll.request == request, thread.scroll.target == .pendingFocus else { return }
            let ref = items.value?.asks.first { $0.check?.pushId == pushId }?.ref
            if let ref {
                thread.scroll.resolve(ref, request: request)
            } else if items.phase != .loaded,
                let result = await notifiedCard(pushId: pushId, kept: kept, life: origin),
                result.life.generation == parties.generation.current, thread.scroll.request == request
            {
                pushedCards.hold(ThreadAsk(check: result.check), at: at)
                thread.scroll.resolve(result.check.ref, request: request)
            } else {
                thread.scroll.resolve(nil, request: request)
            }
        }
    }

    func focus(ref: String) {
        if naming != ref { naming = nil }
        thread.scroll.go(.focus(ref))
    }

    // MARK: Actions

    /// Runs one action under `key`: its events are applied in the order they came, and a second tap while it runs is
    /// ignored. `succeeded` runs in the step that applies its success, so no frame shows it neither running nor done.
    /// An answer (`tap`) the Mac has said nothing about for `MacSilence.noAnswerAfter` ends not done, and its late events
    /// apply nothing (the same tap may run again meanwhile): true then.
    @discardableResult func perform(
        _ key: ActionKey, tap: String? = nil, succeeded: @escaping () -> Void = {},
        _ body: @escaping @Sendable (@escaping LifeActions.Emit) async -> Void
    ) async -> Bool {
        let (began, pairing) = (now(), actions.pairing)
        guard actions.begin(key, at: began) else { return false }
        let (events, emit) = AsyncStream.makeStream(of: ActionState<ActionProof>.Event.self)
        var (limit, isSilenced) = (Date?.none, false)
        let consumer = Task {
            // Applied only within its pairing: after another, its key may be a new tap's, on that Life's card.
            for await event in events {
                guard !isSilenced, actions.apply(event, to: key, begunIn: pairing, at: now()) else { continue }
                if case .succeeded = event { succeeded() }
                limit = actions[key]?.limit ?? limit
            }
        }
        // Only an answer has a tap's key that makes trying again safe: only it ends on the Mac's silence.
        let watch = Task {
            while tap != nil, (try? await Task.sleep(for: .seconds(1))) != nil, pairing == actions.pairing, !isSilenced
            {
                guard actions.endIfSilent(key, at: now()), let ended = actions[key] else { continue }
                isSilenced = true
                traceAction(key, tap: tap, ended, began: began, finished: now(), limit: limit)
            }
        }
        await body { emit.yield($0) }
        emit.finish()
        await consumer.value
        watch.cancel()
        guard pairing == actions.pairing else { return isSilenced }
        if !isSilenced, let ended = actions[key] {
            traceAction(key, tap: tap, ended, began: began, finished: now(), limit: limit)
        }
        return isSilenced
    }

    /// His answer to an ask: sent now, or kept for when Life is back while it is out of reach (a tap on a screen; an
    /// answer from a notification is tried at once). A call that failed on the connection is repeated as the same tap;
    /// a result Life gave (a send that was not sent included) makes the next tap a new one.
    /// `life`: the Life it was decided for, when his tap was not on the screen now (a notification's button); else the
    /// one paired at this tap.
    func answer(_ request: AnswerRequest, for life: PairedLife? = nil) async {
        // A send in flight is never replaced or queued over: the old and the new would both go out.
        guard !state(of: .answer(ref: request.ref)).isRunning else { return }
        if life == nil, isOutOfReach, let origin = pairedOrigin, !request.isUndo {
            queued.add(request, key: taps.key(for: request), origin: origin, at: now())
            return saveQueued()
        }
        // Leaving the app mid-request does not stop the send.
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "answer") { awake.end() }
        if request.isUndo { answeredAsks[request.ref] = nil }
        let shown = ask(request.ref)
        await send(request, for: life ?? pairedLife)
        awake.end()
        // The button shows its done for a moment; then, as the card closes, its row is settled at once, before Life's read.
        if let shown, isSettled(shown, by: request) {
            if life == nil { try? await Task.sleep(for: .seconds(1)) }
            answeredAsks[request.ref] = shown.answered
        }
        await refreshItems()
    }

    /// His answer naming who an ask is about: who it is (`who`; on a voice, for the line above the next one) or no one
    /// (`who` nil).
    func answerNaming(_ check: Check, _ request: AnswerRequest?, who: String?) async {
        guard let request else { return }
        naming = nil
        namingWords = ""
        if let who, check.group == .voice { namedVoice = NamedVoice(ref: check.ref, who: who) }
        await answer(request)
    }

    /// Starts naming who `check` is about: the Ask Life field becomes the search, his directory is read.
    func startNaming(_ check: Check) {
        namingWords = ""
        naming = check.ref
        Task { await refreshPeople() }
    }

    /// Who naming `check` may pick, narrowed by the words typed: Life's suggestions (its likely people), then everyone
    /// else he knows (`peopleToPick`), never him; and the words as a new person when no one listed has that name.
    func namingPeople(for check: Check) -> (suggested: [Party], others: [Party], newName: String?) {
        let words = namingWords.trimmingCharacters(in: .whitespacesAndNewlines)
        // Close people head the list and come again under their letter: each once.
        var seen = Set<String>()
        let everyone = (people.value?.sections(kind: .people, query: words).flatMap(\.rows).map(\.party) ?? [])
            .filter { seen.insert($0.ref).inserted }
        let suggested = check.namingSuggestions.filter {
            !$0.isOwner && (words.isEmpty || $0.name.localizedStandardContains(words))
        }
        let others = Array(check.peopleToPick(among: everyone).dropFirst(check.namingSuggestions.count))
        let isNamed = (suggested + others).contains { $0.name.localizedCaseInsensitiveCompare(words) == .orderedSame }
        return (suggested, others, words.isEmpty || isNamed ? nil : words)
    }

    /// The field's Send while naming: the one person whose name is the words, else a new person by that name.
    func nameTyped() async {
        guard let ref = naming, let check = ask(ref)?.check else { return }
        let (suggested, others, newName) = namingPeople(for: check)
        if let newName {
            await answerNaming(check, check.answer(naming: .name(newName)), who: newName)
        } else if let party = (suggested + others).first(where: {
            $0.name.localizedCaseInsensitiveCompare(namingWords.trimmingCharacters(in: .whitespacesAndNewlines))
                == .orderedSame
        }) {
            await answerNaming(check, check.answer(naming: .person(party.ref)), who: party.name)
        }
    }

    /// His Later on an ask: until his own time, or (none) Life picks until when.
    func later(_ ref: String, until: Date? = nil) async { await answer(.later(ref, until: until)) }

    /// His Undo of an answer or a send (`answer_check`'s `undo`): an attempt; the ask says how it went.
    func undo(_ ref: String) async { await answer(.undoing(ref)) }

    /// The Life the phone is paired with now, as an answer decided now captures it (`PairedLife`).
    var pairedLife: PairedLife? {
        pairedOrigin.map { PairedLife(origin: $0, generation: parties.generation.current) }
    }

    /// The answer's call alone, until Life's answer to it, to the Life it was decided for (`life`) and no other: one
    /// decided under an earlier pairing, or none, is refused here and never sent.
    private func send(_ request: AnswerRequest, for life: PairedLife?) async {
        let key = ActionKey.answer(ref: request.ref)
        guard actions[key]?.isRunning != true else { return }
        guard let life, life.generation == parties.generation.current else { return await refuseUnpaired(key) }
        let (tap, generation) = (taps.key(for: request), parties.generation)
        let isSilenced = await perform(key, tap: tap) { [runner] in
            await runner.answer(
                request, key: tap, at: life.origin, whilePaired: { generation.current == life.generation }, emit: $0)
        }
        // Silenced, its tap's key stays: the same tap may already run again with it.
        if !isSilenced, life.generation == actions.pairing, let ended = actions[key] { taps.ended(request, as: ended) }
    }

    /// An action with no Life to go to: refused before anything leaves the phone, as not paired.
    private func refuseUnpaired(_ key: ActionKey) async {
        await perform(key) { emit in
            emit(.started)
            emit(.failed(ActionFailure(.notPaired)))
        }
    }

    // MARK: Offline

    /// Back in reach, each answer taken meanwhile goes in order with its own tap's key and to the Life it was decided
    /// for; Life itself drops one whose ask went out of date. What went and what was dropped is said once (`caughtUp`).
    /// Whether Life took his answer and it settled the ask: not one that `leavesOpen` (his side or Life's), nor a goal
    /// edit; kept as he left it in `answeredAsks`.
    private func isSettled(_ shown: ThreadAsk, by request: AnswerRequest) -> Bool {
        guard case .succeeded(let proof, _) = state(of: .answer(ref: request.ref)), !request.leavesOpen,
            shown.check?.keepsOpen(after: request) != true
        else { return false }
        if case .answered(let result) = proof { return !result.leavesOpen }
        return true
    }

    func flushQueued() async {
        guard !isFlushing, !isOutOfReach, pairedOrigin != nil, !queued.entries.isEmpty else { return }
        isFlushing = true
        defer { isFlushing = false }
        var (sent, dropped) = (0, 0)
        for entry in queued.entries {
            guard entry.origin == pairedOrigin else { queued.remove(entry.request.ref); dropped += 1; continue }
            let key = ActionKey.answer(ref: entry.request.ref)
            let shown = ask(entry.request.ref)
            let generation = parties.generation
            let life = PairedLife(origin: entry.origin, generation: generation.current)
            await perform(key, tap: entry.key) { [runner] in
                await runner.answer(
                    entry.request, key: entry.key, at: life.origin,
                    whilePaired: { generation.current == life.generation }, emit: $0)
            }
            if let shown, isSettled(shown, by: entry.request) { answeredAsks[entry.request.ref] = shown.answered }
            switch state(of: key) {
            case .succeeded: sent += 1
            case .failed(let failure, _) where failure.retry == .allowed && failure.mayHaveHappened == false: continue
            default: dropped += 1
            }
            queued.remove(entry.request.ref)
        }
        saveQueued()
        if sent + dropped > 0 { caughtUp = Catchup(sent: sent, dropped: dropped) }
        await refreshItems()
    }

    func clearCaughtUp() { caughtUp = nil }

    private func saveQueued() {
        if let data = try? JSONEncoder().encode(queued) {
            cache.store(String(decoding: data, as: UTF8.self), key: Self.queuedKey)
        }
        if items.value != nil { setBadge(waitingCount ?? 0) }
    }

    // MARK: Notifications

    /// The card a notification names, as the Life paired now has it (`CardNotification.card`): every answer from a
    /// notification's button asks it first, so none reaches another Life's card.
    func notifiedCard(pushId: String, kept: String?, life: String?) async -> (check: Check, life: PairedLife)? {
        guard let paired = pairedLife,
            let check = await CardNotification.card(
                pushId: pushId, kept: kept, life: life, pairedWith: paired.origin,
                readPush: { [api] in try await api.readInbox(pushId: pushId, at: $0) })
        else { return nil }
        return (check, paired)
    }

    // MARK: Pairing

    private func clearPairingContext() {
        if pairedOrigin != nil { parties.generation.next() }
        pairedOrigin = nil
        designRead = ReadState()
        draftEditTake?.cancel()
        draftEditTake = nil
        (pushedCards, answeredAsks, rowSlots, telling, naming, draftEdit, openedAskRef) = (
            PushedCards(), [:], ThreadRowSlots(), nil, nil, nil, nil
        )
        thread.scroll.go(.resumeFollowing)
    }

    /// Registers this app with Life, has the pairing code approve it, then reads everything as the first proof. The
    /// tokens are kept only once Life approved: a failed pairing leaves the old one working, and throws why.
    func pair(_ link: LifePairing, onStep: (PairStep) -> Void = { _ in }) async throws {
        onStep(.accepting)
        let credentials = try await approve(link)
        tokens.save(credentials)
        pairedOrigin = credentials.endpoint.origin
        // Another Life may be this one: nothing of the last one stays.
        cache.clear()
        designRead = ReadState()
        thread.startOver()
        dropFiles(except: [])
        draftEditTake?.cancel()
        draftEditTake = nil
        (pushedCards, answeredAsks, rowSlots, telling, naming, draftEdit, openedAskRef) = (
            PushedCards(), [:], ThreadRowSlots(), nil, nil, nil, nil
        )
        (items, person, queued, caughtUp, integrations) = (
            ReadState(), [:], QueuedAnswers(), nil, ReadState()
        )
        (connection, lost, lostSince) = (LifeConnection(), nil, nil)
        parties.startOver()
        // His actions and their keys were the last Life's: none goes on to this one.
        actions.startOver(pairing: parties.generation.current)
        taps = AnswerTaps()
        onStep(.reading)
        await refresh()
        await refreshDesignCatalog()
    }

    #if DEBUG

        /// Development only: launch with `LIFE_ORIGIN` and `LIFE_PAIRING_CODE` in the environment (for example
        /// `SIMCTL_CHILD_LIFE_ORIGIN=… xcrun simctl launch …`) to pair with that Life, http too. Never in release builds.
        func importFromEnvironment() async {
            let environment = ProcessInfo.processInfo.environment
            guard !isPaired, let origin = environment["LIFE_ORIGIN"].flatMap(URL.init(string:)),
                let code = environment["LIFE_PAIRING_CODE"], !code.isEmpty
            else { return }
            try? await pair(LifePairing(origin: origin, code: code))
        }
    #endif
}
