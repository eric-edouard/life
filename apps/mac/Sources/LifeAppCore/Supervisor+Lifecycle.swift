import Foundation
import LifeAppWire
import LifeWire

extension Supervisor {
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

    func recordHeartbeat() {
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

    @discardableResult func startHelpers(previous: Info?) -> Bool {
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

    func endServices() { for name in Array(commands.keys) { endCommand(name) } }

    func keep(_ args: [String]) {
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

    func failed(_ args: [String], failure: HelperReadFailure) {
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
    func tickIfDue(isRetry: Bool = false) {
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
