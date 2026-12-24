import Foundation

/// Coordinates Apple Health reads and uploads: cooldowns advance only on success, failed reads or uploads use
/// bounded retries and backoff without consuming the full or sleep cooldown, refreshes arriving mid-sync are
/// coalesced into a follow-up pass, and HealthKit sleep observer pings mark a pending refresh and try a single
/// bounded recent-sleep pass without waiting on unrelated full work or retries.
public actor AppleHealthSync {
    public typealias Upload = @Sendable ([AppleHealthMeasurement]) async throws -> Void
    public typealias Read = @Sendable (AppleHealthMeasurement.Kind, Date?) async throws -> [AppleHealthMeasurement]

    public static let fullCooldown: Duration = .seconds(3600)
    public static let sleepCooldown: Duration = .seconds(300)
    public static let observerCooldown: Duration = .seconds(15)
    public static let defaultObserverTimeout: Duration = .seconds(15)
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

    private enum ActiveSync {
        case regular
        case observer
    }

    private struct Pending {
        var upload: Upload
        var mode: Mode
    }

    private enum PassOutcome {
        case succeeded
        case failed
        case notAuthorized
        case locked
        case cancelled
    }

    private enum ObservedAttemptOutcome: Sendable {
        case succeeded
        case notAuthorized
    }

    private struct ObserverTimeoutError: Error {}

    private let isProtectedDataAvailable: @Sendable () async -> Bool
    private let hasAsked: @Sendable () async throws -> Bool
    private let read: Read
    private let syncedThrough: @Sendable (AppleHealthMeasurement.Kind) -> Date?
    private let setSyncedThrough: @Sendable (AppleHealthMeasurement.Kind, Date) -> Void
    private let report: @Sendable (any Error) -> Void
    private let now: @Sendable () -> ContinuousClock.Instant
    private let wallClock: @Sendable () -> Date
    private let sleep: @Sendable (Duration) async throws -> Void
    private let observerDeadline: @Sendable (Duration) async throws -> Void
    private let fullCooldown: Duration
    private let sleepCooldown: Duration
    private let observerCooldown: Duration
    private let observerTimeout: Duration
    private let retryDelays: [Duration]
    private let failureBackoff: Duration
    private let maxFollowUpPasses: Int

    private var activeSync: ActiveSync?
    private var pending: Pending?
    private var lastFullSync: ContinuousClock.Instant?
    private var lastSleepCheck: ContinuousClock.Instant?
    private var lastObservedSleepSync: ContinuousClock.Instant?
    private var observedSleepVersion: UInt64 = 0
    private var deliveredSleepVersion: UInt64 = 0
    private var retryAfter: ContinuousClock.Instant?
    private var observerWaiters: [UUID: CheckedContinuation<Void, Never>] = [:]

    private var hasPendingSleepObservation: Bool {
        observedSleepVersion > deliveredSleepVersion
    }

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
        observerDeadline: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        fullCooldown: Duration = AppleHealthSync.fullCooldown,
        sleepCooldown: Duration = AppleHealthSync.sleepCooldown,
        observerCooldown: Duration = AppleHealthSync.observerCooldown,
        observerTimeout: Duration = AppleHealthSync.defaultObserverTimeout,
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
        self.observerDeadline = observerDeadline
        self.fullCooldown = fullCooldown
        self.sleepCooldown = sleepCooldown
        self.observerCooldown = observerCooldown
        self.observerTimeout = observerTimeout
        self.retryDelays = retryDelays
        self.failureBackoff = failureBackoff
        self.maxFollowUpPasses = maxFollowUpPasses
    }

    /// Recheck recent sleep after unlock or foreground; runs a full sync until one has succeeded.
    public func refreshSleep(upload: @escaping Upload) async {
        await enqueueOrRun(mode: .refresh, upload: upload)
    }

    /// Event-driven sleep refresh from HealthKit's sleep observer: always records a pending sleep refresh and,
    /// when idle, unlocked, paired, and outside cooldown or failure backoff, attempts one bounded recent-sleep
    /// upload without waiting on unrelated full work or retry sleeps.
    public func sleepObserved(upload: Upload?) async {
        observedSleepVersion &+= 1
        guard let upload else { return }
        guard await isProtectedDataAvailable() else { return }
        if let activeSync {
            if activeSync == .regular {
                mergePending(mode: .recentSleep, upload: upload)
            }
            return
        }
        let current = now()
        if let retryAfter, current < retryAfter { return }
        if let lastObservedSleepSync, lastObservedSleepSync.duration(to: current) < observerCooldown { return }
        await runObservedSleepPass(upload: upload)
    }

    public func sync(recentSleepOnly: Bool = false, upload: @escaping Upload) async {
        await enqueueOrRun(mode: recentSleepOnly ? .recentSleep : .full, upload: upload)
    }

    private func resolveRecentSleepOnly(_ mode: Mode) -> Bool {
        switch mode {
        case .full: false
        case .recentSleep: true
        case .refresh: lastFullSync != nil
        }
    }

    private func mergePending(mode: Mode, upload: @escaping Upload) {
        if var existing = pending {
            existing.upload = upload
            existing.mode = existing.mode.merged(with: mode)
            pending = existing
        } else {
            pending = Pending(upload: upload, mode: mode)
        }
    }

    private func canStart(mode: Mode, recentSleepOnly: Bool) -> Bool {
        let current = now()
        if let retryAfter, current < retryAfter {
            return false
        }
        if mode == .refresh, hasPendingSleepObservation {
            return true
        }
        let previous = recentSleepOnly ? lastSleepCheck : lastFullSync
        let cooldown = recentSleepOnly ? sleepCooldown : fullCooldown
        if let previous, previous.duration(to: current) < cooldown {
            return false
        }
        return true
    }

    private func waitForObserverPass() async {
        guard activeSync == .observer else { return }
        let id = UUID()
        await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                if Task.isCancelled || activeSync != .observer {
                    continuation.resume()
                } else {
                    observerWaiters[id] = continuation
                }
            }
        } onCancel: {
            Task { await self.cancelObserverWaiter(id) }
        }
    }

    private func cancelObserverWaiter(_ id: UUID) {
        observerWaiters.removeValue(forKey: id)?.resume()
    }

    private func resumeObserverWaiters() {
        let waiters = observerWaiters
        observerWaiters.removeAll()
        for continuation in waiters.values { continuation.resume() }
    }

    private func enqueueOrRun(mode: Mode, upload: @escaping Upload) async {
        while true {
            while activeSync == .observer {
                await waitForObserverPass()
                if Task.isCancelled { return }
            }
            guard await isProtectedDataAvailable() else { return }
            if activeSync == .observer { continue }
            if activeSync == .regular {
                mergePending(mode: mode, upload: upload)
                return
            }
            break
        }
        let initialRecentSleepOnly = resolveRecentSleepOnly(mode)
        guard canStart(mode: mode, recentSleepOnly: initialRecentSleepOnly) else { return }
        activeSync = .regular
        defer {
            activeSync = nil
            pending = nil
        }
        await drainPasses(initialUpload: upload, initialRecentSleepOnly: initialRecentSleepOnly)
    }

    private func runObservedSleepPass(upload: @escaping Upload) async {
        activeSync = .observer
        defer {
            activeSync = nil
            resumeObserverWaiters()
        }
        let sleepVersionAtReadStart = observedSleepVersion
        let from = wallClock().addingTimeInterval(-Self.recentSleepWindow)
        let hasAsked = self.hasAsked
        let read = self.read
        let timeout = self.observerTimeout
        let deadline = self.observerDeadline

        do {
            let outcome = try await withThrowingTaskGroup(of: ObservedAttemptOutcome.self) { group in
                group.addTask {
                    try Task.checkCancellation()
                    guard try await hasAsked() else { return .notAuthorized }
                    let measurements = try await read(.sleep, from)
                    for chunk in AppleHealthMeasurement.chunksOf(measurements) {
                        try Task.checkCancellation()
                        try await upload(chunk)
                    }
                    return .succeeded
                }
                group.addTask {
                    try await deadline(timeout)
                    try Task.checkCancellation()
                    throw ObserverTimeoutError()
                }
                defer { group.cancelAll() }
                return try await group.next()
            }
            switch outcome {
            case .succeeded:
                let completedAt = now()
                deliveredSleepVersion = max(deliveredSleepVersion, sleepVersionAtReadStart)
                lastSleepCheck = completedAt
                lastObservedSleepSync = completedAt
                retryAfter = nil
            case .notAuthorized:
                deliveredSleepVersion = observedSleepVersion
            case nil:
                break
            }
        } catch is ObserverTimeoutError {
            if !Task.isCancelled, await isProtectedDataAvailable() {
                retryAfter = now().advanced(by: failureBackoff)
            }
        } catch {
            if Task.isCancelled || error is CancellationError { return }
            guard await isProtectedDataAvailable() else { return }
            report(error)
            retryAfter = now().advanced(by: failureBackoff)
        }
    }

    private func drainPasses(initialUpload: @escaping Upload, initialRecentSleepOnly: Bool) async {
        var currentUpload = initialUpload
        var currentRecentSleepOnly = initialRecentSleepOnly
        var followUps = 0
        var allowRetries = true

        while true {
            let outcome = await runPass(
                upload: currentUpload, recentSleepOnly: currentRecentSleepOnly, allowRetries: allowRetries)
            if outcome == .cancelled || outcome == .locked || outcome == .notAuthorized { return }
            guard let next = pending, followUps < maxFollowUpPasses else { return }
            pending = nil
            guard await isProtectedDataAvailable() else { return }
            followUps += 1
            currentUpload = next.upload
            currentRecentSleepOnly = resolveRecentSleepOnly(next.mode)
            allowRetries = outcome != .failed
        }
    }

    private func absorbPendingIntoRetry(
        upload: inout Upload, recentSleepOnly: inout Bool, remainingKinds: inout [AppleHealthMeasurement.Kind]
    ) {
        guard let next = pending else { return }
        pending = nil
        upload = next.upload
        if !resolveRecentSleepOnly(next.mode) {
            recentSleepOnly = false
            for kind in Self.allKinds where !remainingKinds.contains(kind) { remainingKinds.append(kind) }
        } else if !remainingKinds.contains(.sleep) {
            remainingKinds.insert(.sleep, at: 0)
        }
    }

    private func runPass(
        upload initialUpload: @escaping Upload, recentSleepOnly initialRecentSleepOnly: Bool, allowRetries: Bool
    ) async -> PassOutcome {
        var activeUpload = initialUpload
        var activeRecentSleepOnly = initialRecentSleepOnly
        var remainingKinds: [AppleHealthMeasurement.Kind] = activeRecentSleepOnly ? [.sleep] : Self.allKinds
        let maxAttempts = allowRetries ? retryDelays.count + 1 : 1

        for attempt in 0..<maxAttempts {
            if attempt > 0 {
                guard await isProtectedDataAvailable() else { return .locked }
                do { try await sleep(retryDelays[attempt - 1]) } catch { return .cancelled }
                guard await isProtectedDataAvailable() else { return .locked }
                // Absorb refreshes that arrived during retry backoff before this attempt reads HealthKit.
                absorbPendingIntoRetry(
                    upload: &activeUpload, recentSleepOnly: &activeRecentSleepOnly, remainingKinds: &remainingKinds)
            }

            let asked: Bool
            do {
                try Task.checkCancellation()
                asked = try await hasAsked()
            } catch {
                if Task.isCancelled || error is CancellationError { return .cancelled }
                report(error)
                continue
            }
            guard asked else {
                deliveredSleepVersion = observedSleepVersion
                return .notAuthorized
            }

            var failedKinds: [AppleHealthMeasurement.Kind] = []
            for kind in remainingKinds {
                do {
                    try await syncKind(kind, recentSleepOnly: activeRecentSleepOnly, upload: activeUpload)
                } catch {
                    if Task.isCancelled || error is CancellationError { return .cancelled }
                    report(error)
                    failedKinds.append(kind)
                }
            }

            if failedKinds.isEmpty {
                if !activeRecentSleepOnly { lastFullSync = now() }
                retryAfter = nil
                return .succeeded
            }
            remainingKinds = failedKinds
        }

        guard await isProtectedDataAvailable() else { return .locked }
        retryAfter = now().advanced(by: failureBackoff)
        return .failed
    }

    private func syncKind(_ kind: AppleHealthMeasurement.Kind, recentSleepOnly: Bool, upload: Upload) async throws {
        try Task.checkCancellation()
        let sleepVersionAtReadStart = kind == .sleep ? observedSleepVersion : 0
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
        if kind == .sleep {
            deliveredSleepVersion = max(deliveredSleepVersion, sleepVersionAtReadStart)
            lastSleepCheck = now()
        }
    }
}
