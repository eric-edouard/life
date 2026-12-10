import Foundation
import LifeAppWire
import Observation

/// What launchd did for the owner's checkout, for the app: the helper commands the helper says a host keeps running
/// (started again after the delay it gives), and the nightly tick at the interval it gives (its own schedule decides what
/// is due).
@MainActor @Observable
public final class Supervisor {
    /// The helper's last `app` answer: whether Life is set up, whether a phone is paired, and its status reads.
    public private(set) var info: Info?
    /// The integrations as the gateway last read them: the menu's rows and, next, the setup window's steps.
    public private(set) var integrations: [Integration] = []
    /// True once `refreshIntegrations()` has completed at least one read (even if empty or the gateway failed).
    public private(set) var integrationsLoaded = false
    private var services: [String: Process] = [:]
    private var nightly: Process?
    private var timer: Timer?

    private let readInfo: @MainActor () async -> Info?
    private let process: @MainActor ([String]) -> Process
    private let refreshVoice: @MainActor () async -> Void
    private let delay: @MainActor (Int) async throws -> Void
    private let readIntegrations: @MainActor (Info) async -> [Integration]?
    private var recovery: Task<Void, Never>?
    private var retrySeconds = 1
    private var isReading = false
    private var hasPendingRefresh = false
    private var isStopped = false
    private var generation = 0
    private var voiceRefresh: Task<Void, Never>?
    public var onOpenAtLogin: ((Bool) -> Void)?
    /// Launch settings and setup are decided once, only after a real answer.
    public var onFirstInfo: ((Info) -> Void)?

    public init(
        readInfo: @escaping @MainActor () async -> Info?,
        process: @escaping @MainActor ([String]) -> Process,
        refreshVoice: @escaping @MainActor () async -> Void,
        delay: @escaping @MainActor (Int) async throws -> Void = { try await Task.sleep(for: .seconds($0)) },
        readIntegrations: @escaping @MainActor (Info) async -> [Integration]? = { await $0.status.integrations() }
    ) {
        self.readInfo = readInfo
        self.process = process
        self.refreshVoice = refreshVoice
        self.delay = delay
        self.readIntegrations = readIntegrations
    }

    public func refresh() async {
        guard !isStopped else { return }
        if isReading {
            hasPendingRefresh = true
            return
        }
        isReading = true
        let current = generation
        let loaded = await readInfo()
        isReading = false
        guard !isStopped, generation == current else { return }
        if hasPendingRefresh {
            hasPendingRefresh = false
            await refresh()
            return
        }
        if let loaded {
            let previous = info
            let first = previous == nil
            info = loaded
            if first || previous?.openAtLogin != loaded.openAtLogin { onOpenAtLogin?(loaded.openAtLogin) }
            let changed = startHelpers(previous: previous)
            if first || changed || previous?.settingsFingerprint != loaded.settingsFingerprint {
                let previousRefresh = voiceRefresh
                voiceRefresh = Task { [weak self] in
                    await previousRefresh?.value
                    guard !Task.isCancelled, let self, !self.isStopped else { return }
                    await self.refreshVoice()
                }
            }
            if first {
                let hook = onFirstInfo
                onFirstInfo = nil
                hook?(loaded)
            }
        }
        let needsRetry =
            loaded == nil || (info?.started == true && info?.supervised.isEmpty == false && services.isEmpty)
        if !needsRetry { retrySeconds = 1 }
        scheduleRecovery(after: needsRetry ? retrySeconds : 60)
        if needsRetry { retrySeconds = min(retrySeconds * 2, 60) }
        Task { await refreshIntegrations() }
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

    /// The integrations again, from the gateway: the menu when it opens, and every minute while the app runs.
    public func refreshIntegrations() async {
        if let info, let loaded = await readIntegrations(info) {
            integrations = loaded
        }
        if info?.started == true {
            integrationsLoaded = true
        }
    }

    public func start() async {
        isStopped = false
        await refresh()
    }

    @discardableResult private func startHelpers(previous: Info?) -> Bool {
        guard let info else { return false }
        let wanted = info.started ? info.supervised : []
        let names = Set(wanted.map { $0.joined(separator: " ") })
        var changed = false
        let gatewayChanged = previous != nil && previous?.gatewayFingerprint != info.gatewayFingerprint
        for (name, process) in services where !names.contains(name) || (name == "gateway" && gatewayChanged) {
            services[name] = nil
            process.terminationHandler = nil
            if process.isRunning { process.terminate() }
            changed = true
        }
        for args in wanted where services[args.joined(separator: " ")] == nil {
            keep(args, restartAfter: info.restartAfterSeconds)
            changed = true
        }
        guard info.started else {
            timer?.invalidate(); timer = nil
            return changed
        }
        if timer == nil {
            tick()
            timer = Timer.scheduledTimer(withTimeInterval: Double(info.nightlyEveryMinutes) * 60, repeats: true) { _ in
                Task { @MainActor in self.tick() }
            }
        }
        return changed
    }

    /// The app ends: every process of Life's with it.
    public func stop() {
        isStopped = true
        hasPendingRefresh = false
        generation += 1
        recovery?.cancel()
        recovery = nil
        voiceRefresh?.cancel()
        voiceRefresh = nil
        retrySeconds = 1
        timer?.invalidate()
        timer = nil
        endServices()
        if nightly?.isRunning == true { nightly?.terminate() }
        nightly = nil
    }

    /// Settings changed: the helper reads them once per process, so each service starts again (a nightly running
    /// finishes on the settings it started with).
    public func restart() async {
        endServices()
        await start()
    }

    private func endServices() {
        for p in services.values where p.isRunning { p.terminate() }
        services = [:]
    }

    private func keep(_ args: [String], restartAfter: Int) {
        let name = args.joined(separator: " ")
        let p = process(args)
        p.terminationHandler = { [weak self] _ in
            Task { @MainActor in
                guard let self, self.services[name] === p else { return }
                do { try await self.delay(restartAfter) } catch { return }
                if self.services[name] === p { self.keep(args, restartAfter: restartAfter) }
            }
        }
        do {
            try p.run()
            services[name] = p
        } catch {
            // A relaunch that fails leaves no dead process registered: the next refresh starts it again.
            services[name] = nil
        }
    }

    /// A nightly still running is left to finish (its own lock would refuse a second).
    private func tick() {
        if nightly?.isRunning == true { return }
        let p = process(["memory", "nightly"])
        do {
            try p.run()
            nightly = p
        } catch {}
    }

}
