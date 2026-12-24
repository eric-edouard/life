import Foundation

/// Coordinates Apple Health reads and uploads: cooldowns advance only on success, failed reads or uploads use
/// bounded retries and backoff without consuming the full or sleep cooldown, and refreshes arriving mid-sync are
/// coalesced into a follow-up pass instead of dropped.
public actor AppleHealthSync {
    public typealias Upload = @Sendable ([AppleHealthMeasurement]) async throws -> Void
    public typealias Read = @Sendable (AppleHealthMeasurement.Kind, Date?) async throws -> [AppleHealthMeasurement]

    public static let fullCooldown: Duration = .seconds(3600)
    public static let sleepCooldown: Duration = .seconds(300)
    public static let observerCooldown: Duration = .seconds(15)
    public static let defaultRetryDelays: [Duration] = [.seconds(5), .seconds(15)]
    public static let defaultFailureBackoff: Duration = .seconds(60)
    public static let maxFollowUpPasses = 2
    public static let recentSleepWindow: TimeInterval = 86_400

    private static let allKinds: [AppleHealthMeasurement.Kind] = [.sleep, .workout]

    private enum Mode {
        case full
        case recentSleep
        case refresh

        func merged(with other: Mode) -> Mode {
            if self == .full || other == .full { return .full }
            if self == .refresh || other == .refresh { return .refresh }
            return .recentSleep
        }
    }

    private struct Pending {
        var upload: Upload
        var mode: Mode
        var fromObserver: Bool
    }

    private enum PassOutcome {
        case succeeded
        case failed
        case notAuthorized
        case locked
        case cancelled
    }

    private let isProtectedDataAvailable: @Sendable () async -> Bool
    private let hasAsked: @Sendable () async throws -> Bool
    private let read: Read
    private let syncedThrough: @Sendable (AppleHealthMeasurement.Kind) -> Date?
    private let setSyncedThrough: @Sendable (AppleHealthMeasurement.Kind, Date) -> Void
    private let report: @Sendable (any Error) -> Void
    private let now: @Sendable () -> ContinuousClock.Instant
    private let wallClock: @Sendable () -> Date
    private let sleep: @Sendable (Duration) async throws -> Void
    private let fullCooldown: Duration
    private let sleepCooldown: Duration
    private let observerCooldown: Duration
    private let retryDelays: [Duration]
    private let failureBackoff: Duration
    private let maxFollowUpPasses: Int

    private var isSyncing = false
    private var pending: Pending?
    private var lastFullSync: ContinuousClock.Instant?
    private var lastSleepCheck: ContinuousClock.Instant?
    private var lastObservedSleepSync: ContinuousClock.Instant?
    private var hasDeferredSleepObservation = false
    private var retryAfter: ContinuousClock.Instant?
    private var syncWaiters: [UUID: CheckedContinuation<Void, Never>] = [:]

    @preconcurrency
    public init(
        isProtectedDataAvailable: @escaping @Sendable () async -> Bool,
        hasAsked: @escaping @Sendable () async throws -> Bool,
        read: @escaping Read,
        syncedThrough: @escaping @Sendable (AppleHealthMeasurement.Kind) -> Date?,
        setSyncedThrough: @escaping @Sendable (AppleHealthMeasurement.Kind, Date) -> Void,
        report: @escaping @Sendable (any Error) -> Void,
        now: @escaping @Sendable () -> ContinuousClock.Instant = { .now },
        wallClock: @escaping @Sendable () -> Date = { Date() },
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        fullCooldown: Duration = AppleHealthSync.fullCooldown,
        sleepCooldown: Duration = AppleHealthSync.sleepCooldown,
        observerCooldown: Duration = AppleHealthSync.observerCooldown,
        retryDelays: [Duration] = AppleHealthSync.defaultRetryDelays,
        failureBackoff: Duration = AppleHealthSync.defaultFailureBackoff,
        maxFollowUpPasses: Int = AppleHealthSync.maxFollowUpPasses
    ) {
        self.isProtectedDataAvailable = isProtectedDataAvailable
        self.hasAsked = hasAsked
        self.read = read
        self.syncedThrough = syncedThrough
        self.setSyncedThrough = setSyncedThrough
        self.report = report
        self.now = now
        self.wallClock = wallClock
        self.sleep = sleep
        self.fullCooldown = fullCooldown
        self.sleepCooldown = sleepCooldown
        self.observerCooldown = observerCooldown
        self.retryDelays = retryDelays
        self.failureBackoff = failureBackoff
        self.maxFollowUpPasses = maxFollowUpPasses
    }

    /// Recheck recent sleep after unlock or foreground; runs a full sync until one has succeeded.
    public func refreshSleep(upload: @escaping Upload) async {
        await enqueueOrRun(mode: .refresh, upload: upload, fromObserver: false)
    }

    /// Event-driven sleep refresh from HealthKit's sleep observer: bypasses the foreground/unlock sleep cooldown
    /// while keeping a short observer cooldown, defers cleanly when locked/unpaired/backed off/throttled so unlock
    /// or foreground picks it up without waiting, and awaits an in-flight sync so HealthKit's completion handler is
    /// not called before the coalesced upload finishes.
    public func sleepObserved(upload: Upload?) async {
        guard await isProtectedDataAvailable(), let upload else {
            hasDeferredSleepObservation = true
            return
        }
        await enqueueOrRun(mode: .recentSleep, upload: upload, fromObserver: true)
    }

    public func sync(recentSleepOnly: Bool = false, upload: @escaping Upload) async {
        await enqueueOrRun(mode: recentSleepOnly ? .recentSleep : .full, upload: upload, fromObserver: false)
    }

    private func resolveRecentSleepOnly(_ mode: Mode) -> Bool {
        switch mode {
        case .full: false
        case .recentSleep: true
        case .refresh: lastFullSync != nil
        }
    }

    private func mergePending(mode: Mode, upload: @escaping Upload, fromObserver: Bool) {
        if var existing = pending {
            existing.upload = upload
            existing.mode = existing.mode.merged(with: mode)
            existing.fromObserver = existing.fromObserver || fromObserver
            pending = existing
        } else {
            pending = Pending(upload: upload, mode: mode, fromObserver: fromObserver)
        }
    }

    private func canStart(mode: Mode, fromObserver: Bool, recentSleepOnly: Bool) -> Bool {
        let current = now()
        if let retryAfter, current < retryAfter {
            if fromObserver { hasDeferredSleepObservation = true }
            return false
        }
        if fromObserver {
            if let lastObservedSleepSync, lastObservedSleepSync.duration(to: current) < observerCooldown {
                hasDeferredSleepObservation = true
                return false
            }
            return true
        }
        if mode == .refresh, hasDeferredSleepObservation {
            return true
        }
        let previous = recentSleepOnly ? lastSleepCheck : lastFullSync
        let cooldown = recentSleepOnly ? sleepCooldown : fullCooldown
        if let previous, previous.duration(to: current) < cooldown {
            return false
        }
        return true
    }

    private func waitForSyncCompletion() async {
        guard isSyncing else { return }
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                if Task.isCancelled || !isSyncing {
                    continuation.resume()
                } else {
                    syncWaiters[id] = continuation
                }
            }
        } onCancel: {
            Task { await self.cancelWaiter(id) }
        }
    }

    private func cancelWaiter(_ id: UUID) { syncWaiters.removeValue(forKey: id)?.resume() }

    private func resumeWaiters() {
        let waiters = syncWaiters
        syncWaiters.removeAll()
        for continuation in waiters.values { continuation.resume() }
    }

    private func enqueueOrRun(mode: Mode, upload: @escaping Upload, fromObserver: Bool) async {
        guard await isProtectedDataAvailable() else {
            if fromObserver { hasDeferredSleepObservation = true }
            return
        }
        if isSyncing {
            mergePending(mode: mode, upload: upload, fromObserver: fromObserver)
            if fromObserver { await waitForSyncCompletion() }
            return
        }
        let initialRecentSleepOnly = resolveRecentSleepOnly(mode)
        guard canStart(mode: mode, fromObserver: fromObserver, recentSleepOnly: initialRecentSleepOnly) else {
            return
        }
        isSyncing = true
        defer { finishSyncCycle() }
        await drainPasses(
            initialUpload: upload, initialRecentSleepOnly: initialRecentSleepOnly, initialFromObserver: fromObserver
        )
    }

    private func finishSyncCycle() {
        if pending?.fromObserver == true { hasDeferredSleepObservation = true }
        isSyncing = false
        pending = nil
        resumeWaiters()
    }

    private func drainPasses(
        initialUpload: @escaping Upload,
        initialRecentSleepOnly: Bool,
        initialFromObserver: Bool
    ) async {
        var currentUpload = initialUpload
        var currentRecentSleepOnly = initialRecentSleepOnly
        var currentFromObserver = initialFromObserver
        var followUps = 0
        var allowRetries = true

        while true {
            let outcome = await runPass(
                upload: currentUpload, recentSleepOnly: currentRecentSleepOnly,
                fromObserver: currentFromObserver, allowRetries: allowRetries
            )
            if outcome == .cancelled { return }
            guard let next = pending, followUps < maxFollowUpPasses else { return }
            pending = nil
            guard await isProtectedDataAvailable() else {
                if next.fromObserver { hasDeferredSleepObservation = true }
                return
            }
            followUps += 1
            currentUpload = next.upload
            currentRecentSleepOnly = resolveRecentSleepOnly(next.mode)
            currentFromObserver = next.fromObserver
            allowRetries = outcome != .failed
        }
    }

    private func absorbPendingIntoRetry(
        upload: inout Upload, recentSleepOnly: inout Bool, fromObserver: inout Bool,
        remainingKinds: inout [AppleHealthMeasurement.Kind]
    ) {
        guard let next = pending else { return }
        pending = nil
        upload = next.upload
        if next.fromObserver { fromObserver = true }
        if !resolveRecentSleepOnly(next.mode) {
            recentSleepOnly = false
            for kind in Self.allKinds where !remainingKinds.contains(kind) { remainingKinds.append(kind) }
        } else if !remainingKinds.contains(.sleep) {
            remainingKinds.insert(.sleep, at: 0)
        }
    }

    private func markSleepSucceeded(fromObserver: Bool) {
        let completedAt = now()
        lastSleepCheck = completedAt
        if fromObserver { lastObservedSleepSync = completedAt }
        hasDeferredSleepObservation = false
    }

    private func finishPass(_ outcome: PassOutcome, fromObserver: Bool, sleepSucceeded: Bool) -> PassOutcome {
        if outcome == .notAuthorized {
            hasDeferredSleepObservation = false
        } else if outcome != .succeeded, fromObserver, !sleepSucceeded {
            hasDeferredSleepObservation = true
        }
        return outcome
    }

    private func runPass(
        upload initialUpload: @escaping Upload, recentSleepOnly initialRecentSleepOnly: Bool,
        fromObserver initialFromObserver: Bool, allowRetries: Bool
    ) async -> PassOutcome {
        var activeUpload = initialUpload
        var activeRecentSleepOnly = initialRecentSleepOnly
        var activeFromObserver = initialFromObserver
        var sleepSucceeded = false
        var remainingKinds: [AppleHealthMeasurement.Kind] = activeRecentSleepOnly ? [.sleep] : Self.allKinds
        let maxAttempts = allowRetries ? retryDelays.count + 1 : 1

        for attempt in 0..<maxAttempts {
            if attempt > 0 {
                guard await isProtectedDataAvailable() else {
                    return finishPass(.locked, fromObserver: activeFromObserver, sleepSucceeded: sleepSucceeded)
                }
                do { try await sleep(retryDelays[attempt - 1]) } catch {
                    return finishPass(.cancelled, fromObserver: activeFromObserver, sleepSucceeded: sleepSucceeded)
                }
                guard await isProtectedDataAvailable() else {
                    return finishPass(.locked, fromObserver: activeFromObserver, sleepSucceeded: sleepSucceeded)
                }
                // Absorb refreshes that arrived during retry backoff before this attempt reads HealthKit.
                absorbPendingIntoRetry(
                    upload: &activeUpload, recentSleepOnly: &activeRecentSleepOnly,
                    fromObserver: &activeFromObserver, remainingKinds: &remainingKinds
                )
            }

            let asked: Bool
            do {
                try Task.checkCancellation()
                asked = try await hasAsked()
            } catch {
                if error is CancellationError {
                    return finishPass(.cancelled, fromObserver: activeFromObserver, sleepSucceeded: sleepSucceeded)
                }
                report(error)
                continue
            }
            guard asked else {
                return finishPass(.notAuthorized, fromObserver: activeFromObserver, sleepSucceeded: sleepSucceeded)
            }

            var failedKinds: [AppleHealthMeasurement.Kind] = []
            for kind in remainingKinds {
                do {
                    try await syncKind(kind, recentSleepOnly: activeRecentSleepOnly, upload: activeUpload)
                    if kind == .sleep {
                        sleepSucceeded = true
                        markSleepSucceeded(fromObserver: activeFromObserver)
                    }
                } catch {
                    if error is CancellationError {
                        return finishPass(.cancelled, fromObserver: activeFromObserver, sleepSucceeded: sleepSucceeded)
                    }
                    report(error)
                    failedKinds.append(kind)
                }
            }

            if failedKinds.isEmpty {
                if !activeRecentSleepOnly { lastFullSync = now() }
                retryAfter = nil
                return finishPass(.succeeded, fromObserver: activeFromObserver, sleepSucceeded: sleepSucceeded)
            }
            remainingKinds = failedKinds
        }

        retryAfter = now().advanced(by: failureBackoff)
        return finishPass(.failed, fromObserver: activeFromObserver, sleepSucceeded: sleepSucceeded)
    }

    private func syncKind(_ kind: AppleHealthMeasurement.Kind, recentSleepOnly: Bool, upload: Upload) async throws {
        try Task.checkCancellation()
        var cursor = syncedThrough(kind)
        let from =
            recentSleepOnly
            ? wallClock().addingTimeInterval(-Self.recentSleepWindow)
            : AppleHealthMeasurement.queryStartOf(syncedThrough: cursor)
        let measurements = try await read(kind, from)
        for chunk in AppleHealthMeasurement.chunksOf(measurements) {
            try Task.checkCancellation()
            try await upload(chunk)
            if !recentSleepOnly, let end = chunk.last?.endAt {
                let nextCursor = max(cursor ?? end, end)
                cursor = nextCursor
                setSyncedThrough(kind, nextCursor)
            }
        }
    }
}
