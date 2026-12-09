import Foundation
import Incidents
import Library
import LifeConnector
import LifeUI
import MacLink
import Observation
import os
import SwiftUI
import UserNotifications

/// The phone's side of Life: its reads, his answers to the thread's asks (`asks`), each an `ActionState`, and the
/// pairing that makes them possible. The app holds no second API: everything goes through Life's connector (`LifeConnector`,
/// in Kit). A cold start fills the read from the last good answer, so with no Mac in reach a screen shows it, never blank.
@MainActor @Observable
final class LifeStore {
    /// The thread's asks and his part in them.
    let asks: ThreadAsks
    private var designRead = ReadState<DesignCatalog>()
    var designCatalog: DesignCatalog { designRead.value ?? .builtIn }
    /// A person's or organization's page, by ref: what their profile shows.
    private(set) var person: [String: ReadState<PersonNow>] = [:]
    /// A matter's page, by id: what its full-screen view shows (cached across opens so deep links render immediately).
    private(set) var matters: [String: ReadState<Matter>] = [:]
    /// A `life:` link's fetched page, by ref: cached across opens so evidence deep links render immediately.
    private(set) var links: [String: ReadState<LifeLinkRead>] = [:]
    /// The most pages `person`, `matters` and `links` each keep: past it, the one read longest ago goes.
    private static let pagesKept = 40
    /// His directory (`PeopleList`), for the person picker.
    private(set) var people = ReadState<PeopleList>()
    /// What Life reads and what it can connect (`read_integrations`): the onboarding asks its steps from it.
    private(set) var integrations = ReadState<IntegrationList>()
    /// His settings (`read_settings`): the Settings screen and Ask Life's settings block draw only from it. Kept, so the
    /// screen's first frame shows the last read.
    private(set) var settings = ReadState<SettingsView>()
    /// Each new read of his settings, for the phone to carry out its own (`PhoneSettings`). Not the one kept from the
    /// last launch: what it said is already where the phone keeps it.
    @ObservationIgnored var appliesSettings: (SettingsView) -> Void = { _ in }
    /// His instructions (`read_instructions`, with History), for the Instructions page.
    private(set) var instructions = ReadState<InstructionsView>()
    /// Everyone the reads name, and their pictures.
    let parties: PartyBook
    /// The Messaging tab's reads, noted in this store's one `LifeConnection` through the reach seam.
    let messaging: MessagingStore
    /// Each chat page's composer, by chat: the one copy its field, `messaging` and RootView read.
    let composers = ComposerStore<AskAttachment>()

    /// What an action acts on: the store makes every key itself, so a screen asks for the state of what it shows.
    nonisolated enum ActionKey: Hashable, Sendable {
        /// His answer to an ask, his Later or his Undo of it, by its ref.
        case answer(ref: String)
        /// His Remove or Undo of an appointment Life added to his calendar, by its id.
        case appointment(String)
        /// His "I'm handling it", hand-back, or close of a matter, by its id.
        case matter(String)
    }

    /// Every action as it runs, by what it acts on, and which answer runs on each card.
    let runs: ActionRuns<ActionKey>
    struct FocusRequest: Equatable {
        let id: UUID
        let ref: String
    }

    var focused: FocusRequest? {
        guard case .focus(let ref) = thread.scroll.target else { return nil }
        return FocusRequest(id: thread.scroll.request, ref: ref)
    }
    /// A pairing link he opened (the Camera, a paste): the pairing turn asks it, then decisions it (`PairingCard`). A link
    /// could come from anywhere, so nothing is kept until he says so there.
    var pairOffer: PairOffer?

    /// The Life this phone is paired with: set by a pairing, gone once Life no longer knows it (a read says so).
    private(set) var pairedOrigin: URL?
    /// Nonsecret identifier of the active pairing (`endpoint.clientID`), distinguishing Mac Link Macs on loopback.
    private(set) var pairedClientID: String?
    /// Since when the newest reads have found Life out of reach.
    private(set) var lostSince: Date?
    /// When this phone first saw Life out of reach (`noteReach`): a path that is gone makes no read to date it.
    private(set) var seenOutOfReachAt: Date?

    /// Registers with Life and has the pairing code approve it (`LifeOAuth`); a test or a fixture gives its own.
    typealias Approve = @Sendable (LifePairing) async throws -> LifeCredentials

    private let tokens: any TokenStore
    private let approve: Approve
    let api: any LifeAPI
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
    @ObservationIgnored private let linkFetches: ReadFanout<LifeLinkRead>
    @ObservationIgnored private let matterFetches: ReadFanout<Matter>
    @ObservationIgnored private var hasReadSinceLaunch = false

    init(
        tokens: any TokenStore = LifeToken(defaults: AppGroup.defaults), api: (any LifeAPI)? = nil,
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
        messaging = MessagingStore(api: api, generation: parties.generation, rows: .kept(), now: now)
        linkFetches = ReadFanout(flights: flights, generation: parties.generation)
        matterFetches = ReadFanout(flights: flights, generation: parties.generation)
        runner = LifeActions(api: api, now: now)
        runs = ActionRuns(now: now) { key, tap, ended, began, finished, limit in
            traceAction(key, tap: tap, ended, began: began, finished: finished, limit: limit)
        }
        thread = LifeThread(
            api: api,
            cache: ReadCache(directory: URL.applicationSupportDirectory.appending(path: "lifelog/life-thread")),
            generation: parties.generation,
            now: now)
        self.cache = cache
        asks = ThreadAsks(cache: cache)
        self.now = now
        self.setBadge = setBadge
        self.path = path
        let endpoint = tokens.load()?.endpoint
        pairedOrigin = endpoint?.origin
        pairedClientID = endpoint?.clientID
        if let endpoint, let kept = cache.load(DesignCatalog.cacheKey(clientID: endpoint.clientID)),
            let value = try? DesignCatalog.parsed(kept.text)
        {
            designRead.apply(.succeeded(value, kept.at))
        }
        if let kept = cache.load(Self.settingsKey), let value = try? SettingsView.parsed(kept.text) {
            settings.apply(.succeeded(value, kept.at))
        }
        if let kept = thread.keptRead, let value = try? ThreadRead.parsed(kept.text) {
            parties.remember(value.parties, at: kept.at, pairing: parties.generation.current)
            asks.items.apply(.succeeded(value, kept.at))
        }
        asks.holdMatter = { [weak self] in await self?.holdMatter($0, isHis: $1) ?? false }
        messaging.noteRead = { [weak self] result, asked in
            let event: ReadState<Bool>.Event =
                switch result {
                case .success: .succeeded(true, asked)
                case .failure(let error): .failed(error)
                }
            self?.recordConnection(event, asked: asked)
        }
        messaging.isOutOfReach = { [weak self] in self?.isOutOfReach ?? true }
        // A chat's answers are never queued (D18): out of reach, his words go back to its composer.
        messaging.answer = { [weak self] in await self?.answer($0, queueIfOutOfReach: false) ?? .idle }
        messaging.commitDraftEdit = { [weak self] in await self?.commitDraftEdit($0, mayQueue: false) }
        messaging.handBackMatter = { [weak self] in await self?.asks.handBackMatter($0) }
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
    /// Since when Life cannot be reached, the same on every screen that says so (`OutOfReachNotice.title(since:)`, `messagingLine(since:)`).
    var outOfReachSince: Date? { isOutOfReach ? lostSince ?? seenOutOfReachAt : nil }
    /// Dates the first sight of Life out of reach, for a path that is gone; clears it once Life is back.
    func noteReach() { seenOutOfReachAt = isOutOfReach ? seenOutOfReachAt ?? now() : nil }
    /// Out of reach because the phone has no way out (not because the Mac does not answer).
    var isOffline: Bool { !hasPath || lost == .offline }
    /// Whether Life answers: its thread read, the one every screen starts from.
    var link: LinkState { outcome.link(hasRead: asks.items.value != nil) }

    func state(of key: ActionKey) -> ActionState<ActionProof> { runs[key] ?? .idle }

    /// Forgets an action's result once the screen has shown it.
    func forget(_ key: ActionKey) { runs.forget(key) }

    // MARK: Reads

    /// Coming forward: the thread's asks, unless read in the last 30 s (a card's push says what changed since). The
    /// design catalog is read beside it, never ahead: a slow catalog read never holds the thread or a queued answer.
    func refreshOnForeground() async {
        Task { await refreshDesignCatalog() }
        // His settings may have changed on the Mac or by his words: the phone carries out its own.
        Task { await refreshSettings() }
        // A read kept from the last launch is not one of this launch: Life may be gone since, and only a read says so.
        if hasReadSinceLaunch, let read = asks.items.loadedAt, now().timeIntervalSince(read) < Self.foregroundReadsAfter
        {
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
        let key = DesignCatalog.cacheKey(clientID: endpoint.clientID)
        await load(
            { event in
                guard self.pairedOrigin != nil else { return }
                self.designRead.apply(event)
            }, key: key, keep: { self.cache.store($0, key: key, asked: $1) }, held: { self.designRead.value }
        ) {
            try await $0.readDesignCatalog(ifNot: $1)
        }
    }

    /// Whether the first read is still missing and worth trying again.
    var needsRetry: Bool { asks.items.needsRetry }

    func retryFirstReads() async { if asks.items.needsRetry { await refreshItems() } }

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
        _ = await refreshItemsChecked(sparingResults: sparingResults)
    }

    /// Runs `refreshItems` and returns the outcome of the pass this caller awaited (never inferred from a prior
    /// foreground pass's `loadedAt` if the queued pass failed).
    func refreshItemsChecked(sparingResults: Bool = false) async -> ReadOutcome {
        hasReadSinceLaunch = true
        let outcome = await load(
            { self.asks.items.apply($0) }, key: "read_thread", keep: { self.thread.keep(read: $0, at: $1) },
            held: { self.asks.items.value }
        ) {
            try await $0.readThread(before: nil, ifNot: $1)
        }
        updateBadge()
        // Only a whole read that succeeded says what is no longer open: a cached or failed one does not.
        if outcome == .succeeded, let asked = asks.items.loadedAt, let read = asks.items.value {
            asks.reconcile(read, asked: asked, scroll: &thread.scroll)
            thread.adopt(read.entries, asked: asked)
            let open = Set(read.asks.compactMap(\.openPushId))
            await Self.removeNotifications(deliveredBefore: asked, sparingResults: sparingResults) {
                !open.contains($0)
            }
        }
        return outcome
    }

    /// A card answered anywhere (here, in another app, withdrawn) leaves his notifications too: on a read, only one
    /// delivered before the read was asked, or on Life's push naming the cards that left (`NotificationRoute.removed`),
    /// which spares the result of his answer from a notification (`sparingResults`). Only that push names a quick
    /// suggestion's (`withSuggestions`): his inbox never holds one, so a read says nothing of it.
    /// Off the main actor: the notification center's calls are synchronous IPC (`IncidentNotifier.remove`).
    @concurrent nonisolated static func removeNotifications(
        deliveredBefore asked: Date = .distantFuture, sparingResults: Bool = false, withSuggestions: Bool = false,
        where isGone: @Sendable (String) -> Bool
    ) async {
        #if DEBUG
            if E2E.isOn { return }  // the simulator's notification center may never answer
        #endif
        let center = UNUserNotificationCenter.current()
        let gone = await center.deliveredNotifications().filter {
            let info = $0.request.content.userInfo
            guard $0.date < asked, !(sparingResults && info[IncidentNotifier.resultKey] != nil),
                let route = NotificationRoute(userInfo: info), let pushId = route.pushId,
                withSuggestions || route.pushId == route.cardPushId
            else {
                return false
            }
            return isGone(pushId)
        }
        center.removeDeliveredNotifications(withIdentifiers: gone.map(\.request.identifier))
    }

    /// A person's or organization's page (`<ref>/now`), read when their profile opens, bound to `(origin, clientID)`.
    func refreshPerson(_ ref: String, at origin: URL? = nil, clientID: String? = nil) async {
        let targetOrigin = origin ?? pairedOrigin
        let targetClient = clientID ?? pairedClientID
        await load(
            {
                self.person[ref, default: ReadState()].apply($0)
                ReadState.trim(&self.person, to: Self.pagesKept, keeping: ref)
            }, key: "person-\(ref)",
            origin: targetOrigin, clientID: targetClient
        ) {
            try await $0.fetch("\(ref)/now", at: targetOrigin, clientID: targetClient)
        }
    }

    /// A matter's page (`read_matter`): serialized and coalesced per matter and pairing via `matterFetches`, cached in
    /// `matters[id]` so returning or deep-linking renders immediately while refreshing, bound to `(origin, clientID)`.
    func refreshMatter(_ id: String, at origin: URL? = nil, clientID: String? = nil) async {
        let targetOrigin = origin ?? pairedOrigin
        let targetClient = clientID ?? pairedClientID
        await matterFetches.run(
            "read_matter-\(id)",
            deliver: {
                self.matters[id, default: ReadState()].apply($0)
                ReadState.trim(&self.matters, to: Self.pagesKept, keeping: id)
            }
        ) {
            [self] in
            let (asked, pairing) = (now(), parties.generation.current)
            recordConnection(.started as ReadState<Matter>.Event, asked: asked)
            let event: ReadState<Matter>.Event
            do {
                let text = try await api.readMatter(id, at: targetOrigin, clientID: targetClient)
                let matter = try Matter.parsed(text)
                guard pairing == parties.generation.current else { return nil }
                parties.remember(matter.parties, at: asked, pairing: pairing)
                event = .succeeded(matter, asked)
            } catch {
                guard pairing == parties.generation.current else { return nil }
                event = .failed(MCPError.of(error))
            }
            if case .failed(.notPaired) = event, isCurrentPairing(origin: targetOrigin, clientID: targetClient) {
                forgetPairing()
                return nil
            }
            recordConnection(event, asked: asked)
            return event
        }
    }

    /// His directory, read when the person picker opens.
    func refreshPeople() async {
        await load({ self.people.apply($0) }, key: "people") { try await $0.readPeople() }
    }

    /// What Life reads on his Mac and what it can connect, read by the onboarding.
    func refreshIntegrations() async {
        await load({ self.integrations.apply($0) }, key: "integrations") {
            try await $0.readIntegrations()
        }
    }

    private static let settingsKey = "read_settings"

    /// His settings, read when Settings or a settings block opens and after each change.
    func refreshSettings() async {
        await load(
            { event in
                self.settings.apply(event)
                if case .succeeded(let view, _) = event { self.appliesSettings(view) }
            }, key: Self.settingsKey,
            keep: { self.cache.store($0, key: Self.settingsKey, asked: $1) }, held: { nil }
        ) { api, _ in try await api.readSettings() }
    }

    /// His instructions with History, read when the Instructions page opens and after each change.
    func refreshInstructions() async {
        await load({ self.instructions.apply($0) }, key: "read_instructions") {
            try await $0.readInstructions(history: true)
        }
    }

    /// A `life:` link's page (`fetch`): serialized and coalesced per ref and pairing via `linkFetches` so every waiting
    /// view receives the result, bound to `(origin ?? pairedOrigin, clientID ?? pairedClientID)` at transport
    /// selection, and updating shared connection bookkeeping (`recordConnection`).
    func fetch(_ ref: String, at origin: URL? = nil, clientID: String? = nil) async {
        let targetOrigin = origin ?? pairedOrigin
        let targetClient = clientID ?? pairedClientID
        await linkFetches.run(
            "fetch-\(ref)",
            deliver: {
                self.links[ref, default: ReadState()].apply($0)
                ReadState.trim(&self.links, to: Self.pagesKept, keeping: ref)
            }
        ) { [self] in
            let (asked, pairing) = (now(), parties.generation.current)
            recordConnection(.started as ReadState<LifeLinkRead>.Event, asked: asked)
            guard
                let event = await LifeLinkRead.read(
                    ref, at: targetOrigin, clientID: targetClient, api: api, generation: parties.generation, now: now),
                pairing == parties.generation.current
            else {
                return nil
            }
            if case .failed(.notPaired) = event, isCurrentPairing(origin: targetOrigin, clientID: targetClient) {
                forgetPairing()
            }
            recordConnection(event, asked: asked)
            return event
        }
    }

    /// A read made outside the store's own (a draft-ready tap's): its answer still says whether Life could be reached.
    func readNotingReach<T: Sendable>(_ read: @Sendable () async throws -> T) async throws -> T {
        let asked = now()
        do {
            let value = try await read()
            recordConnection(ReadState<Bool>.Event.succeeded(true, asked), asked: asked)
            return value
        } catch {
            recordConnection(ReadState<Bool>.Event.failed(MCPError.of(error)), asked: asked)
            throw error
        }
    }

    private func recordConnection<V: Sendable>(_ event: ReadState<V>.Event, asked: Date) {
        connection.note(event, asked: asked)
        if lost != connection.lost {
            lost = connection.lost
            lostSince = lost == nil ? nil : lostSince ?? asked
        }
    }

    /// An appointment Life added to his calendar (`read_appointments`): read when its sheet opens, kept by the sheet.
    func readAppointment(_ key: AppointmentKey, _ update: @escaping (ReadState<Appointment>.Event) -> Void) async {
        await load(update, key: "read_appointments-\(key.id)") {
            try await $0.readAppointment(key, at: nil, clientID: nil)
        }
    }

    /// The read `key`, one pass at a time (`ReadFlights`): its value applies as of when its pass began, and its text is
    /// kept for a cold start by `keep`, if any. A read of the Life paired before this one applies nothing, not even its
    /// failure (`PairingGeneration`).
    private func load<V: ParsedRead & NamesParties>(
        _ update: @escaping (ReadState<V>.Event) -> Void, key: String, origin: URL? = nil, clientID: String? = nil,
        fetch: @escaping @Sendable (any LifeAPI) async throws -> String
    ) async {
        await load(update, key: key, origin: origin, clientID: clientID, held: { nil }) { api, _ in
            try await fetch(api)
        }
    }

    /// A versioned read (`VersionedRead`) is asked `ifNot` the version of the value `held` as its pass begins: while
    /// Life says nothing changed, that value holds, read as of now, and its kept copy stays as it is.
    @discardableResult
    private func load<V: ParsedRead & NamesParties>(
        _ update: @escaping (ReadState<V>.Event) -> Void, key: String, origin: URL? = nil, clientID: String? = nil,
        keep: ((String, Date) -> Void)? = nil,
        held: @escaping () -> V?,
        fetch: @escaping @Sendable (any LifeAPI, _ ifNot: String?) async throws -> String
    ) async -> ReadOutcome {
        await flights.runChecked(key) { [self] in
            let (asked, pairing, held) = (now(), parties.generation.current, held())
            let versioned = held as? any VersionedRead
            let ifNot = versioned?.version
            // Every read says whether Life could be reached (`whyOutOfReach`).
            let apply = { (event: ReadState<V>.Event) in
                self.recordConnection(event, asked: asked)
                update(event)
            }
            apply(.started)
            guard let text = await parties.generation.answer({ try await fetch(api, ifNot) }) else {
                return .stalePairing
            }
            do {
                let read = try text.get()
                if let held, versioned?.isUnchanged(by: read) == true {
                    apply(.succeeded(held, asked))
                    return .succeeded
                }
                let value = try await Self.parsed(read, as: V.self)
                // Another Life paired while it was decoded: nothing of this one applies (and nothing is kept).
                guard pairing == parties.generation.current else { return .stalePairing }
                keep?(read, asked)
                parties.remember(value.parties, at: asked, pairing: pairing)
                apply(.succeeded(value, asked))
                return .succeeded
            } catch let error as MCPError {
                guard pairing == parties.generation.current else { return .stalePairing }
                if error == .notPaired, isCurrentPairing(origin: origin, clientID: clientID) {
                    forgetPairing()
                }
                apply(.failed(error))
                return ReadOutcome.of(error)
            } catch {
                guard pairing == parties.generation.current else { return .stalePairing }
                apply(.failed(.unreadable))
                return .failed(MCPError.unreadable.reason)
            }
        }
    }

    /// A read's text decoded off the main actor.
    @concurrent private nonisolated static func parsed<V: ParsedRead>(
        _ text: String, as: V.Type
    ) async throws -> V {
        try V.parsed(text)
    }

    /// The count of asks waiting on him, once a read says it.
    func updateBadge() { if let count = asks.waitingCount { setBadge(count) } }

    // MARK: Pairing

    /// Whether a `.notPaired` reply for `(origin, clientID)` applies to the active pairing.
    private func isCurrentPairing(origin: URL?, clientID: String?) -> Bool {
        (origin == nil || origin == pairedOrigin) && (clientID == nil || clientID == pairedClientID)
    }

    /// Life no longer knows this phone (a read says so): nothing of it stays.
    private func forgetPairing() {
        guard pairedOrigin != nil else { return }
        pairedOrigin = nil
        pairedClientID = nil
        startOver()
    }

    /// Another Life, or none: nothing of the last one stays (its reads and their copies, files, asks, answers and their
    /// keys), and every read or action of it still under way applies nothing (`PairingGeneration`).
    private func startOver() {
        cache.clear()
        thread.startOver()
        asks.startOver()
        dropFiles(except: [])
        (designRead, person, matters, links, people, integrations) = (
            ReadState(), [:], [:], [:], ReadState(), ReadState()
        )
        (settings, instructions) = (ReadState(), ReadState())
        (connection, lost, lostSince) = (LifeConnection(), nil, nil)
        parties.startOver()
        messaging.startOver()
        composers.startOver()
        runs.startOver(pairing: parties.generation.current)
    }

    /// Registers this app with Life, has the pairing code approve it, then reads everything as the first proof. The
    /// tokens are kept only once Life approved: a failed pairing leaves the old one working, and throws why.
    func pair(_ link: LifePairing, onStep: (PairStep) -> Void = { _ in }) async throws {
        onStep(.accepting)
        let credentials = try await approve(link)
        tokens.save(credentials)
        pairedOrigin = credentials.endpoint.origin
        pairedClientID = credentials.endpoint.clientID
        // Another Life may be this one: nothing of the last one stays.
        startOver()
        onStep(.reading)
        await refresh()
        await refreshDesignCatalog()
        Task { await proveWebAddress() }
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
