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

    private struct Command {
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
    public private(set) var isFrozen = false
    private var heartbeat = SupervisorHeartbeat()
    private var watchdogTimer: Timer?
    private static let heartbeatCheckInterval: TimeInterval = 30
    private var commands: [String: Command] = [:]
    private var nightly: Process?
    private var nightlyFailure: HelperReadFailure?
    private var operationFailures: [Operation: HelperReadFailure] = [:]
    private var timer: Timer?
    private var isAsleep = false
    private var lastTick: Date?

    private let role: @MainActor () -> MacRole
    private let admitStartup: @MainActor () async -> Int32
    private let startGatewayBeforeAdmission: Bool
    private let readInfo: @MainActor () async -> Result<Info, HelperReadFailure>
    private let process: @MainActor ([String]) -> Process
    private let runProcess: @MainActor (Process) throws -> Void
    private let refreshVoice: @MainActor () async -> Int32
    private let delay: @MainActor (Int) async throws -> Void
    private let now: @MainActor () -> Date
    private let makeTimer: @MainActor (TimeInterval, @escaping @MainActor () -> Void) -> Timer
    private let readIntegrations: @MainActor (Info) async -> Result<[Integration], HelperReadFailure>
    private let readEmbedderModel: @MainActor (Info) async -> Result<EmbedderModelStatus, HelperReadFailure>
    private let setSemanticModelAction: @MainActor (Info, Bool) async -> Result<EmbedderModelStatus, HelperReadFailure>
    private let readHandoffs: @MainActor (Info, String?, Int) async -> Result<ComputerHandoffsReply, HelperReadFailure>
    private let ackHandoffs: @MainActor (Info, [String]) async -> Bool
    private let openHandoffAction: @MainActor (Info, String) async -> Bool
    private let dismissHandoffAction: @MainActor (Info, String) async -> Bool
    private let handoffDelay: @MainActor (Int) async throws -> Void
    private var recovery: Task<Void, Never>?
    private var handoffsWatcher: Task<Void, Never>?
    private var handoffsVersion: String?
    private var readRetrySeconds = 1
    private var isReading = false
    private var hasPendingRefresh = false
    private var refreshTask: Task<Void, Never>?
    private var refreshWaiters: [CheckedContinuation<Void, Never>] = []
    private var isStopped = false
    private var isMovePaused = false
    private var admitted = false
    private var generation = 0
    private var integrationRead = 0
    private var voiceRefresh: Task<Void, Never>?
    private var voiceRefreshNumber = 0
    /// Voice's jobs may be stopped or out of date: each pass tries again until a refresh works.
    private var isVoiceStale = false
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
    private static let recordingsOccupied: Int32 = 3
    /// The archive actions refused for that: trying again can't work.
    private var occupied: Set<Operation> = []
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
    private func allowHost() -> Bool {
        guard role() == .host else {
            stopHostWork(markStopped: false)
            return false
        }
        return true
    }

    private func stopHostWork(markStopped: Bool) {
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

    private func cancelInFlightRefresh() {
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

    public func report(_ failure: HelperReadFailure?, for operation: Operation) {
        operationFailures[operation] = failure
        if operation == .voiceRefresh { isVoiceStale = failure != nil }
    }

    /// Setup reads expire with their window; refresh/archive errors can also be dismissed explicitly.
    public func clearSetupFailures() {
        for operation: Operation in [
            .computer, .settings, .backupCheck, .backupFolders, .voiceStatus, .automation, .webAddress, .agents,
        ] {
            operationFailures[operation] = nil
        }
    }

    public func dismiss(_ id: String) {
        guard let operation = Operation(rawValue: id) else { return }
        operationFailures[operation] = nil
    }

    public func perform(_ operation: Operation, command: @MainActor () async -> Int32) async {
        guard allowHost() else { return }
        let code = await command()
        guard allowHost() else { return }
        if code == Self.recordingsOccupied { occupied.insert(operation) } else { occupied.remove(operation) }
        report(HelperRead.failure(code: code), for: operation)
    }

    /// Stops supervised helpers and pauses refresh/voice restarts while `move prepare` or `move restore` runs.
    public func pauseForMove() {
        isMovePaused = true
        generation += 1
        cancelInFlightRefresh()
        recovery?.cancel(); recovery = nil
        voiceRefresh?.cancel(); voiceRefresh = nil
        timer?.invalidate(); timer = nil
        for name in Array(commands.keys) { endCommand(name) }
    }

    /// Re-enables refresh after `move prepare` or `move restore` finishes and reconciles current host state.
    public func resumeFromMove() async {
        isMovePaused = false
        await start()
    }

    public func start() async {
        guard allowHost() else { return }
        onBecomingHost?()
        isMovePaused = false
        isStopped = false
        recordHeartbeat()
        startWatchdog()
        await refresh()
    }

    /// Re-evaluates whether the supervisor's status heartbeat has gone silent past `SupervisorHeartbeat.frozenThreshold`.
    public func checkHeartbeat() {
        guard allowHost() else { return }
        isFrozen = heartbeat.isFrozen(at: now())
    }

    private func recordHeartbeat() {
        heartbeat.record(at: now())
        isFrozen = false
    }

    private func startWatchdog() {
        watchdogTimer?.invalidate()
        watchdogTimer = Timer.scheduledTimer(withTimeInterval: Self.heartbeatCheckInterval, repeats: true) {
            [weak self] _ in
            Task { @MainActor in self?.checkHeartbeat() }
        }
    }

    @discardableResult private func startHelpers(previous: Info?) -> Bool {
        guard let info else { return false }
        let wanted = info.started ? info.supervised : []
        let names = Set(wanted.map { $0.joined(separator: " ") })
        let gatewayChanged = previous != nil && previous?.gatewayFingerprint != info.gatewayFingerprint
        let gatewayName = info.gatewayCommand.joined(separator: " ")
        var changed = false
        for name in Array(commands.keys) where !names.contains(name) || (name == gatewayName && gatewayChanged) {
            endCommand(name); changed = true
        }
        for args in wanted {
            let name = args.joined(separator: " ")
            if commands[name] == nil { commands[name] = Command(); changed = true }
            if let command = commands[name], command.process != nil,
                let started = command.started, now().timeIntervalSince(started) >= CommandBackoff.healthySeconds
            {
                commands[name]?.backoff = CommandBackoff(); commands[name]?.failure = nil
            }
            if commands[name]?.process == nil && commands[name]?.retry == nil { keep(args) }
        }
        if !info.started || info.moveParked == true {
            timer?.invalidate(); timer = nil
        } else if timer == nil {
            tickIfDue()
            timer = makeTimer(Double(info.nightlyEveryMinutes) * 60) { self.tick() }
        }
        return changed
    }

    public var updateWorkers: (gateway: Int32, workers: [Int32])? {
        guard let info, info.started, !isAsleep, !isStopped, helperFailure == nil,
            let gateway = commands[info.gatewayCommand.joined(separator: " ")]?.process,
            gateway.isRunning, commands.count == info.supervised.count,
            commands.values.allSatisfy({ $0.process?.isRunning == true })
        else { return nil }
        return (gateway.processIdentifier, commands.values.compactMap { $0.process?.processIdentifier })
    }

    /// Closed reason why `canDrain` is currently blocked by an active host task, or `nil` when free.
    public var drainBlocker: String? {
        if nightly?.isRunning == true { return "nightly" }
        if info?.importRunning == true { return "import" }
        if info?.liveVoiceRunning == true { return "liveVoice" }
        if voiceRefresh != nil { return "voice" }
        if !handoffs.isEmpty { return "ownerStep" }
        if isRecoveryKeyWaiting { return "recoveryKey" }
        return nil
    }

    public var canDrain: Bool {
        updateWorkers != nil && !isReading && drainBlocker == nil
    }

    /// A routine refresh ends within seconds: it is waited for briefly, so it never costs an update he asked for.
    private func waitForRead() async {
        for _ in 0..<100 where isReading {
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
        }
    }

    public func drainForUpdate() async -> Bool {
        guard allowHost() else { return false }
        // `info` can be a minute old: an import or a conversation begun since is asked for again before anything stops.
        await waitForRead()
        guard allowHost(), canDrain, case .success(let latest) = await readInfo(), latest.importRunning != true,
            latest.liveVoiceRunning != true
        else {
            return false
        }
        await waitForRead()
        guard canDrain else { return false }
        let workers = commands.values.compactMap(\.process)
        stop()
        for _ in 0..<100 {
            if workers.allSatisfy({ !$0.isRunning }) { return true }
            do { try await Task.sleep(for: .milliseconds(200)) } catch { break }
        }
        await start()
        return false
    }

    public func stop() { stopHostWork(markStopped: true) }

    /// Bounded retries after `restart()` so the newly spawned gateway can finish binding before setup reads stale `.off` rows.
    private static let restartReboundAttempts = 4

    public func restart() async {
        guard allowHost() else { return }
        generation += 1
        let restartGeneration = generation
        cancelInFlightRefresh()
        endServices()
        await start()
        guard allowHost(), !isStopped, !isAsleep, generation == restartGeneration, info?.started == true else { return }
        for _ in 0..<Self.restartReboundAttempts where integrationsFailure == .unreachable {
            do { try await handoffDelay(1) } catch { return }
            guard allowHost(), !isStopped, !isAsleep, generation == restartGeneration, info?.started == true else {
                return
            }
            await refreshIntegrations()
        }
    }

    public func willSleep() {
        isAsleep = true; generation += 1; integrationRead += 1
        cancelInFlightRefresh()
        recovery?.cancel(); recovery = nil
        handoffsWatcher?.cancel(); handoffsWatcher = nil
        timer?.invalidate(); timer = nil
        watchdogTimer?.invalidate(); watchdogTimer = nil
        heartbeat.pause()
        isFrozen = false
        for name in Array(commands.keys) { commands[name]?.retry?.cancel(); commands[name]?.retry = nil }
    }

    public func didWake() async {
        isAsleep = false
        guard allowHost() else { return }
        recordHeartbeat()
        startWatchdog()
        await refresh()
    }

    /// An explicit tap retries only that failure; automatic refresh keeps the command's backoff.
    public func retry(_ id: String) async {
        guard allowHost() else { return }
        onFailureRetry?(id)
        if Operation(rawValue: id) == .voiceRefresh {
            await perform(.voiceRefresh, command: refreshVoice)
            return
        }
        if id == "nightly" { tickIfDue(isRetry: true) }
        if commands[id] != nil {
            commands[id]?.retry?.cancel(); commands[id]?.retry = nil
            commands[id]?.eligible = nil
            commands[id]?.backoff = CommandBackoff()
        }
        await refresh()
    }

    private func endCommand(_ name: String) {
        guard let command = commands.removeValue(forKey: name) else { return }
        command.retry?.cancel()
        command.process?.terminationHandler = nil
        if command.process?.isRunning == true { command.process?.terminate() }
    }

    private func endServices() { for name in Array(commands.keys) { endCommand(name) } }

    private func keep(_ args: [String]) {
        let name = args.joined(separator: " ")
        guard allowHost(), !isStopped, !isAsleep, commands[name] != nil else { return }
        if let eligible = commands[name]?.eligible, eligible > now() {
            scheduleCommand(args, after: max(1, Int(ceil(eligible.timeIntervalSince(now())))))
            return
        }
        let p = process(args)
        commands[name]?.process = p
        commands[name]?.started = now()
        p.terminationHandler = { [weak self] p in
            Task { @MainActor in
                guard let self, self.commands[name]?.process === p else { return }
                self.failed(args, failure: .exited)
            }
        }
        do {
            try runProcess(p)
            if (commands[name]?.backoff.failures ?? 0) < CommandBackoff.crashLoopThreshold {
                commands[name]?.failure = nil
            }
            commands[name]?.eligible = nil
        } catch { HelperRead.log(error); failed(args, failure: .start) }
    }

    private func failed(_ args: [String], failure: HelperReadFailure) {
        let name = args.joined(separator: " ")
        guard var command = commands[name] else { return }
        let baseSeconds: Int
        if let info {
            baseSeconds = info.restartAfterSeconds
        } else if startGatewayBeforeAdmission && name == "gateway" {
            baseSeconds = 5
        } else {
            return
        }
        let ranFor = failure == .start ? 0 : command.started.map { now().timeIntervalSince($0) } ?? 0
        let seconds = command.backoff.failed(base: baseSeconds, ranFor: ranFor)
        command.process?.terminationHandler = nil
        command.process = nil; command.failure = failure
        command.eligible = now().addingTimeInterval(Double(seconds))
        commands[name] = command
        scheduleCommand(args, after: seconds)
    }

    private func scheduleCommand(_ args: [String], after seconds: Int) {
        let name = args.joined(separator: " ")
        guard allowHost(), !isStopped, !isAsleep else { return }
        commands[name]?.retry?.cancel()
        commands[name]?.retry = Task { [weak self, delay] in
            do { try await delay(seconds) } catch { return }
            guard !Task.isCancelled, let self, self.commands[name] != nil else { return }
            self.commands[name]?.retry = nil
            self.keep(args)
        }
    }

    /// The existing due cadence; a running nightly is never overlapped or retried as a service.
    private func tickIfDue(isRetry: Bool = false) {
        guard allowHost(), let info, info.started, info.moveParked != true, !isAsleep, !isStopped, !isUpdateActive,
            nightly?.isRunning != true
        else { return }
        if !isRetry, let lastTick, now().timeIntervalSince(lastTick) < Double(info.nightlyEveryMinutes) * 60 { return }
        tick(isRetry: isRetry)
    }

    private func tick(isRetry: Bool = false) {
        guard allowHost(), let info, !isAsleep, !isStopped, !isUpdateActive, nightly?.isRunning != true else { return }
        if !isRetry { lastTick = now() }
        let p = process(info.nightlyCommand)
        p.terminationHandler = { [weak self] p in
            Task { @MainActor in
                guard let self, self.nightly === p else { return }
                self.nightlyFailure = p.terminationStatus == 0 ? nil : .exited
                self.nightly = nil
            }
        }
        do { try runProcess(p); nightly = p; nightlyFailure = nil } catch {
            HelperRead.log(error); nightlyFailure = .start
        }
    }
}
