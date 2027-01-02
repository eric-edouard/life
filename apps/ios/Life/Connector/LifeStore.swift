import Glance
import LifeCache
import LifeActions
import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeTransport
import LifeWire
import Foundation
import LifeUI
import MacLink
import Observation
import os
import ServerAPI
import SwiftUI
import UserNotifications

/// The phone's reads and answers to thread cards. Transport is `LifeTransport` over `LifeWire`; state belongs to
/// `LifeReadState`, `LifeActions`, `LifeThreadState` and `LifeMessaging`. A cold start uses the last good read, so a
/// screen stays filled when Life is out of reach. A view reads what it draws from the store that holds it, in its
/// environment (`View.stores(in:)`), and comes here for actions, the pairing and whether Life can be reached.
@MainActor @Observable
final class LifeStore {
    /// The thread's cards and his part in them.
    let cards: ThreadRequests
    let hostUpdates = HostUpdates()
    let hostMove = HostMoveState()
    /// When set, `PairingPage` launches the QR scanner immediately on open (used by "Connect new computer" and move push).
    var autoStartPairingScanner = false
    /// Unlocking his computer from this iPhone.
    let unlock: UnlockStore
    /// Live voice presence, voice catalog, session lifecycle, and provider key management.
    let liveVoice = LiveVoiceCoordinator()
    /// Keychain-backed logins, payment cards, computer password, and host backup custody.
    let vault = VaultStore()
    /// Hidden people, chats, and matters: temporary reveal, cache suppression, background purge, and hide/show acts.
    let hidden = HiddenContentController()
    /// The Search tab's live query, results, and local recents.
    let searchHistory: SearchHistoryStore

    var hostExchange: HostUpdates.Exchange? {
        guard let connector = api as? MCPLifeAPI else { return nil }
        return connector.hostUpdate
    }
    let designReadStore: ReadStore<DesignCatalog>
    private var designRead: ReadState<DesignCatalog> {
        get { designReadStore[""] }
        set { designReadStore.replace(newValue) }
    }
    var designCatalog: DesignCatalog { designRead.value ?? .builtIn }
    /// A person's or organization's page, by ref: what their profile shows.
    let personStore: ReadStore<PersonNow>
    var person: [String: ReadState<PersonNow>] { personStore.pages }
    /// A person's deterministic channels (`<ref>/reach`), fetched ahead of `<ref>/now` on a cold open.
    let personReachStore: ReadStore<ReachPage>
    var personCache: ReadCache?
    /// A matter's page, by id: what its full-screen view shows (cached across opens so deep links render immediately).
    let mattersStore: ReadStore<Matter>
    var matters: [String: ReadState<Matter>] { mattersStore.pages }
    /// A project's page, by id (`ProjectPage`).
    let projectsStore: ReadStore<ProjectInFull>
    /// A `life:` link's fetched page, by ref: cached across opens so evidence deep links render immediately.
    let linksStore: ReadStore<LifeLinkRead>
    var links: [String: ReadState<LifeLinkRead>] { linksStore.pages }
    /// The most pages `person`, `matters` and `links` each keep: past it, the one read longest ago goes.
    private static let pagesKept = 40
    /// His directory (`PeopleList`), for the person picker.
    let peopleStore: ReadStore<PeopleList>
    var people: ReadState<PeopleList> {
        get { peopleStore[""] }
        set { peopleStore.replace(newValue) }
    }
    /// What Life reads and what it can connect (`read_integrations`): the onboarding cards its steps from it.
    let integrationsStore: ReadStore<IntegrationList>
    var integrations: ReadState<IntegrationList> {
        get { integrationsStore[""] }
        set { integrationsStore.replace(newValue) }
    }
    /// His settings (`read_settings`): the Settings screen and Ask Life's settings block draw only from it. Kept, so the
    /// screen's first frame shows the last read.
    let usagePeriod = ReportingPeriod("reporting.analytics")
    let errorPeriod = ReportingPeriod("reporting.diagnostics")
    let settingsStore: ReadStore<SettingsView>
    /// The Lives connected to his (`read_connected_lives`): all of them under "", one with its whole history under its id.
    let connectedLivesStore: ReadStore<ConnectedLives>
    /// His computer's load, while its page is in front.
    let computerLoadStore: ReadStore<ComputerLoad>
    let screenTodayStore: ReadStore<ScreenToday>
    var settings: ReadState<SettingsView> {
        get { settingsStore[""] }
        set { settingsStore.replace(newValue) }
    }
    /// Each new read of his settings, for the phone to carry out its own (`PhoneSettings`). Not the one kept from the
    /// last launch: what it said is already where the phone keeps it.
    @ObservationIgnored var appliesSettings: (SettingsView) -> Void = { _ in }
    /// Active voices-screen hook for names typed or dictated in the persistent bottom bar.
    @ObservationIgnored var voiceNameTypedHandler: (id: UUID, handle: (String, PairedLife?) async -> Bool)?
    /// His instructions (`read_instructions`, with History), for the Instructions page.
    let instructionsStore: ReadStore<InstructionsView>
    var instructions: ReadState<InstructionsView> {
        get { instructionsStore[""] }
        set { instructionsStore.replace(newValue) }
    }
    /// His registered agents (`read_registered_agents`), for Settings → Automation.
    let agentsStore: ReadStore<RegisteredAgents>
    var agents: ReadState<RegisteredAgents> {
        get { agentsStore[""] }
        set { agentsStore.replace(newValue) }
    }
    /// What his workers are doing now (`read_agent_work`): the session pill's second row and its list.
    let agentWorkStore: ReadStore<AgentWorkNow>
    var agentWork: ReadState<AgentWorkNow> {
        get { agentWorkStore[""] }
        set { agentWorkStore.replace(newValue) }
    }
    /// His setting changes on their way, one at a time for each setting.
    @ObservationIgnored let settingSaves = SettingSaves()
    /// His act on an AI account is on its way: no second one starts, wherever he tries.
    var isActingOnAIAccount = false
    /// What the Home Screen widget draws.
    @ObservationIgnored let homeGlance = HomeGlancePublisher()
    /// What the Apple Watch shows and answers; wired by `AppDelegate`.
    @ObservationIgnored var watch: WatchRelay?
    /// Everyone the reads name, and their pictures.
    let parties: PartyBook
    /// The Messaging tab's reads, noted in this store's one `LifeConnection` through the reach seam.
    let messaging: MessagingStore
    /// Each chat page's composer, by chat: the one copy its field, `messaging` and RootView read.
    let composers = ComposerStore<AskAttachment>()
    /// Every composer's files on their way to Life's Mac, whatever page he is on.
    @ObservationIgnored let uploads: Uploads

    /// What an action acts on: the store makes every key itself, so a screen cards for the state of what it shows.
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

    /// A pairing link he opened (the Camera, a paste): the pairing turn cards it, then checks it (`PairingCard`). A link
    /// could come from anywhere, so nothing is kept until he says so there.
    var pairOffer: PairOffer?

    /// Whether the paired Life can be reached right now, and which pairing is active.
    let reachability: LifeReachability
    /// Settings, instruction, and profile actions exposed without observing `LifeStore`.
    @ObservationIgnored lazy var settingsActions = LifeSettingsActions(life: self)
    /// The Life this phone is paired with: set by a pairing, gone once Life no longer knows it (a read says so).
    var pairedOrigin: URL? { reachability.pairedOrigin }
    /// Nonsecret identifier of the active pairing (`endpoint.clientID`), distinguishing Mac Link Macs on loopback.
    var pairedClientID: String? { reachability.pairedClientID }
    /// Re-read current system tokens on reconnect and renewal. Nil means the owner disabled activities.
    @ObservationIgnored var liveActivityTokens: () -> [(askId: UUID?, hex: String)]? = { [] }
    /// A message he approved began to go: what comes back hears how it ended (`SendLiveActivity`).
    @ObservationIgnored var sendBegan: (() -> (ActionState<ActionProof>) -> Void)?
    /// When the dictation for Life's chat under way began (nil: none records), and whether he is out of the app
    /// (`DictationLiveActivity`).
    @ObservationIgnored var dictationChanged: ((Date?, _ isAway: Bool) -> Void)?
    /// Since when the newest reads have found Life out of reach.
    var lostSince: Date? { reachability.lostSince }
    /// When this phone first saw Life out of reach (`noteReach`): a path that is gone makes no read to date it.
    var seenOutOfReachAt: Date? { reachability.seenOutOfReachAt }

    /// Registers with Life and has the pairing code approve it (`LifeOAuth`); a test or a fixture gives its own.
    typealias Approve = @Sendable (LifePairing) async throws -> LifeCredentials

    let tokens: any TokenStore
    let approve: Approve
    let api: any LifeAPI
    let cache: ReadCache
    let runner: LifeActions
    /// His one conversation with Life's main session.
    let thread: LifeThread
    let now: @Sendable () -> Date
    /// The app's toasts: `ToastHost` alone draws them.
    @ObservationIgnored let toasts = Toasts()
    /// Cached non-secret Vault counts and computer statuses, cleared on pairing change.
    @ObservationIgnored lazy var vaultSummary: VaultSummary = makeVaultSummary()

    private func makeVaultSummary() -> VaultSummary {
        let logins = vault.savedLogins
        let cards = vault.savedCards
        let macPassword = vault.macPassword
        let readCards: (@MainActor @Sendable () async -> [SavedCard]?)?
        if PhoneServices.keepsPaymentCards {
            readCards = { @MainActor @Sendable () async -> [SavedCard]? in
                await cards.readAvailableMetadata(requireComplete: true)
            }
        } else {
            readCards = nil
        }
        let readPassword: (@MainActor @Sendable () async -> Bool?)?
        if PhoneServices.canUnlockComputer {
            readPassword = { @MainActor @Sendable [weak self] () async -> Bool? in
                guard let self, let link = self.pairedComputer else { return false }
                return await macPassword.readPresence(for: link)
            }
        } else {
            readPassword = nil
        }
        return VaultSummary(
            readLogins: { await logins.readAvailableMetadata(requireComplete: true) },
            readCards: readCards,
            readPassword: readPassword,
            readSessions: { [weak self] in
                guard let self else { throw CancellationError() }
                return try await self.readRetainedSessions()
            },
            readOnePassword: { [weak self] in
                guard let self else { throw CancellationError() }
                return try await self.readOnePasswordStatus()
            },
            now: now
        )
    }
    let setBadge: @MainActor (Int) -> Void
    /// The phone's network path, which the pendant's sync follows too.
    let path: NetworkPath
    /// Empties `Thumbnails` with the file cache: a photo he hid, or another pairing's, is never kept decoded.
    @ObservationIgnored private var thumbnailsDrop: NSObjectProtocol?
    /// One read of each kind at a time, plus one more pass.
    @ObservationIgnored private var hasReadSinceLaunch = false

    nonisolated static let sharedTokens = LifeToken(
        defaults: AppGroup.defaults, destination: PhoneServices.pairingDestination)
    nonisolated static let sharedSession = LifeSession(store: sharedTokens, lockURL: AppGroup.refreshLock)
    static func appTokens() -> LifeToken { sharedTokens }

    init(
        tokens: any TokenStore = LifeStore.appTokens(),
        api: (any LifeAPI)? = nil,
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
        let api =
            api
            ?? MCPLifeAPI(
                client: MCPClient(
                    session: (tokens as? LifeToken) === Self.sharedTokens
                        ? Self.sharedSession : LifeSession(store: tokens),
                    activityRegistration: { owner, enabled, replacing, above in
                        try ActivityKeys.device(directory: AppGroup.container).registration(
                            owner: owner, enabled: enabled, replacing: replacing, above: above)
                    }))
        self.api = api
        uploads = Uploads(
            stayAwake: {
                let awake = Awake()
                awake.id = UIApplication.shared.beginBackgroundTask(withName: "uploads") { awake.end() }
                return awake.end
            },
            keepUnlocked: { UIApplication.shared.isIdleTimerDisabled = $0 },
            failed: { [toasts] why in
                toasts.post(Toast(mark: .clip, title: why), about: .notice("upload"), stay: .seconds(5))
            })
        parties = PartyBook(pictures: PictureCache(directory: pictures, api: api), generation: PairingGeneration())
        personStore = ReadStore(generation: parties.generation, capacity: Self.pagesKept)
        personReachStore = ReadStore(generation: parties.generation, capacity: Self.pagesKept)
        personCache = Self.personPageCache(tokens)
        mattersStore = ReadStore(generation: parties.generation, capacity: Self.pagesKept)
        projectsStore = ReadStore(generation: parties.generation, capacity: Self.pagesKept)
        linksStore = ReadStore(generation: parties.generation, capacity: Self.pagesKept)
        designReadStore = ReadStore(generation: parties.generation)
        peopleStore = ReadStore(generation: parties.generation)
        integrationsStore = ReadStore(generation: parties.generation)
        settingsStore = ReadStore(generation: parties.generation)
        computerLoadStore = ReadStore(generation: parties.generation)
        screenTodayStore = ReadStore(generation: parties.generation)
        connectedLivesStore = ReadStore(generation: parties.generation, capacity: Self.pagesKept)
        instructionsStore = ReadStore(generation: parties.generation)
        agentsStore = ReadStore(generation: parties.generation)
        agentWorkStore = ReadStore(generation: parties.generation)

        let chatCache = Self.chatListCache(tokens)
        let threadCache = ReadCache(directory: URL.applicationSupportDirectory.appending(path: "lifelog/life-thread"))
        messaging = MessagingStore(
            api: api, generation: parties.generation, rows: .kept(), cache: chatCache,
            forwardClaims: .standard, now: now, event: appEvent)
        thumbnailsDrop = NotificationCenter.default.addObserver(
            forName: MessagingStore.decodedChatFilesDropped, object: nil, queue: .main
        ) { _ in MainActor.assumeIsolated { Thumbnails.dropAll() } }
        runner = LifeActions(api: api, now: now)
        runs = ActionRuns(now: now) { key, tap, ended, began, finished, limit in
            traceAction(key, tap: tap, ended, began: began, finished: finished, limit: limit)
        }
        thread = LifeThread(
            api: api,
            cache: threadCache,
            generation: parties.generation,
            now: now)
        thread.evictFile = { file in
            guard file.id.wholeMatch(of: /file_[a-f0-9]{64}/) != nil,
                ![".", ".."].contains((file.name as NSString).lastPathComponent)
            else { return }
            // Decoded too: an attached photo's key, and a made picture's.
            Thumbnails.drop(file.id)
            Thumbnails.drop("made-\(file.id)")
            do {
                try FileManager.default.removeItem(at: LifeStore.keptFile(file))
            } catch {
                appEvent("life.evict_file_failed", ["error": "\(error)"])
            }
        }
        thread.traceAsk = { appEvent("life.ask", $0) }
        thread.onWakeEnded = { appEvent("hey_life.ended", $0.fields(at: .now)) }
        thread.traceHeyLife = { appEvent("wake.entry_unmatched", $0) }
        self.cache = cache
        let hidden = self.hidden
        searchHistory = SearchHistoryStore(
            cache: cache, isShowingHidden: { [weak hidden] in hidden?.showsHiddenInLife == true })
        cards = ThreadRequests(cache: cache, readStore: ReadStore(generation: parties.generation))
        self.now = now
        self.setBadge = setBadge
        self.path = path
        let endpoint = tokens.load()?.endpoint
        #if DEBUG
            unlock = UnlockStore(passwords: vault.macPassword, device: E2E.unlockDevice() ?? .iPhone)
        #else
            unlock = UnlockStore(passwords: vault.macPassword, device: .iPhone)
        #endif
        reachability = LifeReachability(
            path: path, now: now, generation: parties.generation,
            origin: endpoint?.origin, clientID: endpoint?.clientID)
        vault.bind(life: self)
        liveVoice.bind(life: self)
        hidden.bind(life: self)
        cards.setPairingScope(origin: endpoint?.origin, clientID: endpoint?.clientID)
        hostMove.syncPairing(origin: endpoint?.origin, clientID: endpoint?.clientID)
        hostUpdates.onHostMovingStatus = { [weak hostMove] paired, movingSince in
            hostMove?.applyHostHeader(movingSince, for: paired.target)
        }
        if let endpoint { unlock.paired(endpoint.computer) }
        if let endpoint, let kept = cache.load(DesignCatalog.cacheKey(clientID: endpoint.clientID)),
            let value = try? DesignCatalog.parsed(kept.text)
        {
            designRead.apply(.succeeded(value, kept.at))
        }
        searchHistory.load()
        if let kept = cache.load(Self.settingsKey), let value = try? SettingsView.parsed(kept.text) {
            settings.apply(.succeeded(value, kept.at))
        }
        if let kept = thread.keptRead, let value = try? ThreadRead.parsed(kept.text) {
            parties.remember(value.parties, at: kept.at, pairing: parties.generation.current)
            cards.read.apply(.succeeded(value, kept.at))
            thread.seedCachedHistoryCursor(from: value)
            thread.setPromptSuggestion(value.promptSuggestion)
            thread.setMainSession(value.mainSession)
            thread.setOpenQuestions(value.openQuestions)
        }
        thread.refreshConversation = { [weak self] in await self?.refreshItems() }
        if let endpoint {
            liveVoice.restoreRemembered(for: PairingTarget(origin: endpoint.origin, clientID: endpoint.clientID))
        } else {
            liveVoice.clearRemembered()
        }
        thread.suppressesDiskCache = { [weak self] in self?.hidden.isSuppressingDiskCache == true }
        thread.onSpokenWakeSettled = {
            ThreadNotificationCache.clearPendingWake(in: AppGroup.defaults)
        }
        parties.pictures.suppressesDiskWrite = { [weak self] id in
            guard let self else { return false }
            return self.hidden.isSuppressingDiskCache || self.hidden.hiddenInLife.pictureIDs.contains(id)
        }
        cards.holdMatter = { [weak self] in await self?.holdMatter($0, isHis: $1) ?? false }
        messaging.noteRead = { [weak self] result, asked in
            let event: ReadState<Bool>.Event =
                switch result {
                case .success: .succeeded(true, asked)
                case .failure(let error): .failed(error)
                }
            self?.recordConnection(event, asked: asked)
            self?.noteReadLatency(event, surface: "chat_list", asked: asked)
        }
        messaging.isOutOfReach = { [weak self] in self?.isOutOfReach ?? true }
        messaging.showsHiddenInLife = { [weak self] in self?.hidden.showsHiddenInLife == true }
        // A chat's answers are never queued (D18): out of reach, his words go back to its composer.
        messaging.answer = { [weak self] request, life in
            await self?.answer(request, for: life, delivery: .sendNow) ?? .idle
        }
        messaging.pairedLife = { [weak self] in self?.pairedLife }
        messaging.codes.pair(pairedLife, messaging: messaging, api: api)
        messaging.commitDraftEdit = { [weak self] submission, life in
            await self?.commitDraftEdit(submission, for: life)
        }
        warmFaces()
    }

    /// The kept chat list's faces decoded at launch, so Messaging opens with them drawn.
    func warmFaces() {
        Task { await messaging.warmFaces(in: parties.pictures) }
    }

    var isPaired: Bool { reachability.isPaired }
    var pairedComputer: String? { tokens.load()?.endpoint.computer }
    /// Whether the phone has a network path at all; back, the reads are made again.
    var hasPath: Bool { reachability.hasPath }
    /// Why Life cannot be reached now (no internet, or the newest read found the Mac out of reach), nil when it can.
    var whyOutOfReach: String? { reachability.whyOutOfReach }
    var isOutOfReach: Bool { reachability.isOutOfReach }
    /// Since when Life cannot be reached, the same on every screen that says so (`OutOfReachNotice.title(since:)`, `messagingLine(since:)`).
    var outOfReachSince: Date? { reachability.outOfReachSince }
    /// Dates the first sight of Life out of reach, for a path that is gone; clears it once Life is back.
    func noteReach() {
        reachability.noteReach()
        thread.reach = reach
        reportNetworkState(!isOutOfReach ? "online" : isOffline ? "offline" : "host_unreachable")
    }
    /// Out of reach because the phone has no way out (not because the Mac does not answer).
    var isOffline: Bool { reachability.isOffline }
    /// Out of reach because the computer refused this phone's pairing.
    var isUnknownPhone: Bool { reachability.isUnknownPhone }
    /// The one shared out-of-reach reason read by every surface.
    var reach: AskedAsk.Reach { reachability.reach }
    /// Whether Life answers: its thread read, the one every screen starts from.
    var link: LinkState { outcome.link(hasRead: cards.read.value != nil) }

    func state(of key: ActionKey) -> ActionState<ActionProof> { runs[key] ?? .idle }

    /// The action state for `ref` scoped to `version`: returns `.idle` when the last answer belonged to another version,
    /// while still showing same-version pre-send failures (`performAnswer(..., tap: nil)`).
    func cardActionState(for ref: String, version: String?) -> ActionState<ActionProof> {
        guard runs.cardAnswer(on: ref, version: version) != nil || version == nil else { return .idle }
        return state(of: .answer(ref: ref))
    }

    /// Forgets an action's result once the screen has shown it.
    func forget(_ key: ActionKey) {
        if case .answer(let ref) = key {
            runs.forget(key)
            runs.forgetAnswer(on: ref)
            return
        }
        runs.forget(key)
    }

    // MARK: Reads

    /// Coming forward: the notified exchanges at once, then the thread's cards, unless read in the last 30 s (a card's
    /// push says what changed since). The design catalog is read beside it, never ahead: a slow catalog read never
    /// holds the thread or a queued answer.
    func refreshOnForeground() async {
        restoreProtectedCachesIfNeeded()
        // An answer whose notification came while away shows at once, not after the read below.
        adoptNotifiedExchanges()
        Task { await refreshDesignCatalog() }
        // His settings may have changed on the Mac or by his words: the phone carries out its own.
        Task { await refreshSettings() }
        Task { await liveVoice.refresh() }
        Task { await refreshNextEvent() }
        Task { await vault.keepRecoveryKey() }
        // So Search knows them even when his computer is out of reach by the time he looks.
        if peopleStore.value == nil { Task { await refreshPeople() } }
        // A read kept from the last launch is not one of this launch: Life may be gone since, and only a read says so.
        if hasReadSinceLaunch, let read = cards.readConfirmedAt,
            now().timeIntervalSince(read) < Self.foregroundReadsAfter
        {
            return
        }
        await refresh()
    }

    private static let foregroundReadsAfter: TimeInterval = 30

    /// The cards read again, then the answers taken meanwhile sent.
    func refresh() async {
        await refreshItems()
        await flushQueued()
    }

    /// The catalog changes without a push or build. A failed or older read leaves the last good design, which the cache
    /// keeps as it came: the phone draws what Life sent, never a copy it re-encoded.
    func refreshDesignCatalog() async {
        guard let endpoint = tokens.load()?.endpoint else { return }
        let key = DesignCatalog.cacheKey(clientID: endpoint.clientID)
        let keep: @MainActor (String, Date) async -> Void = {
            let gate = self.cache.writeGate()
            await gate.store($0, key: key, asked: $1)
        }
        await read(designReadStore, keep: keep) { [api] in
            try await api.readDesignCatalog(ifNot: $0)
        }
    }

    /// Whether a tapped notification's read is under way: the thread says so until it lands.
    var isReadingForTap: Bool { tapReads > 0 }
    /// Tapped notifications' reads under way: two taps close together keep the notice until both land.
    var tapReads = 0

    /// What stands in front of him now (`OutsideThreadDoor.screenInFront`); nothing with no window up.
    @ObservationIgnored var readScreenInFront: @MainActor () -> MainSessionScreen = { .init() }
    /// Opens Unlock's sheet and waits until it has gone: true once this iPhone keeps the password (`RootView`).
    @ObservationIgnored var askForUnlockPassword: @MainActor () async -> Bool = { false }

    /// `sparingResults`: a read on Life's push naming the cards that left keeps his answers' results, as that push does.
    func refreshItems(sparingResults: Bool = false) async {
        _ = await refreshItemsChecked(sparingResults: sparingResults)
    }

    /// Runs `refreshItems` and returns the outcome of the pass this caller awaited (never inferred from a prior
    /// foreground pass's `loadedAt` if the queued pass failed).
    /// `onlyNews`: a repeated look stops there when Life has nothing new, so the thread is not drawn and kept again.
    func refreshItemsChecked(sparingResults: Bool = false, onlyNews: Bool = false) async -> ReadOutcome {
        hasReadSinceLaunch = true
        let readStarted = now()
        Task { await liveVoice.refresh() }
        let heldSince = cards.read.loadedAt
        let includeHidden = hidden.showsHiddenInLife
        let resetEpoch = hidden.resetEpoch
        let outcome = await read(
            cards.readStore,
            keep: {
                guard !includeHidden, !self.hidden.showsHiddenInLife, resetEpoch == self.hidden.resetEpoch else {
                    return
                }
                self.thread.keep(read: $0, at: $1, deleted: self.cards.read.value?.deleted ?? [])
            }
        ) { [api, includeHidden] in
            try await api.readLifeConversation(before: nil, beforeId: nil, ifNot: $0, includeHidden: includeHidden)
        }
        guard resetEpoch == hidden.resetEpoch, includeHidden == hidden.showsHiddenInLife else { return .stalePairing }
        if onlyNews, cards.read.loadedAt == heldSince { return outcome }
        updateBadge()
        // Only a whole read that succeeded says what is no longer open: a cached or failed one does not.
        if outcome == .succeeded, let asked = cards.readConfirmedAt, let read = cards.read.value {
            cards.reconcile(read, asked: asked)
            messaging.readThread(asked: asked)
            let openCards = read.cards.filter(\.isAnswerable).map {
                (ref: $0.ref, cardVersion: $0.requestForOwner?.cardVersion)
            }
            runs.reconcileOpenCards(openCards, readStarted: readStarted) { .answer(ref: $0) }
            thread.seedHistoryCursor(from: read)
            if let gap = read.askJoinGapMs { thread.askJoinGap = TimeInterval(gap) / 1000 }
            thread.adopt(read.entries)
            thread.setPromptSuggestion(read.promptSuggestion)
            thread.setMainSession(read.mainSession)
            publishHomeCards()
            thread.setOpenQuestions(read.openQuestions)
            let hiddenState = hidden.hiddenInLife
            let open = Set(
                read.cards.compactMap { item -> String? in
                    if let card = item.requestForOwner, hiddenState.hides(card: card) { return nil }
                    return item.openPushId
                })
            // Nor does any read while he is out of the app: an answer from a notification or the widget reads the cards
            // too, and he hasn't seen its result.
            let isSparing = sparingResults || UIApplication.shared.applicationState == .background
            await Self.removeNotifications(deliveredBefore: asked, sparingResults: isSparing) {
                !open.contains($0)
            }
            // What he deleted, where Life's push for it never came.
            await Self.removeNotifications(ofDeleted: Set(read.deleted.map(\.id)))
        }
        return outcome
    }

    /// A card answered anywhere (here, in another app, withdrawn) leaves his notifications too: on a read, only one
    /// delivered before the read was asked. `sparingResults` spares the result of his answer from a notification.
    nonisolated static func removeNotifications(
        deliveredBefore asked: Date, sparingResults: Bool = false, where isGone: @escaping @Sendable (String) -> Bool
    ) async {
        await removeDelivered { notification, isResult in
            guard notification.date < asked, !(sparingResults && isResult) else { return false }
            return NotificationRoute(userInfo: notification.request.content.userInfo)?.pushId.map(isGone) ?? false
        }
    }

    /// On Life's push naming what left: cards, and what he deleted or answered on the thread (`NotificationRoute.isTaken`).
    /// The answer kept for his tap goes with it.
    nonisolated static func removeNotifications(named gone: Set<String>) async {
        ThreadNotificationCache.drop(pushIds: gone, in: AppGroup.defaults)
        await removeDelivered { notification, isResult in
            NotificationRoute.isTaken(notification.request.content.userInfo, by: gone, isResult: isResult)
        }
    }

    /// The thread's notifications showing `entries`, which a read says he deleted, and the answers kept for his tap.
    nonisolated static func removeNotifications(ofDeleted entries: Set<Int>) async {
        guard !entries.isEmpty else { return }
        ThreadNotificationCache.drop(entries: entries, in: AppGroup.defaults)
        await removeDelivered { notification, _ in
            ThreadNotification.shows(anyOf: entries, in: notification.request.content.userInfo)
        }
    }

    /// Off the main actor: the notification center's calls are synchronous IPC (`IncidentNotifier.remove`).
    /// `isGone` is given whether the notification shows the result of his answer from it.
    @concurrent nonisolated private static func removeDelivered(
        where isGone: @Sendable (UNNotification, Bool) -> Bool
    ) async {
        #if DEBUG
            if E2E.isOn { return }  // the simulator's notification center may never answer
        #endif
        let center = UNUserNotificationCenter.current()
        let gone = await center.deliveredNotifications().filter {
            isGone($0, $0.request.content.userInfo[IncidentNotifier.resultKey] != nil)
        }
        center.removeDeliveredNotifications(withIdentifiers: gone.map(\.request.identifier))
    }

    /// Hydrates a non-hidden person's last cached page from disk so reopening renders immediately before network refresh.
    func seedCachedPersonIfNeeded(_ ref: String) {
        guard personStore[ref].value == nil, !hidden.isPersonHidden(ref), !hidden.isSuppressingDiskCache else { return }
        guard let kept = personCache?.load(ref), let value = try? PersonNow.parsed(kept.text) else { return }
        guard !hidden.isPersonHidden(value.row.party.ref) else { return }
        parties.remember(value.parties, at: kept.at, pairing: parties.generation.current)
        personStore.apply(.succeeded(value, kept.at), key: ref)
    }

    /// A person's or organization's page (`<ref>/now`), read when their profile opens, bound to `target`.
    func refreshPerson(_ ref: String, for target: PairingTarget) async {
        if hidden.isPersonHidden(ref) { hidden.noteHiddenRead() }
        seedCachedPersonIfNeeded(ref)
        let shouldPersist = isCurrentPairing(target) && !hidden.isPersonHidden(ref) && !hidden.isSuppressingDiskCache
        let gate = shouldPersist ? personCache?.writeGate() : nil
        await read(
            personStore, key: ref, target: target, parse: PersonNow.parsed,
            keep: { [weak self] raw, asked in
                guard let self, let gate, self.isCurrentPairing(target), !self.hidden.isPersonHidden(ref),
                    !self.hidden.isSuppressingDiskCache
                else { return }
                await gate.store(raw, key: ref, asked: asked)
            }
        ) { [api] _ in
            try await api.fetch("\(ref)/now", for: target)
        }
    }

    /// A person's deterministic channels (`<ref>/reach`), read in parallel on a cold open so channels appear before `now`.
    func refreshPersonReach(_ ref: String, for target: PairingTarget) async {
        guard personStore[ref].value == nil else { return }
        if hidden.isPersonHidden(ref) { hidden.noteHiddenRead() }
        await read(personReachStore, key: ref, target: target) { [api] _ in
            try await api.fetch("\(ref)/reach", for: target)
        }
    }

    /// A matter's page (`read_matter`), kept in `matters[id]` so returning or deep-linking renders at once while it
    /// reads again, bound to `target`; the checks it holds go to `cards` (`keep(matterChecks:of:)`).
    func refreshMatter(_ id: String, for target: PairingTarget? = nil) async {
        guard let bound = target ?? pairedTarget else { return }
        if hidden.hiddenInLife.hides(matterID: id) { hidden.noteHiddenRead() }
        await read(mattersStore, key: id, target: bound) { [api] _ in
            try await api.readMatter(id, for: bound)
        }
        cards.trimMatterChecks(to: matters.keys)
    }

    /// A project's page (`read_matters` of it), kept as a matter's is.
    func refreshProject(_ id: String) async {
        guard let target = pairedTarget else { return }
        if hidden.showsHiddenInLife { hidden.noteHiddenRead() }
        await read(projectsStore, key: id, target: target) { [api] _ in try await api.readProject(id, for: target) }
    }

    /// His directory, read when the person picker opens.
    func refreshPeople() async {
        let includeHidden = hidden.showsHiddenInLife
        await read(peopleStore) { [api, includeHidden] in
            try await api.readPeople(ifNot: $0, includeHidden: includeHidden)
        }
    }

    func refreshIntegrations() async {
        await read(integrationsStore) { [api] _ in try await api.readIntegrations() }
    }

    /// `peer`: one Life with its whole history, else all of them.
    func refreshConnectedLives(peer: String? = nil) async {
        await read(connectedLivesStore, key: peer ?? "") { [api] _ in try await api.readConnectedLives(peer: peer) }
    }

    func refreshComputerLoad() async {
        await read(computerLoadStore) { [api] _ in try await api.readComputerLoad() }
    }

    /// Today on his computer's screen, read again; nil when Life didn't answer.
    @discardableResult
    func rereadScreenToday() async -> ScreenToday? {
        let outcome = await read(screenTodayStore) { [api] _ in try await api.readScreenWordsToday() }
        return outcome == .succeeded ? screenTodayStore.value : nil
    }

    private static let settingsKey = "read_settings"

    func refreshSettings() async { _ = await rereadSettings() }

    /// The settings read again; false when Life didn't answer, so what is held may be old.
    func rereadSettings() async -> Bool {
        let token = unlock.beginRead()
        let client = pairedClientID
        let usage = usagePeriod.version
        let errors = errorPeriod.version
        let known = settings.value
        let answered =
            await read(
                settingsStore,
                keep: {
                    let gate = self.cache.writeGate()
                    await gate.store($0, key: Self.settingsKey, asked: $1)
                },
                received: { self.unlock.read($0, from: token) }
            ) { [api] in try await api.readSettings(ifNot: $0) } == .succeeded
        if answered, let client, client == pairedClientID, let view = settings.value {
            // A newer refusal can arrive while Vault hides codes. Apply this answer before yielding.
            let usageBeforeRead = usagePeriod.since
            let errorsBeforeRead = errorPeriod.since
            usagePeriod.read(
                usage, client: client, on: view.reportingChoice("reporting.analytics"), start: view.analyticsSince)
            errorPeriod.read(
                errors, client: client, on: view.reportingChoice("reporting.diagnostics"),
                start: view.diagnosticsSince)
            if usageBeforeRead != usagePeriod.since { PhoneReport.UsageTracker.reset() }
            if errorsBeforeRead != errorPeriod.since { PhoneReport.FailureTracker.reset() }
            sendHeldReports()
            await messaging.codes.updateHidden(hidden.hiddenInLife.chatRefs.union(hidden.hiddenInLife.personRefs))
        }
        // A source, someone or a matter hidden, here or on his computer: what was found and searched goes.
        if let known, let read = settings.value, read.hidesMore(than: known) { searchHistory.forgetAll() }
        return answered
    }
}
