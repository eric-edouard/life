import Foundation

/// Coordinates Apple Health reads and uploads: cooldowns advance only on success, failed reads or uploads use
/// bounded retries and backoff without consuming the full or sleep cooldown, and refreshes arriving mid-sync are
/// coalesced into a follow-up pass instead of dropped.
public actor AppleHealthSync {
    public typealias Upload = @Sendable ([AppleHealthMeasurement]) async throws -> Void
    public typealias Read = @Sendable (AppleHealthMeasurement.Kind, Date?) async throws -> [AppleHealthMeasurement]

    public static let fullCooldown: Duration = .seconds(3600)
    public static let sleepCooldown: Duration = .seconds(300)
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
    private let retryDelays: [Duration]
    private let failureBackoff: Duration
    private let maxFollowUpPasses: Int

    private var isSyncing = false
    private var pending: Pending?
    private var lastFullSync: ContinuousClock.Instant?
    private var lastSleepCheck: ContinuousClock.Instant?
    private var retryAfter: ContinuousClock.Instant?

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
        self.retryDelays = retryDelays
        self.failureBackoff = failureBackoff
        self.maxFollowUpPasses = maxFollowUpPasses
    }

    /// Recheck recent sleep after unlock or foreground; runs a full sync until one has succeeded.
    public func refreshSleep(upload: @escaping Upload) async {
        await enqueueOrRun(mode: .refresh, upload: upload)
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

    private func enqueueOrRun(mode: Mode, upload: @escaping Upload) async {
        guard await isProtectedDataAvailable() else { return }
        if isSyncing {
            if var existing = pending {
                existing.upload = upload
                existing.mode = existing.mode.merged(with: mode)
                pending = existing
            } else {
                pending = Pending(upload: upload, mode: mode)
            }
            return
        }

        let initialRecentSleepOnly = resolveRecentSleepOnly(mode)
        let current = now()
        if let retryAfter, current < retryAfter {
            return
        }
        let previous = initialRecentSleepOnly ? lastSleepCheck : lastFullSync
        let cooldown = initialRecentSleepOnly ? sleepCooldown : fullCooldown
        if let previous, previous.duration(to: current) < cooldown {
            return
        }

        isSyncing = true
        defer {
            isSyncing = false
            pending = nil
        }

        var currentUpload = upload
        var currentRecentSleepOnly = initialRecentSleepOnly
        var followUps = 0
        var allowRetries = true

        while true {
            let outcome = await runPass(
                upload: currentUpload,
                recentSleepOnly: currentRecentSleepOnly,
                allowRetries: allowRetries
            )
            if outcome == .cancelled {
                return
            }
            guard let next = pending, followUps < maxFollowUpPasses else {
                return
            }
            pending = nil
            guard await isProtectedDataAvailable() else {
                return
            }
            followUps += 1
            currentUpload = next.upload
            currentRecentSleepOnly = resolveRecentSleepOnly(next.mode)
            allowRetries = outcome != .failed
        }
    }

    private func runPass(
        upload initialUpload: @escaping Upload,
        recentSleepOnly initialRecentSleepOnly: Bool,
        allowRetries: Bool
    ) async -> PassOutcome {
        var activeUpload = initialUpload
        var activeRecentSleepOnly = initialRecentSleepOnly
        var remainingKinds: [AppleHealthMeasurement.Kind] = activeRecentSleepOnly ? [.sleep] : Self.allKinds
        let maxAttempts = allowRetries ? retryDelays.count + 1 : 1

        for attempt in 0..<maxAttempts {
            if attempt > 0 {
                guard await isProtectedDataAvailable() else { return .locked }
                do {
                    try await sleep(retryDelays[attempt - 1])
                } catch {
                    return .cancelled
                }
                guard await isProtectedDataAvailable() else { return .locked }
                // Absorb refreshes that arrived during retry backoff before this attempt reads HealthKit.
                if let next = pending {
                    pending = nil
                    activeUpload = next.upload
                    let nextRecentSleepOnly = resolveRecentSleepOnly(next.mode)
                    if !nextRecentSleepOnly {
                        activeRecentSleepOnly = false
                        for kind in Self.allKinds where !remainingKinds.contains(kind) {
                            remainingKinds.append(kind)
                        }
                    } else if !remainingKinds.contains(.sleep) {
                        remainingKinds.insert(.sleep, at: 0)
                    }
                }
            }

            let asked: Bool
            do {
                try Task.checkCancellation()
                asked = try await hasAsked()
            } catch {
                if error is CancellationError { return .cancelled }
                report(error)
                continue
            }
            guard asked else { return .notAuthorized }

            var failedKinds: [AppleHealthMeasurement.Kind] = []
            for kind in remainingKinds {
                do {
                    try Task.checkCancellation()
                    var cursor = syncedThrough(kind)
                    let from =
                        activeRecentSleepOnly
                        ? wallClock().addingTimeInterval(-Self.recentSleepWindow)
                        : AppleHealthMeasurement.queryStartOf(syncedThrough: cursor)
                    let measurements = try await read(kind, from)
                    for chunk in AppleHealthMeasurement.chunksOf(measurements) {
                        try Task.checkCancellation()
                        try await activeUpload(chunk)
                        if !activeRecentSleepOnly, let end = chunk.last?.endAt {
                            let nextCursor = max(cursor ?? end, end)
                            cursor = nextCursor
                            setSyncedThrough(kind, nextCursor)
                        }
                    }
                    if kind == .sleep {
                        lastSleepCheck = now()
                    }
                } catch {
                    if error is CancellationError { return .cancelled }
                    report(error)
                    failedKinds.append(kind)
                }
            }

            if failedKinds.isEmpty {
                if !activeRecentSleepOnly {
                    lastFullSync = now()
                }
                retryAfter = nil
                return .succeeded
            }
            remainingKinds = failedKinds
        }

        retryAfter = now().advanced(by: failureBackoff)
        return .failed
    }
}
