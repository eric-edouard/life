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
    /// Whether a live voice is ready (`GET /live-voice`), remembered per paired Life so frame 0 is right.
    var liveVoiceInfo: LiveVoiceInfo?
    @ObservationIgnored lazy var liveVoiceVoices = LiveVoiceVoices(life: self)
    /// Active live voice conversation state machine.
    let liveVoiceSession = LiveVoiceSession()
    @ObservationIgnored var liveVoiceAsksTaken: Set<Int> = []
    #if DEBUG
        @ObservationIgnored var liveVoiceDemoDriver: (network: any LiveVoiceNetwork, audio: any LiveVoiceAudio)?
    #endif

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
    /// Temporary in-memory reveal of hidden items (Settings → Privacy → Hidden). Resets on background; never persists.
    var showsHiddenInLife = false {
        didSet {
            Thumbnails.suppressesCaching = isSuppressingHiddenDiskCache
            if showsHiddenInLife { watch?.clearContent(now: now()) }
        }
    }
    /// Tracks hidden items opened outside temporary reveal so disk caching stays off and background purge always runs.
    @ObservationIgnored var hiddenContent = HiddenContentSession() {
        didSet { Thumbnails.suppressesCaching = isSuppressingHiddenDiskCache }
    }
    /// Bumped whenever hidden state is purged or reset so stale in-flight reads never repopulate memory or disk.
    @ObservationIgnored var hiddenResetEpoch = 0
    /// The Search tab's results: his words are the tab's own.
    @ObservationIgnored let search = SearchStore()
    /// What he opened and searched last, on this phone alone (`LifeStore+Search`).
    var searchRecents = SearchRecents()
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

    private let tokens: any TokenStore
    private let approve: Approve
    let api: any LifeAPI
    let cache: ReadCache
    let runner: LifeActions
    /// His one conversation with Life's main session.
    let thread: LifeThread
    let now: @Sendable () -> Date
    /// The app's toasts: `ToastHost` alone draws them.
    @ObservationIgnored let toasts = Toasts()
    /// Logins saved in this phone's Keychain (Vault 3b), and the one typed login waiting on his Save.
    @ObservationIgnored let savedLogins = SavedLogins()
    /// Payment cards in the same Keychain, behind the same Face ID.
    #if DEBUG
        @ObservationIgnored let savedCards = E2E.savedCards() ?? SavedCards()
    #else
        @ObservationIgnored let savedCards = SavedCards()
    #endif
    /// Imports, or a typed card, that saved something since launch: a page that lists or counts them reads them again.
    var vaultAdditions = 0
    /// The paired computer's password, kept for "Run once" behind Face ID.
    #if DEBUG
        @ObservationIgnored let macPassword = E2E.macPassword() ?? MacPassword()
    #else
        @ObservationIgnored let macPassword = MacPassword()
    #endif
    private let setBadge: @MainActor (Int) -> Void
    /// The phone's network path, which the pendant's sync follows too.
    private let path: NetworkPath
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
            api: api, generation: parties.generation, rows: .kept(), cache: chatCache, now: now, event: appEvent)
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
        cards = ThreadRequests(cache: cache, readStore: ReadStore(generation: parties.generation))
        self.now = now
        self.setBadge = setBadge
        self.path = path
        let endpoint = tokens.load()?.endpoint
        #if DEBUG
            unlock = UnlockStore(passwords: macPassword, device: E2E.unlockDevice() ?? .iPhone)
        #else
            unlock = UnlockStore(passwords: macPassword, device: .iPhone)
        #endif
        reachability = LifeReachability(
            path: path, now: now, generation: parties.generation,
            origin: endpoint?.origin, clientID: endpoint?.clientID)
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
        loadSearchHistory()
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
        liveVoiceSession.onThreadChanged = { [weak self] in
            Task { await self?.refreshItems() }
        }
        if let endpoint {
            restoreRememberedLiveVoice(for: PairingTarget(origin: endpoint.origin, clientID: endpoint.clientID))
        } else {
            clearRememberedLiveVoice()
        }
        thread.suppressesDiskCache = { [weak self] in self?.isSuppressingHiddenDiskCache == true }
        thread.onSpokenWakeSettled = {
            ThreadNotificationCache.clearPendingWake(in: AppGroup.defaults)
        }
        parties.pictures.suppressesDiskWrite = { [weak self] id in
            guard let self else { return false }
            return self.isSuppressingHiddenDiskCache || self.hiddenInLife.pictureIDs.contains(id)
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
        messaging.showsHiddenInLife = { [weak self] in self?.showsHiddenInLife == true }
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
    private func warmFaces() {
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
        Task { await refreshLiveVoice() }
        Task { await refreshNextEvent() }
        Task { await keepRecoveryKey() }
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
    private var tapReads = 0

    /// What stands in front of him now (`OutsideThreadDoor.screenInFront`); nothing with no window up.
    @ObservationIgnored var readScreenInFront: @MainActor () -> MainSessionScreen = { .init() }
    /// Opens Unlock's sheet and waits until it has gone: true once this iPhone keeps the password (`RootView`).
    @ObservationIgnored var askForUnlockPassword: @MainActor () async -> Bool = { false }

    /// Records an on-device "Hey Life" wake in both memory and AppGroup so tapping "Life is listening…" (even on cold launch)
    /// opens straight to its live state. With no network path a while already
    /// (`HeyLifeEnd.holds`), it says at once that Life will hear it once back.
    func noteSpokenWake(start: Date, end: Date) {
        thread.noteSpokenWake(start: start, end: end, screen: readScreenInFront())
        tellAskOutOfReach(triedAt: reachability.lastAsked)
        // Kept even out of reach: a delay, so a cold tap restores it and its entry still moves it on.
        if let endpoint = tokens.load()?.endpoint {
            ThreadNotificationCache.keepPendingWake(
                PendingSpokenWakeRecord(
                    at: start, origin: endpoint.origin.absoluteString, clientID: endpoint.clientID),
                in: AppGroup.defaults)
        }
    }

    /// The recent wake still waiting for its entry, of this pairing only: forgotten once sent, cancelled, answered or ended.
    func pendingSpokenWake() -> Date? {
        guard let endpoint = tokens.load()?.endpoint else { return nil }
        return ThreadNotificationCache.readPendingWake(
            origin: endpoint.origin, clientID: endpoint.clientID, from: AppGroup.defaults, now: now())?.at
    }

    /// Shows a wake an earlier run of the app heard, without its sound: he heard it then. Its first words went with that
    /// run and live words come back only from a "Hey Life" on, so he can send nothing cut short: the recording answers.
    func takeUpSpokenWake(_ wake: Date) {
        HeyLifeCue.markPlayed(askID: SpokenAskState.id(wakeStart: wake), kind: .wake)
        thread.noteSpokenWake(start: wake, end: wake)
    }

    /// Synchronously adopts any `NotificationService`-cached exchange for `pushId` (0 ms handoff before network refresh),
    /// or restores a recent pending spoken wake on a local "Life is listening…" tap.
    func prepareThreadForNotificationTap(pushId: String?, entryId: Int?, calendar: Calendar) {
        guard let endpoint = tokens.load()?.endpoint else { return }
        if let pushId,
            let cached = ThreadNotificationCache.read(
                pushId: pushId, origin: endpoint.origin, clientID: endpoint.clientID,
                from: AppGroup.defaults, now: now())
        {
            thread.adoptCachedExchange(
                entries: cached.entries, matchedEntryId: cached.matchedEntryId ?? entryId, calendar: calendar)
            return
        }
        if pushId == nil, entryId == nil, let wake = pendingSpokenWake() {
            takeUpSpokenWake(wake)
            thread.scroll.go(.bottom)
        }
    }

    /// Merges every exchange the notification extension kept for this pairing (`ThreadNotificationCache.recent`) into the
    /// thread, at once and without a read: the pushIds it held.
    @discardableResult
    func adoptNotifiedExchanges() -> Set<String> {
        guard let endpoint = tokens.load()?.endpoint else { return [] }
        let kept = ThreadNotificationCache.recent(
            origin: endpoint.origin, clientID: endpoint.clientID, from: AppGroup.defaults, now: now())
        for exchange in kept { thread.mergeNotifiedEntries(exchange.entries) }
        return Set(kept.map(\.pushId))
    }

    /// A thread push while the app is in front: returns once the open thread shows it (`PushedExchange.show`).
    func showPushedExchange(pushId: String?) async {
        await PushedExchange.show(pushId: pushId, adoptKept: { adoptNotifiedExchanges() }) { [weak self] in
            await self?.refreshItems()
        }
    }

    /// This phone rang reminder `id` itself with the thread open: whether its row came within the wait a push gets.
    func showOwnRing(of id: String, rungAt: Date) async -> Bool {
        // Half a minute of difference between the two clocks.
        let since = rungAt.addingTimeInterval(-30)
        await PushedExchange.show(pushId: nil, adoptKept: { [] }) { [weak self] in
            // Life rings it a moment after this phone may: looked for until the wait ends.
            for _ in 0..<6 {
                await self?.refreshItems()
                if self?.thread.showsRing(of: id, since: since) != false { return }
                do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            }
        }
        return thread.showsRing(of: id, since: since)
    }

    /// Shows one exchange where it stands in the thread, reading the page that ends on it when this phone doesn't hold it.
    func openTurn(_ entry: Int, askedAt: Date?) async {
        thread.focusExchange(entryId: entry)
        guard let askedAt, thread.entry(number: entry) == nil else { return }
        let resetEpoch = hiddenResetEpoch
        do {
            let page = try await api.readLifeConversation(
                before: (askedAt + 1).formatted(.wire), beforeId: entry + 1, ifNot: nil)
            guard resetEpoch == hiddenResetEpoch, case .value(let read, _) = page else { return }
            thread.adoptFocusedExchange(read)
        } catch {
            return
        }
    }

    /// A tapped notification that opens the thread: fetches the exact exchange (by `pushId` when present,
    /// including exchanges older than the 3-day window) alongside the full thread read, revealing it cleanly.
    /// Returns the entry that asks for live voice now, if it is this one.
    @discardableResult
    func readForTap(pushId: String?, entryId: Int?, calendar: Calendar) async -> Int? {
        tapReads += 1
        defer { tapReads -= 1 }
        let resetEpoch = hiddenResetEpoch
        var liveVoiceAsk: Int?
        if let pushId, let target = pairedTarget {
            do {
                let focused = try await api.readLifeConversation(pushId: pushId, for: target, timeout: nil)
                guard resetEpoch == hiddenResetEpoch else { return nil }
                if let matched = focused.entries.first(where: { entryId == nil || $0.id == entryId }),
                    matched.asksForLiveVoice(at: now())
                {
                    liveVoiceAsk = matched.id
                }
                thread.adoptFocusedExchange(focused, calendar: calendar)
            } catch {
                // The full thread read below still shows the exchange when it is within the window.
            }
        }
        guard resetEpoch == hiddenResetEpoch else { return nil }
        await refreshItems()
        guard resetEpoch == hiddenResetEpoch else { return nil }
        if liveVoiceAsk == nil, let entryId,
            let entry = cards.read.value?.entries.first(where: { $0.id == entryId }),
            entry.asksForLiveVoice(at: now())
        {
            liveVoiceAsk = entry.id
        }
        if pushId != nil || entryId != nil {
            thread.resolvePendingExchangeReveal(calendar: calendar)
        }
        return liveVoiceAsk
    }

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
        Task { await refreshLiveVoice() }
        let heldSince = cards.read.loadedAt
        let includeHidden = showsHiddenInLife
        let resetEpoch = hiddenResetEpoch
        let outcome = await read(
            cards.readStore,
            keep: {
                guard !includeHidden, !self.showsHiddenInLife, resetEpoch == self.hiddenResetEpoch else { return }
                self.thread.keep(read: $0, at: $1, deleted: self.cards.read.value?.deleted ?? [])
            }
        ) { [api, includeHidden] in
            try await api.readLifeConversation(before: nil, beforeId: nil, ifNot: $0, includeHidden: includeHidden)
        }
        guard resetEpoch == hiddenResetEpoch, includeHidden == showsHiddenInLife else { return .stalePairing }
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
            let hidden = hiddenInLife
            let open = Set(
                read.cards.compactMap { item -> String? in
                    if let card = item.requestForOwner, hidden.hides(card: card) { return nil }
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
        guard personStore[ref].value == nil, !isPersonHiddenInLife(ref), !isSuppressingHiddenDiskCache else { return }
        guard let kept = personCache?.load(ref), let value = try? PersonNow.parsed(kept.text) else { return }
        guard !isPersonHiddenInLife(value.row.party.ref) else { return }
        parties.remember(value.parties, at: kept.at, pairing: parties.generation.current)
        personStore.apply(.succeeded(value, kept.at), key: ref)
    }

    /// A person's or organization's page (`<ref>/now`), read when their profile opens, bound to `target`.
    func refreshPerson(_ ref: String, for target: PairingTarget) async {
        if isPersonHiddenInLife(ref) { hiddenContent.noteHiddenRead() }
        seedCachedPersonIfNeeded(ref)
        let shouldPersist = isCurrentPairing(target) && !isPersonHiddenInLife(ref) && !isSuppressingHiddenDiskCache
        let gate = shouldPersist ? personCache?.writeGate() : nil
        await read(
            personStore, key: ref, target: target, parse: PersonNow.parsed,
            keep: { [weak self] raw, asked in
                guard let self, let gate, self.isCurrentPairing(target), !self.isPersonHiddenInLife(ref),
                    !self.isSuppressingHiddenDiskCache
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
        if isPersonHiddenInLife(ref) { hiddenContent.noteHiddenRead() }
        await read(personReachStore, key: ref, target: target) { [api] _ in
            try await api.fetch("\(ref)/reach", for: target)
        }
    }

    /// A matter's page (`read_matter`), kept in `matters[id]` so returning or deep-linking renders at once while it
    /// reads again, bound to `target`; the checks it holds go to `cards` (`keep(matterChecks:of:)`).
    func refreshMatter(_ id: String, for target: PairingTarget? = nil) async {
        guard let bound = target ?? pairedTarget else { return }
        if hiddenInLife.hides(matterID: id) { hiddenContent.noteHiddenRead() }
        await read(mattersStore, key: id, target: bound) { [api] _ in
            try await api.readMatter(id, for: bound)
        }
        cards.trimMatterChecks(to: matters.keys)
    }

    /// A project's page (`read_matters` of it), kept as a matter's is.
    func refreshProject(_ id: String) async {
        guard let target = pairedTarget else { return }
        if showsHiddenInLife { hiddenContent.noteHiddenRead() }
        await read(projectsStore, key: id, target: target) { [api] _ in try await api.readProject(id, for: target) }
    }

    /// His directory, read when the person picker opens.
    func refreshPeople() async {
        let includeHidden = showsHiddenInLife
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
            await messaging.codes.updateHidden(hiddenInLife.chatRefs.union(hiddenInLife.personRefs))
        }
        // A source, someone or a matter hidden, here or on his computer: what was found and searched goes.
        if let known, let read = settings.value, read.hidesMore(than: known) { forgetSearch() }
        return answered
    }

    func refreshInstructions() async { _ = await rereadInstructions() }

    /// The instructions read again; false when Life didn't answer, so what is held may be old.
    func rereadInstructions() async -> Bool {
        await read(instructionsStore) { [api] in
            try await api.readInstructions(history: true, ifNot: $0)
        } == .succeeded
    }

    func refreshRegisteredAgents() async {
        await read(agentsStore) { [api] in try await api.readRegisteredAgents(ifNot: $0) }
    }

    func refreshAgentWork() async {
        let includeHidden = showsHiddenInLife
        let resetEpoch = hiddenResetEpoch
        if await read(
            agentWorkStore,
            fetch: { [api, includeHidden] in try await api.readAgentWork(ifNot: $0, includeHidden: includeHidden) }
        ) == .succeeded, resetEpoch == hiddenResetEpoch, includeHidden == showsHiddenInLife {
            publishHomeWork()
        }
    }

    /// Reads the thread again while it waits on what no push brings (`LifeThread.rereadsEvery`, looked at
    /// every 2 s), while the app is in front.
    func followThread() async {
        while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(thread.rereadsEvery ?? 2)) } catch { return }
            if thread.rereadsEvery != nil { _ = await refreshItemsChecked(onlyNews: true) }
        }
    }

    /// Reads his workers' progress while the app is in front: every 10 s while one runs, every 30 s otherwise. Never in
    /// the background (the caller's task ends there).
    func followAgentWork() async {
        while !Task.isCancelled {
            await refreshAgentWork()
            let isRunning = agentWork.value.map { !$0.running.isEmpty } ?? false
            do {
                try await Task.sleep(for: .seconds(isRunning ? 10 : 30))
            } catch {
                return
            }
        }
    }

    @discardableResult
    private func read<Value: Sendable & NamesParties>(
        _ store: ReadStore<Value>, key: String = "", keep: (@MainActor (String, Date) async -> Void)? = nil,
        received: @MainActor @escaping (Value) -> Void = { _ in },
        fetch: @escaping @Sendable (String?) async throws -> VersionedReadResponse<Value>
    ) async -> ReadOutcome {
        await store.read(key: key, now: now, fetch: fetch, keep: keep) { [self] event, asked in
            recordConnection(event, asked: asked)
            noteReadLatency(event, asked: asked)
            if case .succeeded(let value, _) = event {
                received(value)
                let pictures = parties.remember(value.parties, at: asked, pairing: parties.generation.current)
                if let view = value as? SettingsView {
                    appliesSettings(view)
                    updateBadge()
                    publishHomeCards()
                    publishHomeWork()
                }
                // A face's first picture reaches the widget once it is on this phone.
                if value is ThreadRead, let pictures {
                    Task {
                        await pictures.value
                        publishHomeCards()
                    }
                }
            }
        }
    }

    @discardableResult
    private func read<Value: ParsedRead & NamesParties>(
        _ store: ReadStore<Value>, key: String, target: PairingTarget,
        fetch: @escaping @Sendable (String?) async throws -> String
    ) async -> ReadOutcome {
        await read(store, key: key, target: target, parse: Value.parsed, fetch: fetch)
    }

    @discardableResult
    private func read<Value: Sendable & NamesParties>(
        _ store: ReadStore<Value>, key: String, target: PairingTarget,
        parse: @escaping @Sendable (String) throws -> Value,
        keep: (@MainActor (String, Date) async -> Void)? = nil,
        fetch: @escaping @Sendable (String?) async throws -> String
    ) async -> ReadOutcome {
        await store.read(key: key, now: now, parse: parse, fetch: fetch, keep: keep) { [self] event, asked in
            recordConnection(event, asked: asked)
            noteReadLatency(event, asked: asked)
            if case .succeeded(let value, _) = event {
                parties.remember(value.parties, at: asked, pairing: parties.generation.current)
                if let view = value as? SettingsView {
                    appliesSettings(view)
                    updateBadge()
                    publishHomeCards()
                    publishHomeWork()
                }
                // With the page, never after: its rows draw from these.
                if let matter = value as? Matter { cards.keep(matterChecks: matter.requestsForOwner, of: key) }
            }
        }
    }

    /// A `life:` link's page (`fetch`), kept in `links[ref]`, bound to `target`.
    func fetch(_ ref: String, for target: PairingTarget? = nil) async {
        guard let bound = target ?? pairedTarget else { return }
        if hiddenInLife.hides(ref: ref) { hiddenContent.noteHiddenRead() }
        await read(linksStore, key: ref, target: bound, parse: { LifeLinkRead($0, ref: ref) }) { [api] _ in
            try await api.fetch(ref, for: bound)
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
        if reachability.recordConnection(event, asked: asked) {
            if reachability.isUnknownPhone { messaging.codes.revoke() }
            noteReach()
        }
        tellAskOutOfReach(triedAt: reachability.lastAsked)
    }

    private func noteReadLatency<Value: Sendable>(
        _ event: ReadState<Value>.Event, surface: String? = nil, asked: Date
    ) {
        let outcome: String
        switch event {
        case .succeeded: outcome = "ok"
        case .failed(.timedOut): outcome = "timeout"
        case .failed(.cancelled), .started: return
        case .failed: outcome = "error"
        }
        reportReadLatency(
            surface: surface ?? Self.readSurface(for: Value.self),
            durationSeconds: now().timeIntervalSince(asked),
            outcome: outcome)
    }

    private static func readSurface<Value>(for _: Value.Type) -> String {
        if Value.self == ThreadRead.self { return "ask_life" }
        if Value.self == SettingsView.self || Value.self == IntegrationList.self
            || Value.self == InstructionsView.self || Value.self == RegisteredAgents.self
            || Value.self == ConnectedLives.self
        {
            return "settings"
        }
        if Value.self == Matter.self { return "matter" }
        if Value.self == PersonNow.self || Value.self == ReachPage.self || Value.self == PeopleList.self {
            return "person"
        }
        if Value.self == AgentWorkNow.self { return "activity" }
        if Value.self == ComputerLoad.self || Value.self == ScreenToday.self { return "computer_screen" }
        return "other"
    }

    /// The post of the "Hey Life" wake at `start` failed: with Life out of reach already, it still is. As for a read
    /// (`LifeConnection.note`), an answer, a cancel or a 5xx says nothing of that; nor does it of a newer wake.
    func wakeNotPosted(_ error: any Error, start: Date) {
        switch MCPError.of(error) {
        case .unreachable, .offline, .unknownPhone: tellAskOutOfReach(triedAt: start)
        default: return
        }
    }

    /// Life out of reach a while (`HeyLifeEnd.holds`) while a "Hey Life" ask waits on it: its words reach Life only once
    /// Life is back. `triedAt`: the newest try; no network path is known without one.
    private func tellAskOutOfReach(triedAt: Date) {
        guard isOutOfReach, let since = outOfReachSince else { return }
        thread.outOfReach(reach: reach, since: since, triedAt: hasPath ? triedAt : now())
    }

    /// The count of cards waiting on him (never counting hidden subjects), once a read says it.
    func updateBadge() {
        let hidden = hiddenInLife
        let isDiscarded = { [self] (card: RequestForOwner) in
            isDraftDiscarded(card.ref, cardVersion: card.cardVersion, options: card.options)
        }
        if let count = cards.waitingCount(isDiscarded: isDiscarded, isHidden: { hidden.hides(card: $0) }) {
            setBadge(count)
        }
    }

    // MARK: Pairing

    /// The active pairing's read target (`origin` + optional `clientID`), with no generation.
    var pairedTarget: PairingTarget? { reachability.pairedLife?.target }

    /// Whether a `.notPaired` reply for `target` applies to the active pairing.
    private func isCurrentPairing(_ target: PairingTarget) -> Bool {
        target.admits(origin: pairedOrigin, clientID: pairedClientID)
    }

    /// The owner forgot this computer: clear the pairing and everything kept for it.
    func forgetPairing() {
        tokens.clear()
        macPassword.sweep(keeping: nil)
        messaging.codes.pair(nil, messaging: messaging, api: api, forget: true)
        guard pairedOrigin != nil else { return }
        reachability.setPairing(origin: nil, clientID: nil)
        unlock.paired(nil)
        startOver()
        cards.setPairingScope(origin: nil, clientID: nil)
        hostMove.syncPairing(origin: nil, clientID: nil)
    }

    /// The app can start for a background event before its protected files are readable.
    func restoreProtectedCachesIfNeeded() {
        if pairedOrigin == nil, let endpoint = tokens.reload()?.endpoint {
            reachability.setPairing(origin: endpoint.origin, clientID: endpoint.clientID)
            messaging.codes.pair(pairedLife, messaging: messaging, api: api)
            cards.setPairingScope(origin: endpoint.origin, clientID: endpoint.clientID)
            hostMove.syncPairing(origin: endpoint.origin, clientID: endpoint.clientID)
            unlock.paired(endpoint.computer)
            messaging.list.restoreCacheIfNeeded(Self.chatListCache(tokens))
            if personCache == nil { personCache = Self.personPageCache(tokens) }
            warmFaces()
        }
        thread.restoreIfNeeded()
        cards.restoreQueuedIfNeeded()
        cards.restoreDismissedAppearancesIfNeeded()
    }

    private static func encryptedCache(_ tokens: any TokenStore, folder: String) -> ReadCache? {
        tokens.load().flatMap { credentials in
            MacLinkSecret.read().map {
                ReadCache(
                    directory: URL.applicationSupportDirectory.appending(path: folder),
                    secret: $0, pairing: credentials.endpoint)
            }
        }
    }

    private static func chatListCache(_ tokens: any TokenStore) -> ReadCache? {
        encryptedCache(tokens, folder: "lifelog/chat-list")
    }

    private static func personPageCache(_ tokens: any TokenStore) -> ReadCache? {
        encryptedCache(tokens, folder: "lifelog/people")
    }

    /// Another Life, or none: nothing of the last one stays (its reads and their copies, files, cards, answers and their
    /// keys), and every read or action of it still under way applies nothing (`PairingGeneration`).
    private func startOver() {
        if PhoneServices.needsPhoneSetup {
            do { try ActivityKeys.device(directory: AppGroup.container).forget() } catch {
                appEvent("life_activity.binding_clear_failed", [:])
            }
        }
        showsHiddenInLife = false
        hiddenContent.reset()
        hiddenResetEpoch &+= 1
        ClipAudio.clear()
        SettingsRepairs.startOver(in: .standard)
        SettingsReminders.startOver(in: .standard)
        hostUpdates.reset()
        homeGlance.clear()
        watch?.clear(now: now())
        cache.clear()
        forgetSearch()
        ThreadNotificationCache.clearExchanges(in: AppGroup.defaults)
        ThreadNotificationCache.clearPendingWake(in: AppGroup.defaults)
        thread.startOver()
        liveVoiceSession.end()
        liveVoiceSession.dismissProblem()
        if let target = pairedTarget {
            restoreRememberedLiveVoice(for: target)
        } else {
            clearRememberedLiveVoice()
        }
        cards.startOver()
        uploads.startOver()
        dropFiles(except: [])
        designReadStore.startOver()
        personStore.startOver()
        personReachStore.startOver()
        personCache?.clear()
        personCache = Self.personPageCache(tokens)
        mattersStore.startOver()
        projectsStore.startOver()
        linksStore.startOver()
        peopleStore.startOver()
        integrationsStore.startOver()
        usagePeriod.reset()
        errorPeriod.reset()
        PhoneReport.UsageTracker.reset()
        PhoneReport.FailureTracker.reset()
        HeldReports().clear()
        settingsStore.startOver()
        computerLoadStore.startOver()
        screenTodayStore.startOver()
        connectedLivesStore.startOver()
        instructionsStore.startOver()
        agentsStore.startOver()
        agentWorkStore.startOver()
        reachability.resetConnection()
        parties.startOver()
        messaging.startOver(cache: Self.chatListCache(tokens))
        messaging.codes.pair(pairedLife, messaging: messaging, api: api)
        composers.startOver()
        runs.startOver(pairing: parties.generation.current)
    }

    /// Registers this app with Life, has the pairing code approve it, then reads everything as the first proof. The
    /// tokens are kept only once Life approved: a failed pairing leaves the old one working, and throws why.
    func pair(_ link: LifePairing, onStep: (PairStep) -> Void = { _ in }) async throws {
        onStep(.accepting)
        let credentials = try await approve(link)
        guard try tokens.savePairing(credentials, scanned: link) else { throw Pairing.NotKept() }
        reachability.setPairing(origin: credentials.endpoint.origin, clientID: credentials.endpoint.clientID)
        unlock.paired(credentials.endpoint.computer)
        // Another Life may be this one: nothing of the last one stays.
        startOver()
        cards.setPairingScope(origin: credentials.endpoint.origin, clientID: credentials.endpoint.clientID)
        hostMove.syncPairing(origin: credentials.endpoint.origin, clientID: credentials.endpoint.clientID)
        onStep(.reading)
        await refreshForPairing()
        // The last pairing's reminders left this phone: these are set now, not at the next contact.
        thread.remindersMoved?()
        await bounded(seconds: Self.pairCatalogTimeout) { await self.refreshDesignCatalog() }
        guard PhoneServices.needsPhoneSetup else { return }
        Task { await proveWebAddress() }
        Task { await sendLiveActivityTokens() }
    }

    private static let pairReadTimeout: Double = 15
    private static let pairCatalogTimeout: Double = 5

    /// Bounded post-pair read so a slow or stalled thread never traps pairing step 3 indefinitely (#3475).
    func refreshForPairing() async {
        await bounded(seconds: Self.pairReadTimeout) { await self.refresh() }
    }

    private func bounded(seconds: Double, _ work: @escaping @Sendable @MainActor () async -> Void) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            var resumed = false
            @MainActor func finish() {
                guard !resumed else { return }
                resumed = true
                continuation.resume()
            }
            let timer = Task { @MainActor in
                try? await Task.sleep(for: .seconds(seconds))
                finish()
            }
            Task { @MainActor in
                await work()
                timer.cancel()
                finish()
            }
        }
    }

    internal func reconnectMessagingNetwork(_ request: NetworkReconnectRequest) async throws -> NetworkReconnectReply {
        try await api.reconnectMessagingNetwork(request)
    }

    internal func removeMessagingNetwork(_ network: String) async throws -> NetworkRemoveReply {
        let reply = try await api.removeMessagingNetwork(NetworkRemoveRequest(network: network, confirmed: true))
        await refreshNetworks()
        return reply
    }

    internal func estimateHistory(from: String) async throws -> HistoryEstimate {
        try await api.estimateHistory(from: from)
    }

    func signInCard(for source: String) -> RequestForOwner? {
        let ask = cards.ask("fix:signed-out/\(source)")
        return ask?.isAnswerable == true ? ask?.requestForOwner : nil
    }

    /// Register the newest token under the paired phone's key. On generation conflict renew all tokens together once.
    internal func setLiveActivityToken(_ hex: String, askId: UUID?, retry: Bool = true) async {
        guard let target = pairedTarget, liveActivityTokens() != nil else { return }
        let taskID = Awake()
        taskID.id = UIApplication.shared.beginBackgroundTask(withName: "live-activity-token") { taskID.end() }
        defer { taskID.end() }
        do {
            try await api.setLiveActivityToken(hex, askId: askId)
            appEvent("life_activity.token_sent", ["kind": askId == nil ? "start" : "activity"])
        } catch is ActivityKeyRenewed where retry && isCurrentPairing(target) {
            await sendLiveActivityTokens(retry: false)
        } catch {
            appEvent("life_activity.token_failed", [:])
        }
    }

    internal func clearLiveActivityTokens() async {
        guard pairedOrigin != nil, liveActivityTokens() == nil else { return }
        let taskID = Awake()
        taskID.id = UIApplication.shared.beginBackgroundTask(withName: "live-activity-clear") { taskID.end() }
        defer { taskID.end() }
        do { try await api.clearLiveActivityTokens() } catch { appEvent("life_activity.tokens_clear_failed", [:]) }
    }

    /// On launch or reconnect even unchanged tokens must reach a newly upgraded or restored host.
    func sendLiveActivityTokens(retry: Bool = true) async {
        guard let target = pairedTarget else { return }
        guard let current = liveActivityTokens() else {
            await clearLiveActivityTokens()
            return
        }
        // The confirmation may have reached the host just before the previous app process ended.
        do { try await api.confirmActivity(nil) } catch { return }
        for (askId, hex) in current {
            guard isCurrentPairing(target) else { return }
            if liveActivityTokens()?.contains(where: { $0.askId == askId && $0.hex == hex }) == true {
                await setLiveActivityToken(hex, askId: askId, retry: retry)
            }
        }
    }

    internal func refreshAfterNetworkReconnect() async {
        async let refreshedCards: Void = refreshItems()
        async let refreshedIntegrations: Void = refreshIntegrations()
        async let refreshedSettings: Void = refreshSettings()
        async let refreshedChats: Void = messaging.list.refresh()
        _ = await (refreshedIntegrations, refreshedSettings, refreshedChats, refreshedCards)
    }
}
