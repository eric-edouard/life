import CoreGraphics
import Foundation
import LifeAppWire
import LifeWire
import Observation

/// The setup's whole state: his answers, each flow's lines, what this Mac and the helper say, and the step he is on. The
/// views draw it and nothing else; every action here is one helper command, one settings write or one window.
@preconcurrency @MainActor @Observable
public final class Setup {
    /// Where his place is kept, so macOS's "Quit & Reopen" after Full Disk Access comes back to the same step; cleared when
    /// setup ends (`finish`).
    public static let keptStep = "setupStep"
    public static let keptTicked = "setupTickedSources"
    public static let returningFromSettings = "setupReturningFromSettings"
    /// Temporary page and visit origin stored while `returningFromSettings` is active, separate from `keptStep`.
    public static let returningPage = "setupReturningPage"
    public static let returningOrigin = "setupReturningOrigin"
    /// Explicit user deferral of AI setup after `init`, kept separate from provider failures.
    public static let aiDeferredInSetup = "setupAIDeferred"
    /// The use he said yes to while macOS asks: kept through its Quit & Reopen, gone with the window.
    public static let keptScreenUse = "setupScreenUse"

    /// Whether setup's last page was ever reached: from then on Life opens on the map, a phone paired or not.
    public static let reachedEnd = "setupReachedEnd"

    /// Setup's end: the phone paired (`.connected`), or left for later (`.pairLater`).
    public enum ClosingState: Equatable, Sendable {
        case connected
        case pairLater
    }

    /// Confirmed identity snapshot frozen at `"That’s me"` so late discovery or edits never silently alter `init`.
    public struct ConfirmedIdentity: Equatable, Sendable {
        public let name: String
        public let email: String
        public let phone: String

        public init(name: String, email: String, phone: String) {
            self.name = name
            self.email = email
            self.phone = phone
        }
    }

    /// An ordinary reopen only resumes unfinished onboarding, or shows a backup key he hasn't saved. Explicit setup links
    /// remain available afterward.
    public static func needsSetup(_ info: Info, in defaults: UserDefaults = .standard) -> Bool {
        !info.started || info.moveParked == true || info.backupKeyUnsaved == true
            || isKeyLeftBehind(info, in: defaults)
            || !(info.phonePaired || defaults.bool(forKey: reachedEnd))
    }

    /// A backup landed after he left pairing for later, Life quit in between or not: no phone is coming for its key.
    static func isKeyLeftBehind(_ info: Info, in defaults: UserDefaults) -> Bool {
        info.backupKeyWaitsForPhone == true && !info.phonePaired && defaults.bool(forKey: reachedEnd)
    }

    /// Backup, while his key was made and not saved: what a launch opens before anything else.
    public static func unsavedKeyPage(_ info: Info) -> SetupStep? {
        info.started && info.backupKeyUnsaved == true ? .backup : nil
    }

    /// Where "Set up Life…" opens setup (Windows' `startupPageOf`): a parked move, a key still to save, unfinished
    /// first-run cursor, pairing while no phone is paired, else nil (first page again once finished).
    public static func startPage(_ info: Info?, in defaults: UserDefaults = .standard) -> SetupStep? {
        guard let info else { return nil }
        if info.moveParked == true { return .move }
        guard info.started else { return nil }
        if let key = unsavedKeyPage(info) { return key }
        if info.phonePaired { return nil }
        if !defaults.bool(forKey: reachedEnd), let kept = savedStep(in: defaults) {
            return kept
        }
        return .pair
    }

    /// Reads the durable first-run cursor from `UserDefaults`, translating retired step IDs without rewriting them.
    public static func savedStep(in defaults: UserDefaults) -> SetupStep? {
        let saved = defaults.string(forKey: keptStep)
        switch saved {
        case "you": return .ai
        case "phone": return .pair
        case "full_disk_access": return .permissions
        default: return saved.flatMap(SetupStep.init(rawValue:))
        }
    }

    /// Post-init first-run steps whose pre-recorded cursor is ignored until `info.started == true`.
    static let postInitFirstRunSteps: Set<SetupStep> = [
        .computerScreen, .sources, .messaging, .far, .backup, .pair, .unlock,
    ]

    /// Where an AI sign-in cut short after `init` may have left the saved place: he comes back to the AI.
    static let stepsAfterAI: Set<SetupStep> = [.computerScreen, .sources]

    public let supervisor: Supervisor
    /// Step 10: his Life's web address.
    public let address: WebAddressPicker
    /// The voice step: teaching Life his voice through his pendant.
    public let voice: SetupVoice

    // Step 1: this Mac.
    public internal(set) var mac: Computer?
    public internal(set) var macReadFailed = false
    public internal(set) var checkingComputer = false
    // Confirmed after the Mac access step.
    public var name = NSFullUserName()
    public var email = ""
    public var phone = ""
    /// Suggested iCloud address discovered on this Mac; kept separate from `email` until explicitly accepted.
    public internal(set) var suggestedEmail: String?
    /// Identity values explicitly confirmed via `"That’s me"`, invalidated on any edit.
    public internal(set) var confirmedIdentity: ConfirmedIdentity?
    // "Let your computer reach you": his answers in the settings, what macOS allows, the uses the page walks through and
    // where it is, then the parts asked for that one on this visit.
    public internal(set) var screenOnPhone: Bool?
    public internal(set) var remembersWords: Bool?
    public internal(set) var screenSource: String?
    public internal(set) var photosSource: String?
    public internal(set) var hasApplePastCalendar = false
    public internal(set) var todoListBackend: String?
    public internal(set) var openAtLogin: Bool?
    public internal(set) var screenAccess: [String: String] = [:]
    public internal(set) var screenAsked: [ScreenPart] = []
    var screenOperation: UUID?
    public var isSavingScreen: Bool { screenOperation != nil }
    var screenUses = ScreenUse.allCases
    var screenAt = 0
    var saidYesToUse = false
    var screenSaveFailed = false
    // Unlock from phone: setting, embedded background daemon approval, and Accessibility status.
    public internal(set) var unlockFromPhone: Bool?
    public internal(set) var unlockDaemonStatus: UnlockDaemonStatus = .notRegistered
    var unlockAccessibility: PermissionState = .checking
    var registeredUnlockThisVisit = false
    public internal(set) var isSavingUnlock = false

    // Step 3: how Life thinks.
    public internal(set) var deferringAI = false
    public internal(set) var deferAIWhy: String?
    public var agentAccess: AgentAccessChoice?
    public var pendingAI: AIPick?
    public var draftReplies = true
    public var ai: AIPick?
    /// Whether the AI's pick still has to be started: the command `pick` chose, run before its flow's first line and again
    /// by that line's fix, cleared once the command worked.
    public var needsAICommand = false
    /// Life has an AI already: the new pick is saved only once its sign-in worked, so a cancel or a quit keeps the old
    /// one.
    public internal(set) var savesAIAfterSignIn = false
    /// Engine configured in `settings.json`, when read.
    public internal(set) var configuredEngine: String?
    /// Whether AI was explicitly deferred in `settings.json`, when read.
    public internal(set) var aiDeferred: Bool?
    /// Compatible models reported by the managed Codex binary.
    public internal(set) var codexModels: [CodexMemoryModel] = []
    /// Model currently selected by the owner during Codex setup.
    public internal(set) var selectedCodexModel: String?
    /// Managed Codex operation currently running, if any.
    public internal(set) var codexAction: CodexAction?
    /// Whether the active Codex operation can still be cancelled (false once restarting services).
    public internal(set) var canCancelCodexAction = true
    /// Latest confirmation message from a Codex update, removal or model pick.
    public internal(set) var codexStatus: String?
    /// Latest error or cancellation message from a Codex operation.
    public internal(set) var codexWhy: String?
    /// Most recent failed or cancelled Codex operation offered for retry.
    public internal(set) var lastFailedCodexAction: CodexAction?
    internal var flowTasks: [String: Task<Void, Never>] = [:]
    internal var codexTask: Task<Void, Never>?
    internal var backupInFlightTask: Task<Void, Never>? { didSet { holdUpdates() } }
    internal var backupCancelled = false
    /// He said he saved the key shown: a read under way must not bring it back.
    internal var saidKeySaved = false
    /// This setup's backup made its key for the phone paired next (`backup start --until-paired`).
    internal var madeKeyForPhone = false
    /// Setup ends once the key shown after "Pair later" is saved.
    internal var endsAfterKey = false
    internal var readingUnsavedKey = false
    /// The last read of a key he hasn't saved failed: the page says so, and every refresh asks again.
    public internal(set) var isKeyReadFailed = false
    internal var googleTask: Task<SetupHost.Ran, Never>?
    public internal(set) var restartingBridge: String?
    // Step 4: his languages, and OpenRouter readiness when cloud transcription is chosen.
    public var langs: Set<String> = []
    public var languageMode: LanguageMode?
    public var modeLanguages: Set<String> = []
    public internal(set) var voiceKeySet = false
    public var isStartingVoice = false
    public var languageWhy: String?
    public internal(set) var languageReadFailure: HelperReadFailure?
    var languageReadID = 0
    // Step 5: what Life reads.
    public var ticked: Set<String> = []
    public var say: [String] = []
    public var rowWhy: [String: String] = [:]
    public var googleEmail = ""
    public var extraGoogle = ""
    /// Whether a Google sign-in is running in his browser: one at a time, so a second tap starts no second sign-in.
    public internal(set) var isSigningInToGoogle = false
    public internal(set) var sourceProgress: String?
    public internal(set) var sourceNotice: String?
    var savedSourceIDs: Set<String> = []
    public var askedFullDiskAccess = false
    // Step 7: how far back.
    public internal(set) var far: String?
    public internal(set) var savingFar = false
    /// What the helper said when it refused a settings write: the step that asked shows it.
    public internal(set) var saveWhy: String?
    var hostPower: MacPowerStatus?
    public internal(set) var powerPick: PowerMode?
    public internal(set) var isSavingPower = false
    /// Step to return to when `AgentsStep` was opened inline from onboarding (e.g. from `AIStep`).
    public var returnFromAgents: SetupStep?
    /// Step to return to when `LangsStep` (transcription setup) was opened inline (e.g. from `VoiceStep`).
    public var returnFromLangs: SetupStep?
    /// Whether the pre-activation DeepSeek memory-only & cost disclosure is currently shown on `AIStep`.
    public var confirmingDeepSeek = false
    // Step 8: the copy.
    public internal(set) var folders: [CloudFolder] = []
    public internal(set) var folder: CloudFolder?
    public internal(set) var backupKey: String? { didSet { holdUpdates() } }
    /// Tracks whether the displayed backup key has been observed as pending on the host before auto-clearing.
    enum KeyPendingState: Equatable {
        case idle
        case awaitingFreshRead
        case observedPending
    }

    internal var keyPendingState: KeyPendingState = .idle
    /// True while unsaved recovery key flow temporarily interrupts routing without creating an explicit visit.
    public internal(set) var isRecoveringKey = false
    /// The page he opened that the unsaved key came before: shown once he saved it.
    var afterKey: SetupStep?
    /// Tracks whether the last `end(_:)` completed first-run (as opposed to closing an explicit detour).
    public private(set) var endedFirstRun = false
    var endingExplicitVisit = false
    public internal(set) var backupWhy: String?
    public internal(set) var hasBackup = false
    /// Where the copy goes, once a backup is set, whether or not it opens right now.
    public internal(set) var backupRepository: String?
    public internal(set) var checkingPair = false
    public internal(set) var pairCheckNote: String?
    /// A code has shown for three minutes and no phone paired: the page says what to check.
    public internal(set) var isPairLate = false
    public internal(set) var checkingFolders = false
    public internal(set) var checkedFolders = false
    public internal(set) var startingBackup = false
    // Move Life between computers (`Setup+Move.swift`).
    public internal(set) var moveSources: [MoveSource] = []
    public internal(set) var moveSourcesLoaded = false
    public internal(set) var checkingForMove = false
    var choseNewLife = false
    public var moveMode: MoveMode?
    public var moveFolder = "" {
        didSet {
            if oldValue.trimmed != moveFolder.trimmed, moveErrorCode == "active_elsewhere" {
                moveError = nil
                moveErrorCode = nil
            }
        }
    }
    public var moveKey = ""
    public var moveKeychainNotice: String?
    public internal(set) var moveBusy: MoveBusyState?
    public internal(set) var moveStage = 0
    public internal(set) var moveStageDetail: String?
    public internal(set) var moveSummary: MoveSummary?
    /// Whether his settings were read since setup opened or a Life was restored: which permissions count rests on them.
    var hasReadSettings = false
    var movePermissions: [PermissionID: PermissionState] = [:]
    /// The page shown was opened from the move's list: its end, or Back, returns there.
    var returnsToMoveList = false
    public internal(set) var moveError: String?
    public internal(set) var moveErrorCode: String?
    public internal(set) var savingOpenRouterKey = false
    public internal(set) var openRouterKeyError: String?
    // Step 9: pairing.
    public internal(set) var qr: CGImage?
    public internal(set) var pairingCode = ""
    public internal(set) var loadingCode = false
    public internal(set) var codeExpired = false
    public internal(set) var pairingWhy: String?
    var codeShown: Task<Void, Never>?
    public internal(set) var paired = false
    public internal(set) var pairedAtEntry = false
    /// Non-nil once setup ended, until a page opens again.
    public internal(set) var closingState: ClosingState? {
        didSet {
            guard closingState != oldValue else { return }
            if let closingState {
                if !endingExplicitVisit {
                    endedFirstRun = true
                    host.defaults.set(true, forKey: Self.reachedEnd)
                    // Paired, there is no place to come back to; pairing left for later keeps its own.
                    if closingState == .connected { forgetPlace() }
                } else {
                    endedFirstRun = false
                }
                endingExplicitVisit = false
                onEnd?(closingState)
            } else {
                endedFirstRun = false
                endingExplicitVisit = false
            }
        }
    }
    /// Setup ended.
    @ObservationIgnored public var onEnd: ((ClosingState) -> Void)?
    /// A backup made its recovery key, which only setup shows, whether or not its window is still open.
    @ObservationIgnored public var onBackupKey: (() -> Void)?
    var pairEntered = false
    // His agent accounts on the embedded T3: as T3 lists them, a sign-in he started, and why an ask failed.
    public internal(set) var agents: [AgentAccount]?
    public internal(set) var agentSignIn: (instanceId: String, step: AgentSignIn)?
    public internal(set) var agentsWhy: String?
    public internal(set) var isAskingAgents = false
    // How many changes he asked of T3 on the page: a poll's list read before one is older than its answer.
    var agentChanges = 0
    // Step 2: unified macOS Permissions page ("Let's make you a power user", Variant C).
    public var permissionsMode: PermissionsMode = .first
    public var permissionStates: [PermissionID: PermissionState] = Dictionary(
        uniqueKeysWithValues: PermissionID.allCases.map { ($0, .checking) }
    )
    public var expandedPermission: PermissionID?
    public var isQuickPermissionsExpanded = false
    public var showNotListedHelp = false
    public internal(set) var isRunningQuickSequence = false
    public internal(set) var permissionsMailNeverOpened = false
    public var macOSMajorVersion: Int = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
    var optedOutPermissions: Set<PermissionID> = []
    var pendingPermissionRow: PermissionID?
    /// The read under way (`refreshPermissions`).
    var permissionRead: Task<PermissionID?, Never>?
    var pendingPermissionRefresh = false
    var pendingActivation = false
    /// Counts each time the Permissions page was left (`isStillOnPermissions`).
    var permissionVisit = 0
    public internal(set) var reopenFailure: String?
    public internal(set) var isReopeningLife = false
    public private(set) var permissionAttempt = UUID()

    public func cancelSettingsReturn() {
        expandedPermission = nil
        showNotListedHelp = false
        invalidatePermissionAttempt()
        host.defaults.removeObject(forKey: Self.sentPermissionRows)
        settingsVisitsSeen = settingsVisitsSeen.filter { permissionState($0.key) == .refused }
        leavePermissions()
    }

    func invalidatePermissionAttempt() {
        permissionAttempt = UUID()
        reopenFailure = nil
        isReopeningLife = false
        clearPermissionReturnRecord()
    }

    func clearPermissionReturnRecord() {
        host.defaults.removeObject(forKey: Self.returningFromSettings)
        host.defaults.removeObject(forKey: Self.returningPermissionRow)
        host.defaults.removeObject(forKey: Self.returningPage)
        host.defaults.removeObject(forKey: Self.returningOrigin)
    }
    public internal(set) var isAskingPermission = false
    /// Quick permissions whose question ended without a yes, or never came: System Settings is what is left.
    var askedInVain: Set<PermissionID> = []
    /// Visits to System Settings (`SetupHost.systemSettingsVisits`) when a row was last sent there or judged.
    var settingsVisitsSeen: [PermissionID: Int] = [:]
    var isMacLockedForPermissions = false
    var permissionPollingTask: Task<Void, Never>?
    // Every flow's lines, by the flow's name ("ai", "voice"): the steps that tick themselves.
    public var flows: [String: Flow] = [:]
    // Step 6: iMessage automation (`imessage-automation`), what is proven and his check.
    public var automation: AutomationCheck = .unread
    // The helper's settings: what step 7 skips on, and the sources step 5 adds to.
    public internal(set) var sources: [String] = []
    var explicit: SetupStep?
    var inSourceFlow = false
    /// Where to return after finishing a Permissions detour opened from Sources (first-run or explicit Connect apps).
    var permissionReturnOrigin: PermissionReturnOrigin?
    var backingIntoBackup = false
    var current: SetupStep
    var polling: Task<Void, Never>?

    /// What setup does outside its own state: the helper, his browser, the window, his defaults.
    public let host: SetupHost

    @preconcurrency
    public init(
        supervisor: Supervisor, step: SetupStep? = nil, host: SetupHost,
        gateway: (@MainActor () -> (any WebAddressGateway)?)? = nil,
        pageID: String? = nil,
        permissionRow: String? = nil
    ) {
        self.supervisor = supervisor
        self.host = host
        explicit = step
        pendingPageID = pageID
        pendingPermissionRow = permissionRow.flatMap(PermissionID.init(wireName:))
        voice = SetupVoice(host: host)
        address = WebAddressPicker(supervisor: supervisor, progress: host.progress, gateway: gateway)
        let keptStep = Self.savedStep(in: host.defaults)
        if step == nil, host.defaults.bool(forKey: Self.returningFromSettings) {
            let returnPage =
                host.defaults.string(forKey: Self.returningPage).flatMap(SetupStep.init(rawValue:)) ?? keptStep
            let origin =
                host.defaults.string(forKey: Self.returningOrigin).flatMap(PermissionReturnOrigin.init(rawValue:))
            if let returnPage, [.permissions, .sources, .messaging, .computerScreen].contains(returnPage) {
                current = returnPage
                switch origin {
                case .firstRun:
                    explicit = nil
                    inSourceFlow = false
                    permissionsMode = .first
                case .firstRunSources:
                    explicit = .permissions
                    inSourceFlow = false
                    permissionsMode = .settings
                    permissionReturnOrigin = .firstRunSources
                case .explicitSourceFlow:
                    explicit = .permissions
                    inSourceFlow = false
                    permissionsMode = .settings
                    permissionReturnOrigin = .explicitSourceFlow
                case .move:
                    explicit = .permissions
                    inSourceFlow = false
                    permissionsMode = .move
                case .settings:
                    explicit = .permissions
                    inSourceFlow = false
                    permissionsMode = .settings
                case .explicit:
                    explicit = returnPage
                    inSourceFlow = returnPage == .sources
                case nil:
                    // Legacy fallback when only returningFromSettings + keptStep were written.
                    if returnPage == .permissions, !host.defaults.bool(forKey: Self.movePermissionsPending),
                        supervisor.info?.started != true
                    {
                        explicit = nil
                        permissionsMode = .first
                    } else {
                        explicit = returnPage
                    }
                    inSourceFlow = returnPage == .sources
                }
            } else {
                current = keptStep ?? .computer
            }
        } else {
            current = step ?? keptStep ?? .computer
            inSourceFlow = step == .sources
        }
        ticked = Set(host.defaults.stringArray(forKey: Self.keptTicked) ?? [])
        if host.defaults.bool(forKey: Self.movePermissionsPending) {
            permissionsMode = .move
        }
        seedLanguages()
    }

    public var catalog: SetupCatalog? { supervisor.info?.setup }
    var pendingPageID: String?
    private var hasSeededLanguages = false
    private var hasSavedLanguages = false

    func persistTicked() {
        if ticked.isEmpty {
            host.defaults.removeObject(forKey: Self.keptTicked)
        } else {
            host.defaults.set(ticked.sorted(), forKey: Self.keptTicked)
        }
    }

    /// Whether host voice transcription still requires setup (`transcriptionStepStatus` from `life app`, falling back to
    /// missing `"voice"` source when older/minimal fixtures omit the field).
    public var needsTranscriptionSetup: Bool {
        if let status = supervisor.info?.transcriptionStatus {
            return status != "done"
        }
        return !sources.contains("voice")
    }

    /// The page starts from the languages he saved, so opening it again never replaces them with this Mac's own.
    func seedLanguages() {
        if !hasSavedLanguages, let saved = supervisor.info?.owner?.languages, !saved.isEmpty {
            langs = Set(saved)
            hasSavedLanguages = true
            hasSeededLanguages = true
        }
        guard !hasSeededLanguages, let catalog else { return }
        let code = Locale.current.language.languageCode?.identifier
        if let language = catalog.initialLanguage(for: code) {
            if langs.isEmpty { langs = [language] }
            hasSeededLanguages = true
        }
    }

    /// Opens AI accounts inline from `AIStep` so "Done" returns to `AIStep` instead of closing setup.
    public func openAgentsFromAI() {
        returnFromAgents = .ai
        jump(to: .agents)
    }

    /// Opens voice transcription setup from `VoiceStep` so completing, skipping or backing out returns to `VoiceStep`.
    public func openTranscriptionFromVoice() {
        jump(to: .langs)
        returnFromLangs = .voice
    }

    public func openPage(_ id: String?, permissionRow: String? = nil) {
        returnsToMoveList = false
        permissionReturnOrigin = nil
        pendingPageID = id
        pendingPermissionRow = permissionRow.flatMap(PermissionID.init(wireName:))
        afterKey = nil
        if id != nil {
            isRecoveringKey = false
            resolvePage()
            return
        }
        resumeAutomatic()
    }

    /// Automatic and menu resume (no explicit page): honors parked move, unsaved recovery key, unfinished move list,
    /// durable first-run cursor, upgraded started-without-cursor fallback to Pair, and finished review from Welcome.
    private func resumeAutomatic() {
        closingState = nil
        explicit = nil
        inSourceFlow = false
        guard let info = supervisor.info else {
            isRecoveringKey = false
            if let kept = Self.savedStep(in: host.defaults), !Self.postInitFirstRunSteps.contains(kept) {
                current = kept
            }
            return
        }
        if info.moveParked == true {
            isRecoveringKey = false
            moveMode = .resting
            current = .move
            return
        }
        if Self.unsavedKeyPage(info) != nil || backupKey != nil {
            isRecoveringKey = true
            return
        }
        isRecoveringKey = false
        if info.moveUnfinished == true {
            showMoveList()
            return
        }
        let kept = Self.savedStep(in: host.defaults)
        if !info.started {
            if let kept {
                current = Self.postInitFirstRunSteps.contains(kept) ? .ai : kept
            } else {
                current = .computer
            }
            return
        }
        let page = Self.startPage(info, in: host.defaults) ?? .computer
        current = Self.stepsAfterAI.contains(page) && isInterruptedAISignIn ? .ai : page
    }

    /// True when `init` succeeded (`started == true`) with a real provider choice (not deferred) whose sign-in did not finish.
    var isInterruptedAISignIn: Bool {
        guard supervisor.info?.started == true, !isDeliberatelyDeferredAI else { return false }
        if aiIntegration?.state == .working { return false }
        if hasReadSettings { return aiDeferred != true }
        if let state = aiIntegration?.state { return state != .working }
        return false
    }

    /// True when the owner deliberately deferred AI setup (`init --engine later` or explicit "Set up later" after init).
    var isDeliberatelyDeferredAI: Bool {
        aiDeferred == true
            || host.defaults.bool(forKey: Self.aiDeferredInSetup)
            || supervisor.info?.aiOverview?.memory.provider == "Not set up"
    }

    /// Whether Memory AI has an actual configured account (gates explicit `ai` -> `agents` redirect).
    public var hasConfiguredMemoryAI: Bool {
        if isDeliberatelyDeferredAI { return false }
        if let state = aiIntegration?.state {
            return state == .working || state == .connecting
        }
        if let engine = configuredEngine {
            return !engine.isEmpty && engine != "later"
        }
        if let engine = supervisor.info?.aiOverview?.memory.engine {
            return !engine.isEmpty && engine != "later"
        }
        return false
    }

    /// Whether Memory AI is ready for History backfill (working and not deferred).
    public var isMemoryAIReady: Bool {
        !isDeliberatelyDeferredAI && aiIntegration?.state == .working
    }

    /// Whether at least one source or messaging integration is actually connected and readable
    /// (never counting checked-but-unsaved boxes, off rows, broken/waiting rows, missing or unread FDA, or absent stores).
    public var hasReadableConnectedInput: Bool {
        (sourceIntegrations + messagingIntegrations).contains { integration in
            (integration.state == .working || integration.state == .connecting)
                && integration.storeAbsent != true
                && !integration.isMissingFullDiskAccess && !integration.isFullDiskAccessUnread
        }
    }

    /// History entry requires ready Memory AI, readable connected input (including messaging), and no picked range.
    public var isFarEligible: Bool {
        isMemoryAIReady && hasReadableConnectedInput && aiIntegration?.howFarBack?.picked == nil
    }

    var isFirstRunUnfinished: Bool {
        guard let info = supervisor.info else { return !host.defaults.bool(forKey: Self.reachedEnd) }
        return !info.started || !(info.phonePaired || host.defaults.bool(forKey: Self.reachedEnd))
    }

    func resolvePage() {
        guard let catalog else { return }
        if let id = pendingPageID {
            var target = SetupStep.opened(id, catalog)
            // Nothing to teach before Life is set up: setup itself goes on.
            if target == .voice, supervisor.info?.started != true { target = nil }
            // A backup key he hasn't saved comes first as a temporary recovery interrupt, never an explicit visit.
            if target == .voice, let info = supervisor.info, Self.unsavedKeyPage(info) != nil {
                afterKey = .voice
                isRecoveringKey = true
                explicit = nil
                inSourceFlow = false
                closingState = nil
                pendingPageID = nil
                return
            }
            if target == .move { moveMode = nil }
            if target == .permissions, permissionsMode != .move, supervisor.info?.started == true {
                permissionsMode = .settings
            }
            if target == .permissions { expandedPermission = nil }
            if target == .permissions, let focus = pendingPermissionRow {
                pendingPermissionRow = nil
                expandedPermission = focus
                showNotListedHelp = false
                if focus.isQuick { isQuickPermissionsExpanded = true }
            }
            if supervisor.info?.started != true {
                if (target == .ai || target == .pair), current != .ai || !hasMatchingIdentityConfirmation {
                    closingState = nil
                    explicit = nil
                    inSourceFlow = false
                    keep(.ai)
                } else {
                    jump(to: target)
                }
            } else if target == .ai, hasConfiguredMemoryAI, SetupStep.opened("agents", catalog) == .agents {
                jump(to: .agents)
            } else {
                jump(to: target)
            }
            pendingPageID = nil
        }
    }
}
