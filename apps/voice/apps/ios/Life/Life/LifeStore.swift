import Foundation
import Incidents
import Library
import LifeConnector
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
    /// His directory (`PeopleList`), for the person picker.
    private(set) var people = ReadState<PeopleList>()
    /// What Life reads and what it can connect (`read_integrations`): the onboarding asks its steps from it.
    private(set) var integrations = ReadState<IntegrationList>()
    /// Mounted `MatterPresentation` IDs whose own read has resolved with a `Matter`, so `RootView` and `AskField`
    /// only target a matter screen that actually loaded.
    private(set) var resolvedMatterPresentations: Set<UUID> = []
    /// Matter IDs known to be held manually by the owner (from `readMatter` or a manual "I'm handling it" tap), so a
    /// lost-reply draft hold never hands back a matter the owner already held manually.
    @ObservationIgnored private var manuallyHeldMatters: Set<String> = []

    func setMatterResolved(_ presentationID: UUID, _ isResolved: Bool) {
        if isResolved {
            resolvedMatterPresentations.insert(presentationID)
        } else {
            resolvedMatterPresentations.remove(presentationID)
        }
    }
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
    /// The exact `AnswerRequest` currently in flight per card ref, keyed by per-attempt `token` so a different
    /// concurrent tap (e.g., Send while Later is running) never inherits the other request's `.running` state and a
    /// late completion after a silence timeout never clears a newer attempt's entry.
    @ObservationIgnored private var runningAnswers: [String: (token: UUID, request: AnswerRequest)] = [:]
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
    @ObservationIgnored private let linkFetches: ReadFanout<LifeLinkRead>
    @ObservationIgnored private let matterFetches: ReadFanout<Matter>
    @ObservationIgnored private var hasReadSinceLaunch = false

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
        linkFetches = ReadFanout(flights: flights, generation: parties.generation)
        matterFetches = ReadFanout(flights: flights, generation: parties.generation)
        runner = LifeActions(api: api, now: now)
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
        // ponytail: the read kept before LifeThread held it (`read_thread`, Dec 2026); drop once every phone has read since.
        if thread.keptRead == nil, let old = cache.load("read_thread") { thread.keep(read: old.text, at: old.at) }
        if let kept = thread.keptRead, let value = try? ThreadRead.parsed(kept.text) {
            parties.remember(value.parties, at: kept.at, pairing: parties.generation.current)
            asks.items.apply(.succeeded(value, kept.at))
        }
        asks.holdMatter = { [weak self] in await self?.holdMatter($0, isHis: $1) ?? false }
        asks.holdMatterOutcome = { [weak self] in
            await self?.holdMatterOutcome($0, isHis: $1, isManual: false) ?? .failed
        }
        asks.isMatterManuallyHeld = { [weak self] in self?.manuallyHeldMatters.contains($0) == true }
        asks.pairingIdentity = { [weak self] in
            guard let origin = self?.pairedOrigin, let clientID = self?.pairedClientID, !clientID.isEmpty else {
                return nil
            }
            return (origin, clientID)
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
    var link: LinkState { outcome.link(hasRead: asks.items.value != nil) }

    func state(of key: ActionKey) -> ActionState<ActionProof> { actions[key] ?? .idle }

    /// Forgets an action's result once the screen has shown it.
    func forget(_ key: ActionKey) { actions.forget(key) }

    // MARK: Reads

    /// Coming forward: the thread's asks, unless read in the last 30 s (a card's push says what changed since).
    func refreshOnForeground() async {
        await refreshDesignCatalog()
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
                case .decision(let pushId, _, _, _)? = NotificationRoute(userInfo: info)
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
            { self.person[ref, default: ReadState()].apply($0) }, key: "person-\(ref)",
            origin: targetOrigin, clientID: targetClient
        ) {
            try await $0.fetch("\(ref)/now", at: targetOrigin, clientID: targetClient)
        }
    }

    /// A matter's page (`read_matter`): serialized and coalesced per matter and pairing via `matterFetches` so every
    /// mounted matter view receives the result, bound to `(origin, clientID)`.
    func readMatter(
        _ id: String, at origin: URL? = nil, clientID: String? = nil,
        _ update: @escaping (ReadState<Matter>.Event) -> Void
    ) async {
        let targetOrigin = origin ?? pairedOrigin
        let targetClient = clientID ?? pairedClientID
        await matterFetches.run("read_matter-\(id)", deliver: update) { [self] in
            let (asked, pairing) = (now(), parties.generation.current)
            recordConnection(.started as ReadState<Matter>.Event, asked: asked)
            let event: ReadState<Matter>.Event
            do {
                let text = try await api.readMatter(id, at: targetOrigin, clientID: targetClient)
                let matter = try Matter.parsed(text)
                guard pairing == parties.generation.current else { return nil }
                parties.remember(matter.parties, at: asked, pairing: pairing)
                if matter.control == .owner {
                    manuallyHeldMatters.insert(id)
                } else {
                    manuallyHeldMatters.remove(id)
                }
                event = .succeeded(matter, asked)
            } catch {
                guard pairing == parties.generation.current else { return nil }
                event = .failed(MCPError.of(error))
            }
            if case .failed(.notPaired) = event,
                (targetOrigin == nil || targetOrigin == pairedOrigin),
                (targetClient == nil || targetClient == pairedClientID)
            {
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

    /// A `life:` link's page (`fetch`): serialized and coalesced per ref and pairing via `linkFetches` so every waiting
    /// view receives the result, bound to `(origin ?? pairedOrigin, clientID ?? pairedClientID)` at transport
    /// selection, and updating shared connection bookkeeping (`recordConnection`).
    func fetch(
        _ ref: String, at origin: URL? = nil, clientID: String? = nil,
        _ update: @escaping (ReadState<LifeLinkRead>.Event) -> Void
    ) async {
        let targetOrigin = origin ?? pairedOrigin
        let targetClient = clientID ?? pairedClientID
        await linkFetches.run("fetch-\(ref)", deliver: update) { [self] in
            let (asked, pairing) = (now(), parties.generation.current)
            recordConnection(.started as ReadState<LifeLinkRead>.Event, asked: asked)
            guard
                let event = await LifeLinkRead.read(
                    ref, at: targetOrigin, clientID: targetClient, api: api, generation: parties.generation, now: now),
                pairing == parties.generation.current
            else {
                return nil
            }
            if case .failed(.notPaired) = event,
                (targetOrigin == nil || targetOrigin == pairedOrigin),
                (targetClient == nil || targetClient == pairedClientID)
            {
                forgetPairing()
            }
            recordConnection(event, asked: asked)
            return event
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

    /// Removes an appointment from a delivered calendar notification, only when its `(life, client)` stamp matches the
    /// pairing currently held by the phone, and sends the removal bound to that exact `(origin, clientID)`.
    @discardableResult
    func removeNotifiedAppointment(_ id: String, life: String?, client: String?) async -> ActionState<ActionProof> {
        guard
            let paired = pairedOrigin,
            let currentClient = pairedClientID,
            DecisionNotification.isOf(life: life, client: client, pairedWith: paired, clientID: currentClient)
        else {
            return .failed(ActionFailure(.notPaired), steps: [])
        }
        return await changeAppointment(id, isOn: false, origin: paired, clientID: currentClient)
    }

    /// His Remove (`isOn` false) or Undo of one, from its sheet or its notification: Life's `failed` fails it, with
    /// Life's reason.
    @discardableResult
    func changeAppointment(
        _ id: String, isOn: Bool, origin: URL? = nil, clientID: String? = nil
    ) async -> ActionState<ActionProof> {
        let api = api
        await perform(.appointment(id)) { [runner] in
            await runner.record(emit: $0) { _ in
                let text = try await api.changeAppointment(id, isOn: isOn, at: origin, clientID: clientID)
                try AppointmentChange.checked(text, isOn: isOn)
                return text
            }
        }
        return state(of: .appointment(id))
    }

    /// Who moves next on matter `id`: he (`isHis`, "I'm handling it", or his edit field opened on its draft) or Life
    /// (his hand-back). Bound to the pairing active at tap time (`target`) so a re-pair never sends an old matter ID
    /// to the new Mac.
    @discardableResult
    func holdMatter(_ id: String, isHis: Bool, for target: PairedLife? = nil) async -> Bool {
        let outcome = await holdMatterOutcome(id, isHis: isHis, for: target, isManual: true)
        return isHis ? outcome == .written : outcome != .failed
    }

    private func holdMatterOutcome(
        _ id: String, isHis: Bool, for target: PairedLife? = nil, isManual: Bool
    ) async -> MatterHoldOutcome {
        guard let life = target ?? pairedLife, life.generation == parties.generation.current else { return .failed }
        let (api, pairing, outcome) = (
            api, actions.pairing, OSAllocatedUnfairLock(initialState: MatterHoldOutcome.failed)
        )
        await perform(.matter(id)) { [runner] in
            await runner.record(emit: $0) { _ in
                let text = try await api.holdMatter(id, isHis: isHis, at: life.origin, clientID: life.clientID)
                outcome.withLock { $0 = MatterHolderAnswer.outcome(of: text) }
                return text
            }
        }
        // Written on a Life paired before this one: nothing of it is this Life's to hand back.
        guard pairing == actions.pairing else { return .failed }
        let result = outcome.withLock { $0 }
        if isManual, result != .failed {
            if isHis { manuallyHeldMatters.insert(id) } else { manuallyHeldMatters.remove(id) }
        }
        return result
    }

    /// His word that matter `id` is done, or dropped (`isDropped`): its open steps end. Bound to the pairing active
    /// when the confirmation opened (`target`) so a re-pair never closes a matter on the new Mac.
    func closeMatter(_ id: String, isDropped: Bool, for target: PairedLife? = nil) async {
        guard let life = target ?? pairedLife, life.generation == parties.generation.current else { return }
        let api = api
        await perform(.matter(id)) { [runner] in
            await runner.record(emit: $0) { _ in
                try await api.closeMatter(id, isDropped: isDropped, at: life.origin, clientID: life.clientID)
            }
        }
    }

    /// His halo settings saved: the aura Life kept, as it answered.
    func saveAura(_ aura: AuraSetting) async throws -> AuraSetting {
        guard let kept = AuraSetting.saved(in: try await api.changeSetting(aura: aura)) else {
            throw MCPError.failed("Life did not keep it.")
        }
        return kept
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
                if error == .notPaired,
                    (origin == nil || origin == pairedOrigin),
                    (clientID == nil || clientID == pairedClientID)
                {
                    forgetPairing()
                }
                apply(.failed(error))
                return ReadOutcome.of(error)
            } catch {
                guard pairing == parties.generation.current else { return .stalePairing }
                let message = "Life's answer was not what this app reads."
                apply(.failed(.failed(message)))
                return .failed(message)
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

    /// Keeps a photo's or file's bytes on Life's Mac, and optionally a copy here (`keepLocal`): the file his next ask
    /// carries. Bound to the pairing active when picked (`target`) so a re-pair never uploads bytes to the new Mac or
    /// caches an old response.
    func upload(
        _ data: Data, name: String, type: String, for target: PairedLife? = nil, keepLocal: Bool = true
    ) async throws -> ThreadFile {
        guard let life = target ?? pairedLife, life.generation == parties.generation.current else {
            throw MCPError.notPaired
        }
        let id = try await api.uploadFile(data, type: type, at: life.origin, clientID: life.clientID)
        guard life.generation == parties.generation.current else { throw MCPError.notPaired }
        let file = ThreadFile(id: id, name: name, type: type, size: data.count)
        if keepLocal { keep(data, as: file) }
        return file
    }

    /// Writes the phone-local cache copy of an uploaded attachment once the composer tray accepts it.
    func keepLocalCopy(_ data: Data, as file: ThreadFile) { keep(data, as: file) }

    /// A file of his thread on the phone: the copy kept, else Life's bytes bound to the current pairing, then kept only
    /// if that pairing is still active. Nil when Life no longer has it or pairing changed mid-download.
    func fileOnPhone(_ file: ThreadFile) async -> URL? {
        guard let life = pairedLife else { return nil }
        let url = Self.keptFile(file)
        if FileManager.default.fileExists(atPath: url.path) { return url }
        guard
            let data = try? await api.readFile(file.id, at: life.origin, clientID: life.clientID),
            life.generation == parties.generation.current
        else { return nil }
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

    /// Instant synchronous lookup for a notification card (cached inbox, held push, or notification payload).
    func cachedNotifiedAsk(
        pushId: String, kept: String?, origin: String?, client: String? = nil, clearNaming: Bool = true
    ) -> ThreadAsk? {
        asks.notifiedAsk(
            pushId: pushId, kept: kept, origin: origin, client: client,
            pairedWith: pairedOrigin, clientID: pairedClientID, at: now(), clearNaming: clearNaming)
    }

    /// Resolves a notification card from Life when not yet cached, refreshing the inbox and falling back to direct
    /// fetch. Rejects an explicitly mismatched `(origin, client)` stamp before touching cache or network, and combines
    /// both reads' outcomes via `LifeLinkRead.combineNotificationMiss(targeted:thread:)` so a confirmed absence never
    /// promises reconnect while an offline failure retries on reconnect.
    func resolveNotifiedAsk(
        pushId: String, kept: String?, origin: String?, client: String? = nil
    ) async -> LifeLinkRead.Resolution {
        if DecisionNotification.isMismatchedStamp(
            life: origin, client: client, pairedWith: pairedOrigin, clientID: pairedClientID)
        {
            return .notFound
        }
        let at = now()
        let startPairing = asks.pairing
        // The card's own read (one card) and the whole thread's go side by side: the card shows as soon as its read lands.
        let whole = Task { await refreshItemsChecked() }
        let targeted: DecisionNotification.Lookup
        if let paired = pairedLife {
            let currentClient = pairedClientID
            targeted = await DecisionNotification.lookup(
                pushId: pushId, kept: kept, life: origin, client: client,
                pairedWith: paired.origin, clientID: currentClient,
                readPush: { [api] in try await api.readInbox(pushId: pushId, at: $0, clientID: currentClient) })
            if case .found(let check) = targeted, paired.generation == parties.generation.current {
                return asks.hold(ThreadAsk(check: check), at: at) ? .ask(check.ref) : .notFound
            }
        } else {
            targeted = .notFound
        }
        let outcome = await whole.value
        guard asks.pairing == startPairing else { return .stalePairing }
        let matchedAsk = asks.items.value?.asks.first { $0.openPushId == pushId || $0.check?.pushId == pushId }
        let threadRef = matchedAsk?.check != nil ? matchedAsk?.ref : nil
        let threadUnreadable = matchedAsk != nil && matchedAsk?.check == nil
        let cachedRef: String? =
            if case .notFound = targeted {
                nil
            } else if case .succeeded = outcome {
                nil
            } else {
                asks.cachedNotifiedAskRef(
                    pushId: pushId, kept: kept, origin: origin, client: client,
                    pairedWith: pairedOrigin, clientID: pairedClientID)
            }
        return LifeLinkRead.finalizeNotificationMiss(
            targeted: targeted, thread: outcome, threadRef: threadRef,
            threadUnreadable: threadUnreadable, cachedRef: cachedRef)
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
    /// answer from a notification is tried at once). Validates the tap's captured `PairedLife` before either queueing
    /// or sending so a re-pair between tap and task execution never queues or sends to the new Mac, and returns the
    /// pairing-scoped action state captured immediately after send (before any post-send refresh).
    @discardableResult
    func answer(_ request: AnswerRequest, for life: PairedLife? = nil, queueIfOutOfReach: Bool? = nil) async
        -> ActionState<ActionProof>
    {
        let key = ActionKey.answer(ref: request.ref)
        let target = life ?? pairedLife
        guard let target else {
            guard !state(of: key).isRunning else { return .failed(ActionFailure(.notPaired), steps: []) }
            await refuseUnpaired(key)
            return state(of: key)
        }
        guard target.generation == parties.generation.current else {
            return .failed(ActionFailure(.notPaired), steps: [])
        }
        // A send in flight is never replaced or queued over: the old and the new would both go out.
        if state(of: key).isRunning {
            return runningAnswers[request.ref]?.request == request ? state(of: key) : .anotherAnswerRunning
        }
        let shouldQueue = queueIfOutOfReach ?? (life == nil)
        if shouldQueue, isOutOfReach, let clientID = target.clientID, !clientID.isEmpty, !request.isUndo {
            asks.queue(request, origin: target.origin, clientID: clientID, at: now())
            updateBadge()
            return .idle
        }
        // Leaving the app mid-request does not stop the send.
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "answer") { awake.end() }
        if request.isUndo { asks.unsettle(request.ref) }
        let (shown, pairing) = (asks.ask(request.ref), asks.pairing)
        await send(request, for: target)
        let outcome: ActionState<ActionProof> = target.generation == actions.pairing ? state(of: key) : .idle
        awake.end()
        // The button shows its done for a moment; then, as the card closes, its row is settled at once, before Life's read.
        if let shown, ThreadAsks.settles(shown, by: request, as: outcome) {
            if shouldQueue { try? await Task.sleep(for: .seconds(1)) }
            asks.keepAnswered(shown, by: request, at: now(), pairing: pairing)
        }
        await refreshItems()
        return outcome
    }

    /// His answer naming who an ask is about: who it is (`who`) or no one (`who` nil).
    func answerNaming(_ check: Decision, _ request: AnswerRequest?, who: String?, for target: PairedLife? = nil) async {
        guard let request else { return }
        let life = target ?? pairedLife
        guard let life, life.generation == parties.generation.current else { return }
        asks.named(check, who: who)
        await answer(request, for: life, queueIfOutOfReach: true)
    }

    /// Starts naming who `check` is about: his directory is read for the Ask Life field's search.
    func startNaming(_ check: Decision) {
        asks.startNaming(check)
        Task { await refreshPeople() }
    }

    /// The field's Send while naming.
    func nameTyped(for target: PairedLife? = nil) async {
        guard let (check, request, who) = asks.typedName(among: people.value) else { return }
        await answerNaming(check, request, who: who, for: target)
    }

    /// His change of a draft sent: by hand, Life replaces the card with his exact text (ordered after any in-flight
    /// matter hand-back); by words, its agent redoes it. Bound to the edit session and exact visible words captured at
    /// Send tap time so typing more words, cancelling/reopening the same card, or a competing answer during hand-back
    /// never submits stale or newly-typed words or clears the field.
    func commitDraftEdit(_ submission: ThreadAsks.DraftEditSubmission, for target: PairedLife? = nil) async {
        guard !state(of: .answer(ref: submission.edit.ref)).isRunning else { return }
        guard
            let request = await asks.waitForHandBackAndCommit(
                submission, isCardBusy: { self.state(of: .answer(ref: submission.edit.ref)).isRunning })
        else { return }
        await answer(request, for: target, queueIfOutOfReach: true)
        asks.changeSettled(request.ref)
    }

    /// His Later on an ask: until his own time, or (none) Life picks until when.
    func later(_ ref: String, until: Date? = nil, for target: PairedLife? = nil) async {
        await answer(.later(ref, until: until), for: target, queueIfOutOfReach: true)
    }

    /// His Undo of an answer or a send (`answer_decision`'s `undo`): an attempt; the ask says how it went.
    func undo(_ ref: String, for target: PairedLife? = nil) async {
        await answer(.undoing(ref), for: target, queueIfOutOfReach: false)
    }

    /// The Life the phone is paired with now, as an answer decided now captures it (`PairedLife`).
    var pairedLife: PairedLife? {
        pairedOrigin.map { PairedLife(origin: $0, clientID: pairedClientID, generation: parties.generation.current) }
    }

    /// The answer's call alone, until Life's answer to it, to the Life it was decided for (`life`) and no other: one
    /// decided under an earlier pairing, or none, is refused here and never sent.
    private func send(_ request: AnswerRequest, for life: PairedLife?) async {
        let key = ActionKey.answer(ref: request.ref)
        guard actions[key]?.isRunning != true else { return }
        guard let life else { return await refuseUnpaired(key) }
        guard life.generation == parties.generation.current else { return }
        let (tap, generation) = (asks.taps.key(for: request), parties.generation)
        let runToken = UUID()
        runningAnswers[request.ref] = (runToken, request)
        defer {
            if runningAnswers[request.ref]?.token == runToken { runningAnswers[request.ref] = nil }
        }
        let isSilenced = await perform(key, tap: tap) { [runner] in
            await runner.answer(
                request, key: tap, at: life.origin, clientID: life.clientID,
                whilePaired: { generation.current == life.generation }, emit: $0)
        }
        // Silenced, its tap's key stays: the same tap may already run again with it.
        if !isSilenced, life.generation == actions.pairing, let ended = actions[key] {
            asks.taps.ended(request, as: ended)
        }
    }

    /// An action with no Life to go to: refused before anything leaves the phone, as not paired.
    private func refuseUnpaired(_ key: ActionKey) async {
        await perform(key) { emit in
            emit(.started)
            emit(.failed(ActionFailure(.notPaired)))
        }
    }

    // MARK: Offline

    /// Back in reach, pending draft hand-backs go first, then queued answers (`ThreadAsks.flushAll`), then the asks
    /// are read again. One ordered recovery entry point for both foreground refresh and reconnect.
    func flushQueued() async {
        guard !isOutOfReach, let origin = pairedOrigin, let clientID = pairedClientID, !clientID.isEmpty else { return }
        let hadQueued = !asks.queued.entries.isEmpty
        let generation = parties.generation
        await asks.flushAll(origin: origin, clientID: clientID) { entry in
            let key = ActionKey.answer(ref: entry.request.ref)
            // Never overwrite an already-running answer's ownership token; return `.running` so `flush` retains it.
            if state(of: key).isRunning { return state(of: key) }
            let life = PairedLife(origin: entry.origin, clientID: entry.clientID, generation: generation.current)
            let runToken = UUID()
            runningAnswers[entry.request.ref] = (runToken, entry.request)
            defer {
                if runningAnswers[entry.request.ref]?.token == runToken { runningAnswers[entry.request.ref] = nil }
            }
            await perform(key, tap: entry.key) { [runner] in
                await runner.answer(
                    entry.request, key: entry.key, at: life.origin, clientID: life.clientID,
                    whilePaired: { generation.current == life.generation }, emit: $0)
            }
            return state(of: key)
        }
        if hadQueued {
            updateBadge()
            await refreshItems()
        }
    }

    /// The count of asks waiting on him, once a read says it.
    private func updateBadge() { if let count = asks.waitingCount { setBadge(count) } }

    // MARK: Notifications

    /// The card a notification names, as the Life paired now has it (`DecisionNotification.card`): every answer from a
    /// notification's button asks it first, so none reaches another Life's card.
    func notifiedCard(
        pushId: String, kept: String?, life: String?, client: String? = nil
    ) async -> (check: Decision, life: PairedLife)? {
        guard let paired = pairedLife else { return nil }
        let currentClient = pairedClientID
        guard
            let check = await DecisionNotification.card(
                pushId: pushId, kept: kept, life: life, client: client,
                pairedWith: paired.origin, clientID: currentClient,
                readPush: { [api] in try await api.readInbox(pushId: pushId, at: $0, clientID: currentClient) })
        else { return nil }
        return (check, paired)
    }

    // MARK: Pairing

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
        (designRead, person, resolvedMatterPresentations, people, integrations) = (
            ReadState(), [:], [], ReadState(), ReadState()
        )
        (connection, lost, lostSince) = (LifeConnection(), nil, nil)
        parties.startOver()
        actions.startOver(pairing: parties.generation.current)
        runningAnswers.removeAll()
        manuallyHeldMatters.removeAll()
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
