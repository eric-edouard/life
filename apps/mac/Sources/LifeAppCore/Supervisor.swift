import Foundation
import LifeAppWire
import LifeWire
import Observation

/// One restart rule, shared by launch failures and exits; refresh never bypasses a pending retry.
struct CommandBackoff {
    static let maximum = 300
    static let healthySeconds: TimeInterval = 30
    static let crashLoopThreshold = 5
    private(set) var failures = 0

    mutating func failed(base: Int, ranFor seconds: TimeInterval) -> Int {
        if seconds >= Self.healthySeconds { failures = 0 }
        failures += 1
        var delay = min(max(base, 1), Self.maximum)
        for _ in 1..<failures {
            delay = min(delay * 2, Self.maximum)
            if delay == Self.maximum { break }
        }
        return delay
    }
}

@MainActor @Observable
public final class Supervisor {
    /// Fixed helper operations bound secondary status; recovery, dismissal or closing setup clears its failure.
    public enum Operation: String, CaseIterable {
        case computer, settings, backupCheck, backupFolders, voiceStatus, automation, voiceRefresh, voiceExport,
            voiceImport, webAddress, agents
    }

    public struct Failure: Identifiable, Equatable {
        public let id: String
        public let reason: String
        public var canRetry = true
        public var canDismiss = false
    }

    struct Command {
        var process: Process?
        var retry: Task<Void, Never>?
        var backoff = CommandBackoff()
        var started: Date?
        var eligible: Date?
        var failure: HelperReadFailure?
    }

    public private(set) var info: Info?
    /// A failed gateway read leaves setup's known steps and the last successful list intact.
    public private(set) var integrations: [Integration] = []
    public private(set) var integrationsLoaded = false
    /// Disk-derived on-demand semantic search model download status (`GET /status/embedder`).
    public private(set) var embedderModel: EmbedderModelStatus?
    public private(set) var embedderActionBusy = false
    public private(set) var embedderPausedInMenu = false
    public private(set) var embedderResumedInMenu = false
    /// Active steps sent from the phone ("Show on my computer") to Life's menu bar; acknowledged as soon as loaded.
    public private(set) var handoffs: [ComputerHandoff] = []
    public private(set) var helperFailure: HelperReadFailure?
    public private(set) var integrationsFailure: HelperReadFailure?
    /// True when the supervisor's status heartbeat has gone silent for > 3 minutes (`SupervisorHeartbeat.frozenThreshold`).
    public internal(set) var isFrozen = false
    var heartbeat = SupervisorHeartbeat()
    var watchdogTimer: Timer?
    static let heartbeatCheckInterval: TimeInterval = 30
    var commands: [String: Command] = [:]
    var nightly: Process?
    var nightlyFailure: HelperReadFailure?
    var operationFailures: [Operation: HelperReadFailure] = [:]
    var timer: Timer?
    var isAsleep = false
    var lastTick: Date?

    private let role: @MainActor () -> MacRole
    private let admitStartup: @MainActor () async -> Int32
    let startGatewayBeforeAdmission: Bool
    let readInfo: @MainActor () async -> Result<Info, HelperReadFailure>
    let process: @MainActor ([String]) -> Process
    let runProcess: @MainActor (Process) throws -> Void
    let refreshVoice: @MainActor () async -> Int32
    let delay: @MainActor (Int) async throws -> Void
    let now: @MainActor () -> Date
    let makeTimer: @MainActor (TimeInterval, @escaping @MainActor () -> Void) -> Timer
    private let readIntegrations: @MainActor (Info) async -> Result<[Integration], HelperReadFailure>
    private let readEmbedderModel: @MainActor (Info) async -> Result<EmbedderModelStatus, HelperReadFailure>
    private let setSemanticModelAction: @MainActor (Info, Bool) async -> Result<EmbedderModelStatus, HelperReadFailure>
    private let readHandoffs: @MainActor (Info, String?, Int) async -> Result<ComputerHandoffsReply, HelperReadFailure>
    private let ackHandoffs: @MainActor (Info, [String]) async -> Bool
    private let openHandoffAction: @MainActor (Info, String) async -> Bool
    private let dismissHandoffAction: @MainActor (Info, String) async -> Bool
    let handoffDelay: @MainActor (Int) async throws -> Void
    var recovery: Task<Void, Never>?
    var handoffsWatcher: Task<Void, Never>?
    private var handoffsVersion: String?
    private var readRetrySeconds = 1
    var isReading = false
    private var hasPendingRefresh = false
    private var refreshTask: Task<Void, Never>?
    private var refreshWaiters: [CheckedContinuation<Void, Never>] = []
    var isStopped = false
    var isMovePaused = false
    private var admitted = false
    var generation = 0
    var integrationRead = 0
    var voiceRefresh: Task<Void, Never>?
    private var voiceRefreshNumber = 0
    /// Voice's jobs may be stopped or out of date: each pass tries again until a refresh works.
    var isVoiceStale = false
    /// A backup's recovery key is being made or is on setup's page unsaved: stopping the app now would lose it.
    var isRecoveryKeyWaiting = false
    /// An accepted update is preparing, downloading, waiting or installing: skip starting new nightly runs until it ends.
    public var isUpdateActive = false {
        didSet {
            if oldValue && !isUpdateActive { tickIfDue() }
        }
    }
    public var loginItemNeedsApproval = false
    public var unlockDaemonNeedsApproval = false
    public var onOpenAtLogin: ((Bool) -> Void)?
    public var onUnlockFromPhone: ((Bool) -> Void)?
    public var onOpenLoginItems: (() -> Void)?
    /// `life voice export|import`'s exit when its place already holds something (`RECORDINGS_OCCUPIED`,
    /// voice-recordings-export.ts).
    static let recordingsOccupied: Int32 = 3
    /// The archive actions refused for that: trying again can't work.
    var occupied: Set<Operation> = []
    public var onUpdateChecks: ((Bool) -> Void)?
    public var onUpdateDownloads: ((Bool) -> Void)?
    public var onFirstInfo: ((Info) -> Void)?
    public var onFailureRetry: ((String) -> Void)?
    /// Fires when `start()` enters host mode so the app can wire login, unlock, updater and sleep handlers once.
    public var onBecomingHost: (() -> Void)?

    public var failures: [Failure] {
        var rows: [Failure] = []
        if let helperFailure { rows.append(Failure(id: "app", reason: helperFailure.reason)) }
        if let integrationsFailure { rows.append(Failure(id: "integrations", reason: integrationsFailure.reason)) }
        for name in commands.keys.sorted() {
            guard let command = commands[name], let failure = command.failure else { continue }
            rows.append(
                Failure(
                    id: name,
                    reason: command.backoff.failures >= CommandBackoff.crashLoopThreshold
                        ? "Life keeps stopping. It will try again shortly." : failure.reason))
        }
        for operation in Operation.allCases where operationFailures[operation] != nil {
            let reason: String
            switch operation {
            case .computer, .automation: reason = "Life couldn't check this Mac."
            case .voiceRefresh: reason = "Life couldn't refresh voice."
            case .voiceExport:
                reason =
                    occupied.contains(operation)
                    ? "Choose an empty folder." : "Life couldn't export these recordings."
            case .voiceImport:
                reason =
                    occupied.contains(operation)
                    ? "This computer already has recordings." : "Life couldn't import these recordings."
            default: reason = "Life couldn't read its status."
            }
            rows.append(
                Failure(
                    id: operation.rawValue, reason: reason,
                    canRetry: operation == .voiceRefresh, canDismiss: true))
        }
        if nightlyFailure != nil {
            rows.append(Failure(id: "nightly", reason: "Life couldn't finish updating your memory."))
        }
        return rows
    }

    /// Live role of this Mac at the moment of the check.
    public var currentRole: MacRole { role() }

    public var isBroken: Bool {
        guard currentRole == .host else { return false }
        return isFrozen || !failures.isEmpty || !handoffs.isEmpty || loginItemNeedsApproval || unlockDaemonNeedsApproval
            || integrations.contains { $0.state == .broken && ($0.id != "pendant" || $0.isPendantPaired) }
    }

    public init(
        role: @escaping @MainActor () -> MacRole = { .host },
        admitStartup: @escaping @MainActor () async -> Int32 = { 0 },
        startGatewayBeforeAdmission: Bool = false,
        readInfo: @escaping @MainActor () async -> Result<Info, HelperReadFailure>,
        process: @escaping @MainActor ([String]) -> Process,
        refreshVoice: @escaping @MainActor () async -> Int32,
        delay: @escaping @MainActor (Int) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
        readIntegrations: @escaping @MainActor (Info) async -> Result<[Integration], HelperReadFailure> = {
            await $0.status.integrations()
        },
        readEmbedderModel: @escaping @MainActor (Info) async -> Result<EmbedderModelStatus, HelperReadFailure> = { _ in
            .failure(.unreachable)
        },
        setSemanticModelAction:
            @escaping @MainActor (Info, Bool) async -> Result<EmbedderModelStatus, HelperReadFailure> = { _, _ in
                .failure(.unreachable)
            },
        readHandoffs:
            @escaping @MainActor (Info, String?, Int) async -> Result<ComputerHandoffsReply, HelperReadFailure> = {
                await $0.status.handoffs(after: $1, waitMs: $2)
            },
        ackHandoffs: @escaping @MainActor (Info, [String]) async -> Bool = {
            await $0.status.acknowledgeHandoffs($1)
        },
        openHandoffAction: @escaping @MainActor (Info, String) async -> Bool = {
            await $0.status.openHandoff($1)
        },
        dismissHandoffAction: @escaping @MainActor (Info, String) async -> Bool = {
            await $0.status.dismissHandoff($1)
        },
        handoffDelay: @escaping @MainActor (Int) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
        now: @escaping @MainActor () -> Date = { Date() },
        runProcess: @escaping @MainActor (Process) throws -> Void = { try $0.run() },
        makeTimer: @escaping @MainActor (TimeInterval, @escaping @MainActor () -> Void) -> Timer = { interval, fire in
            Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { _ in Task { @MainActor in fire() } }
        }
    ) {
        self.role = role
        self.admitStartup = admitStartup; self.startGatewayBeforeAdmission = startGatewayBeforeAdmission
        self.readInfo = readInfo; self.process = process; self.refreshVoice = refreshVoice
        self.delay = delay; self.readIntegrations = readIntegrations; self.readEmbedderModel = readEmbedderModel
        self.setSemanticModelAction = setSemanticModelAction; self.readHandoffs = readHandoffs
        self.ackHandoffs = ackHandoffs; self.openHandoffAction = openHandoffAction
        self.dismissHandoffAction = dismissHandoffAction; self.handoffDelay = handoffDelay
        self.now = now; self.runProcess = runProcess; self.makeTimer = makeTimer
    }

    /// Single live role guard: host processes, reads, timers and watchdog run only while this Mac is the host.
    /// Retires any active host work without setting `isStopped` so an explicit unpark/restore can resume once
    /// `move-parked.json` is removed.
    func allowHost() -> Bool {
        guard role() == .host else {
            stopHostWork(markStopped: false)
            return false
        }
        return true
    }

    func stopHostWork(markStopped: Bool) {
        if markStopped {
            isStopped = true
        } else {
            let hadWork =
                info != nil || !commands.isEmpty || nightly != nil || recovery != nil || handoffsWatcher != nil
                || voiceRefresh != nil || timer != nil || watchdogTimer != nil || isReading || isFrozen
                || helperFailure != nil || integrationsFailure != nil || nightlyFailure != nil
                || !operationFailures.isEmpty || admitted
            guard hadWork else { return }
            info = nil; admitted = false
            UsageReporter.shared.follow(nil)
            UiFailureReporter.shared.follow(nil)
            integrations = []; integrationsLoaded = false; embedderModel = nil
            helperFailure = nil; integrationsFailure = nil; nightlyFailure = nil
            operationFailures.removeAll(); occupied.removeAll()
            onOpenAtLogin?(false)
            onUnlockFromPhone?(false)
        }
        generation += 1; integrationRead += 1
        cancelInFlightRefresh()
        recovery?.cancel(); recovery = nil
        handoffsWatcher?.cancel(); handoffsWatcher = nil; handoffs = []; handoffsVersion = nil
        voiceRefresh?.cancel(); voiceRefresh = nil; voiceRefreshNumber += 1
        readRetrySeconds = 1
        timer?.invalidate(); timer = nil
        watchdogTimer?.invalidate(); watchdogTimer = nil
        heartbeat.reset()
        isFrozen = false
        endServices()
        nightly?.terminationHandler = nil
        if nightly?.isRunning == true { nightly?.terminate() }
        nightly = nil
    }

    public func refresh() async {
        guard allowHost(), !isStopped, !isAsleep, !isMovePaused else { return }
        if isReading {
            hasPendingRefresh = true
            await withCheckedContinuation { continuation in
                refreshWaiters.append(continuation)
            }
            return
        }
        isReading = true
        while true {
            let task: Task<Void, Never> = Task { @MainActor [weak self] in
                await self?.runRefreshLoop()
            }
            refreshTask = task
            await task.value
            guard refreshTask == task else { return }
            if hasPendingRefresh, !isStopped, !isAsleep, !isMovePaused { continue }
            refreshTask = nil
            isReading = false
            resumeRefreshWaiters()
            return
        }
    }

    private func resumeRefreshWaiters() {
        let waiters = refreshWaiters
        refreshWaiters.removeAll()
        for waiter in waiters { waiter.resume() }
    }

    func cancelInFlightRefresh() {
        refreshTask?.cancel()
        refreshTask = nil
        isReading = false
        hasPendingRefresh = false
        resumeRefreshWaiters()
    }

    private func runRefreshLoop() async {
        while true {
            hasPendingRefresh = false
            guard !Task.isCancelled, !isStopped, !isAsleep, !isMovePaused, allowHost() else { return }
            let current = generation
            if !admitted {
                if startGatewayBeforeAdmission {
                    let gatewayName = "gateway"
                    if commands[gatewayName] == nil { commands[gatewayName] = Command() }
                    if commands[gatewayName]?.process == nil && commands[gatewayName]?.retry == nil {
                        keep([gatewayName])
                    }
                }
                let code = await admitStartup()
                guard !Task.isCancelled, !isStopped, !isAsleep, generation == current, allowHost() else { return }
                if hasPendingRefresh { continue }
                if code != 0 {
                    helperFailure = HelperRead.failure(code: code)
                    scheduleRecovery(after: readRetrySeconds)
                    readRetrySeconds = min(readRetrySeconds * 2, 60)
                    return
                }
                admitted = true
            }
            let result = await readInfo()
            guard !Task.isCancelled, !isStopped, !isAsleep, generation == current, allowHost() else { return }
            if hasPendingRefresh { continue }
            switch result {
            case .success(let loaded):
                helperFailure = nil
                recordHeartbeat()
                UsageReporter.shared.follow(loaded.analyticsSince)
                UiFailureReporter.shared.follow(loaded.diagnosticsSince)
                if let fda = loaded.fullDiskAccess {
                    UsageReporter.shared.recordPermission("fda", state: fda ? "granted" : "denied")
                }
                let previous = info
                let first = previous == nil
                info = loaded
                if first || previous?.openAtLogin != loaded.openAtLogin
                    || (loaded.openAtLogin && loginItemNeedsApproval)
                {
                    onOpenAtLogin?(loaded.openAtLogin)
                }
                let prevUnlock = previous?.unlockFromPhone ?? false
                let nextUnlock = loaded.unlockFromPhone ?? false
                // While on, every time: that is how a helper that stopped is noticed.
                if first || nextUnlock || prevUnlock != nextUnlock {
                    onUnlockFromPhone?(nextUnlock)
                }
                if first || previous?.updateChecks != loaded.updateChecks { onUpdateChecks?(loaded.updateChecks) }
                if first || previous?.updateDownloads != loaded.updateDownloads {
                    onUpdateDownloads?(loaded.updateDownloads == true)
                }
                let changed = startHelpers(previous: previous)
                let moveParkedChanged = (previous?.moveParked ?? false) != (loaded.moveParked ?? false)
                if first || changed || moveParkedChanged || previous?.settingsFingerprint != loaded.settingsFingerprint
                    || (isVoiceStale && voiceRefresh == nil)
                {
                    startVoiceRefresh()
                }
                if first { let hook = onFirstInfo; onFirstInfo = nil; hook?(loaded) }
                readRetrySeconds = 1
                scheduleRecovery(after: loaded.moveParked == true ? 10 : 60)
            case .failure(let failure):
                helperFailure = failure
                UsageReporter.shared.recordNetworkState("host_unreachable")
                scheduleRecovery(after: readRetrySeconds)
                readRetrySeconds = min(readRetrySeconds * 2, 60)
            }
            await refreshIntegrations()
            await refreshHandoffs()
            startHandoffsWatcher()
            if !hasPendingRefresh { return }
        }
    }

    private func startVoiceRefresh() {
        guard allowHost() else { return }
        let previous = voiceRefresh
        let current = generation
        voiceRefreshNumber += 1
        let number = voiceRefreshNumber
        isVoiceStale = true
        voiceRefresh = Task { [weak self] in
            await previous?.value
            await self?.runVoiceRefresh(generation: current)
            if let self, self.voiceRefreshNumber == number { self.voiceRefresh = nil }
        }
    }

    private func runVoiceRefresh(generation current: Int) async {
        guard !Task.isCancelled, !isStopped, !isAsleep, allowHost() else { return }
        let code = await refreshVoice()
        guard !Task.isCancelled, !isStopped, generation == current, allowHost() else { return }
        report(HelperRead.failure(code: code), for: .voiceRefresh)
    }

    private func scheduleRecovery(after seconds: Int) {
        recovery?.cancel()
        recovery = Task { [weak self, delay] in
            do { try await delay(seconds) } catch { return }
            guard !Task.isCancelled, let self else { return }
            self.recovery = nil
            await self.refresh()
        }
    }

    public func refreshIntegrations() async {
        guard allowHost(), !isStopped, !isAsleep, let info else { return }
        integrationRead += 1
        let read = integrationRead
        let current = generation
        let result = await readIntegrations(info)
        guard !isStopped, !isAsleep, generation == current, integrationRead == read, allowHost() else { return }
        switch result {
        case .success(let loaded):
            integrations = loaded; integrationsFailure = nil; recordHeartbeat()
            UsageReporter.shared.recordNetworkState("online")
        case .failure(let failure):
            integrationsFailure = failure
            if failure == .unreachable { UsageReporter.shared.recordNetworkState("host_unreachable") }
        }
        if info.started {
            integrationsLoaded = true
            await refreshEmbedderModel()
        } else {
            embedderModel = nil
        }
    }

    public func refreshEmbedderModel() async {
        guard allowHost(), !isStopped, !isAsleep, let info, info.started else {
            embedderModel = nil
            return
        }
        let current = generation
        if case .success(let status) = await readEmbedderModel(info) {
            guard !isStopped, !isAsleep, generation == current, allowHost() else { return }
            embedderModel = status
            if status.state == .ready || status.state == .downloading {
                embedderPausedInMenu = false
                embedderResumedInMenu = false
            }
        }
    }

    /// Toggles the on-demand semantic search model strictly through `POST /status/embedder` -> `settings-gate.ts` (`by: "tap"`).
    public func setSemanticModel(enabled: Bool) async {
        guard allowHost(), !embedderActionBusy, let info else { return }
        embedderActionBusy = true
        defer { embedderActionBusy = false }
        if case .success(let updated) = await setSemanticModelAction(info, enabled) {
            embedderModel = updated
            embedderPausedInMenu = !enabled && updated.state == .disabled
            embedderResumedInMenu = enabled && updated.state == .pending
        }
    }

    /// Reads active menu-bar handoffs now and immediately acknowledges any newly arrived steps back to the gateway.
    public func refreshHandoffs() async {
        guard allowHost(), !isStopped, !isAsleep, let info, info.started else {
            handoffs = []
            handoffsVersion = nil
            return
        }
        let current = generation
        if case .success(let reply) = await readHandoffs(info, nil, 0) {
            guard !isStopped, !isAsleep, generation == current, allowHost() else { return }
            await applyHandoffsReply(reply, info: info, generation: current)
        }
    }

    /// Runs a handed-off step's action ONLY when the owner explicitly clicks it inside Life's menu bar.
    public func openHandoff(_ id: String) async {
        guard let info else { return }
        _ = await openHandoffAction(info, id)
        await refreshHandoffs()
    }

    /// Clears a handed-off step from Life's menu bar on the owner's click.
    public func dismissHandoff(_ id: String) async {
        guard let info else { return }
        _ = await dismissHandoffAction(info, id)
        handoffs.removeAll { $0.id == id }
        await refreshHandoffs()
    }

    private func applyHandoffsReply(_ reply: ComputerHandoffsReply, info: Info, generation current: Int) async {
        handoffs = reply.handoffs
        handoffsVersion = reply.version
        let unacked = reply.handoffs.filter { $0.acknowledgedAt == nil }.map(\.id)
        if !unacked.isEmpty {
            let didAck = await ackHandoffs(info, unacked)
            guard didAck, !isStopped, !isAsleep, generation == current else { return }
            let nowIso = ISO8601DateFormatter().string(from: now())
            handoffs = handoffs.map { h in
                unacked.contains(h.id) && h.acknowledgedAt == nil
                    ? ComputerHandoff(
                        id: h.id, title: h.title, detail: h.detail, action: h.action,
                        steps: h.steps, requestedAt: h.requestedAt, acknowledgedAt: nowIso)
                    : h
            }
        }
    }

    private func startHandoffsWatcher() {
        guard allowHost(), !isStopped, !isAsleep, let info, info.started else {
            handoffsWatcher?.cancel()
            handoffsWatcher = nil
            return
        }
        if handoffsWatcher != nil { return }
        let current = generation
        handoffsWatcher = Task { [weak self, handoffDelay] in
            while !Task.isCancelled {
                guard let self, self.allowHost(), !self.isStopped, !self.isAsleep, self.generation == current,
                    let activeInfo = self.info, activeInfo.started
                else { break }
                let result = await self.readHandoffs(activeInfo, self.handoffsVersion, 25_000)
                guard !Task.isCancelled, self.allowHost(), !self.isStopped, !self.isAsleep, self.generation == current
                else { break }
                switch result {
                case .success(let reply):
                    await self.applyHandoffsReply(reply, info: activeInfo, generation: current)
                case .failure:
                    do { try await handoffDelay(2) } catch { break }
                }
            }
            if let self, self.generation == current { self.handoffsWatcher = nil }
        }
    }
}
