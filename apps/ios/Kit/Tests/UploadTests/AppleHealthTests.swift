import Foundation
import HealthKit
import ServerAPI
import Synchronization
import Testing

private let start = Date(timeIntervalSince1970: 1_700_000_000)

private func wire(_ measurement: AppleHealthMeasurement) throws -> [String: Any] {
    try #require(JSONSerialization.jsonObject(with: ServerClient.encode(measurement)) as? [String: Any])
}

@Test func appleHealthEncodesOnlyEachKindsFields() throws {
    let contents: [AppleHealthMeasurement.Content] = [
        .sleep(.rem), .workout(activity: "running", kcal: 123), .workout(activity: "yoga", kcal: nil),
    ]
    for content in contents {
        let measurement = AppleHealthMeasurement(id: "made-up", startAt: start, endAt: start, content: content)
        let encoded = try wire(measurement)
        #expect(encoded["id"] as? String == "made-up")
        #expect(encoded["kind"] as? String == measurement.kind.rawValue)
        #expect(encoded["startAt"] as? String == "2023-11-14T22:13:20.000Z")
        #expect(encoded["endAt"] as? String == encoded["startAt"] as? String)
        let fields = Set(encoded.keys).subtracting(["id", "kind", "startAt", "endAt"])
        switch content {
        case .sleep:
            #expect(fields == ["stage"])
            #expect(encoded["stage"] as? String == "rem")
        case .workout(let activity, let kcal):
            #expect(fields == (kcal == nil ? ["activity"] : ["activity", "kcal"]))
            #expect(encoded["activity"] as? String == activity)
            #expect(encoded["kcal"] as? Double == kcal)
        }
    }
}

@Test func appleHealthMapsSamplesAndResumesInBoundedChunks() throws {
    let sleep = HKCategorySample(
        type: HKCategoryType(.sleepAnalysis), value: HKCategoryValueSleepAnalysis.asleepDeep.rawValue,
        start: start, end: start.addingTimeInterval(60))
    let mapped = try #require(AppleHealthMeasurement(sleep))
    #expect(mapped.id == sleep.uuid.uuidString.lowercased())
    #expect(try wire(mapped)["stage"] as? String == "deep")
    for (type, unit, value) in [
        (HKQuantityType(.restingHeartRate), HKUnit.count().unitDivided(by: .minute()), 60.0),
        (HKQuantityType(.heartRateVariabilitySDNN), HKUnit.secondUnit(with: .milli), 35.0),
        (HKQuantityType(.bodyMass), HKUnit.gramUnit(with: .kilo), 65.0),
    ] {
        let sample = HKQuantitySample(
            type: type, quantity: HKQuantity(unit: unit, doubleValue: value), start: start, end: start)
        #expect(AppleHealthMeasurement(sample) == nil)
    }
    #expect(AppleHealthMeasurement.activityOf(.traditionalStrengthTraining) == "strength_training")
    #expect(AppleHealthMeasurement.activityOf(.highIntensityIntervalTraining) == "hiit")
    #expect(AppleHealthMeasurement.activityOf(.other) == "other")
    #expect(AppleHealthMeasurement.queryStartOf(syncedThrough: nil) == nil)
    let measurements = (0..<2001).reversed().map {
        AppleHealthMeasurement(
            id: "sleep-\($0)", startAt: start.addingTimeInterval(Double($0) * 3600),
            endAt: start.addingTimeInterval(Double($0 + 1) * 3600), content: .sleep(.asleep))
    }
    let chunks = AppleHealthMeasurement.chunksOf(measurements)
    #expect(chunks.map(\.count) == [1000, 1000, 1])
    #expect(chunks[0][0].id == "sleep-0")
    let acknowledged = try #require(chunks[0].last?.endAt)
    let queryStart = AppleHealthMeasurement.queryStartOf(syncedThrough: acknowledged)
    #expect(queryStart == acknowledged.addingTimeInterval(-604800))
    #expect(chunks[1][0].endAt > acknowledged)
    #expect(AppleHealthMeasurement.chunksOf([]).isEmpty)
}

private enum SyncTestError: Error {
    case readFailed
    case uploadFailed
}

private final class SyncHarness: Sendable {
    private struct State {
        let origin = ContinuousClock.Instant.now
        var elapsed: Duration = .zero
        var cursors: [AppleHealthMeasurement.Kind: Date] = [:]
        var failSleepReadsRemaining: Int
        var failSleepUploadsRemaining: Int
        var readCalls: [(AppleHealthMeasurement.Kind, Date?)] = []
        var uploadedIDs: [[String]] = []
        var sleepDelays: [Duration] = []
        var reportedCount = 0
    }

    private let state: Mutex<State>

    init(failSleepReads: Int = 0, failSleepUploads: Int = 0) {
        self.state = Mutex(
            State(failSleepReadsRemaining: failSleepReads, failSleepUploadsRemaining: failSleepUploads))
    }

    func now() -> ContinuousClock.Instant {
        state.withLock { $0.origin.advanced(by: $0.elapsed) }
    }

    func advance(by duration: Duration) {
        state.withLock { $0.elapsed += duration }
    }

    func recordRead(_ kind: AppleHealthMeasurement.Kind, from: Date?) -> Int {
        state.withLock { state in
            state.readCalls.append((kind, from))
            return state.readCalls.count
        }
    }

    func consumeReadFailure(for kind: AppleHealthMeasurement.Kind) -> Bool {
        state.withLock { state in
            if kind == .sleep, state.failSleepReadsRemaining > 0 {
                state.failSleepReadsRemaining -= 1
                return true
            }
            return false
        }
    }

    func consumeUploadFailure(for kind: AppleHealthMeasurement.Kind?) -> Bool {
        state.withLock { state in
            if kind == .sleep, state.failSleepUploadsRemaining > 0 {
                state.failSleepUploadsRemaining -= 1
                return true
            }
            return false
        }
    }

    func recordUpload(_ chunk: [AppleHealthMeasurement]) -> Int {
        state.withLock { state in
            state.uploadedIDs.append(chunk.map(\.id))
            return state.uploadedIDs.count
        }
    }

    func recordSleep(_ delay: Duration) {
        state.withLock { $0.sleepDelays.append(delay) }
    }

    func recordError() {
        state.withLock { $0.reportedCount += 1 }
    }

    func cursor(for kind: AppleHealthMeasurement.Kind) -> Date? {
        state.withLock { $0.cursors[kind] }
    }

    func setCursor(_ date: Date, for kind: AppleHealthMeasurement.Kind) {
        state.withLock { $0.cursors[kind] = date }
    }

    func snapshot() -> (
        reads: [(AppleHealthMeasurement.Kind, Date?)], uploads: [[String]], sleeps: [Duration], errors: Int
    ) {
        state.withLock { ($0.readCalls, $0.uploadedIDs, $0.sleepDelays, $0.reportedCount) }
    }
}

private func sampleSleep(_ id: String, offsetHours: Double = 0) -> AppleHealthMeasurement {
    AppleHealthMeasurement(
        id: id,
        startAt: start.addingTimeInterval(offsetHours * 3600),
        endAt: start.addingTimeInterval((offsetHours + 1) * 3600),
        content: .sleep(.core)
    )
}

private func sampleWorkout(_ id: String) -> AppleHealthMeasurement {
    AppleHealthMeasurement(
        id: id,
        startAt: start.addingTimeInterval(7200),
        endAt: start.addingTimeInterval(10800),
        content: .workout(activity: "walking", kcal: 120)
    )
}

@Test func appleHealthSyncFailedReadAndUploadDoNotConsumeCooldownAndUseBoundedRetries() async {
    let harness = SyncHarness(failSleepReads: 3, failSleepUploads: 3)

    let coordinator = AppleHealthSync(
        isProtectedDataAvailable: { true },
        hasAsked: { true },
        read: { kind, from in
            _ = harness.recordRead(kind, from: from)
            if harness.consumeReadFailure(for: kind) { throw SyncTestError.readFailed }
            return kind == .sleep ? [sampleSleep("sleep-1")] : [sampleWorkout("walk-1")]
        },
        syncedThrough: { harness.cursor(for: $0) },
        setSyncedThrough: { harness.setCursor($1, for: $0) },
        report: { _ in harness.recordError() },
        now: { harness.now() },
        wallClock: { start.addingTimeInterval(86_400) },
        sleep: { harness.recordSleep($0) },
        retryDelays: [.seconds(5), .seconds(15)],
        failureBackoff: .seconds(60)
    )

    let upload: AppleHealthSync.Upload = { chunk in
        if harness.consumeUploadFailure(for: chunk.first?.kind) { throw SyncTestError.uploadFailed }
        _ = harness.recordUpload(chunk)
    }

    // 1. Persistent read failure on sleep exhausts bounded retries (3 attempts), succeeds workout once,
    // and does NOT consume the 1-hour full cooldown or 5-minute sleep cooldown.
    await coordinator.sync(upload: upload)
    let afterReadFail = harness.snapshot()
    #expect(afterReadFail.reads.filter { $0.0 == .sleep }.count == 3)
    #expect(afterReadFail.reads.filter { $0.0 == .workout }.count == 1)
    #expect(afterReadFail.sleeps == [.seconds(5), .seconds(15)])
    #expect(afterReadFail.uploads == [["walk-1"]])
    #expect(harness.cursor(for: .sleep) == nil)
    #expect(harness.cursor(for: .workout) != nil)

    // Within failure backoff (30s < 60s), immediate trigger is gated so a dead store isn't hammered.
    harness.advance(by: .seconds(30))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.filter { $0.0 == .sleep }.count == 3)

    // 2. At 60s (well under 300s sleep cooldown and 3600s full cooldown), refreshSleep retries a FULL sync
    // because no full sync succeeded yet, and now hits 3 bounded upload failures on sleep.
    harness.advance(by: .seconds(30))
    await coordinator.refreshSleep(upload: upload)
    let afterUploadFail = harness.snapshot()
    #expect(afterUploadFail.reads.filter { $0.0 == .sleep }.count == 6)
    #expect(harness.cursor(for: .sleep) == nil)

    // 3. Another 60s later (120s total, still well under 300s/3600s), retry succeeds and advances cursors.
    harness.advance(by: .seconds(60))
    await coordinator.refreshSleep(upload: upload)
    let afterSuccess = harness.snapshot()
    #expect(afterSuccess.uploads.contains(["sleep-1"]))
    #expect(harness.cursor(for: .sleep) != nil)

    // 4. Now that a full sync succeeded, normal 300s sleep cooldown holds.
    let readsAfterSuccess = afterSuccess.reads.count
    harness.advance(by: .seconds(120))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.count == readsAfterSuccess)

    // 5. After 300s, refreshSleep runs only recent sleep (not workouts).
    harness.advance(by: .seconds(180))
    await coordinator.refreshSleep(upload: upload)
    let finalReads = harness.snapshot().reads.dropFirst(readsAfterSuccess)
    #expect(finalReads.map(\.0) == [.sleep])
}

@Test func appleHealthSyncCoalescesForegroundAndUnlockRefreshDuringInFlightSync() async {
    let harness = SyncHarness()
    let started = AsyncStream<Void>.makeStream()
    let release = AsyncStream<Void>.makeStream()

    let coordinator = AppleHealthSync(
        isProtectedDataAvailable: { true },
        hasAsked: { true },
        read: { kind, from in
            let count = harness.recordRead(kind, from: from)
            if count == 1 {
                started.continuation.yield()
                for await _ in release.stream { break }
            }
            return kind == .sleep ? [sampleSleep("sleep-\(count)")] : []
        },
        syncedThrough: { harness.cursor(for: $0) },
        setSyncedThrough: { harness.setCursor($1, for: $0) },
        report: { _ in harness.recordError() },
        now: { harness.now() },
        wallClock: { start.addingTimeInterval(86_400) },
        sleep: { harness.recordSleep($0) },
        retryDelays: [.seconds(5)],
        failureBackoff: .seconds(60)
    )

    let upload: AppleHealthSync.Upload = { chunk in
        _ = harness.recordUpload(chunk)
    }

    let inFlight = Task {
        await coordinator.sync(upload: upload)
    }
    for await _ in started.stream { break }

    // Two refreshes arrive while the initial sync is in-flight (e.g. unlock + foreground).
    await coordinator.refreshSleep(upload: upload)
    await coordinator.refreshSleep(upload: upload)

    release.continuation.yield()
    release.continuation.finish()
    await inFlight.value

    // Initial full sync ran sleep + workout, then the two mid-flight refreshes coalesced into ONE
    // follow-up recent-sleep pass even though the initial pass had just stamped lastSleepCheck.
    let snap = harness.snapshot()
    #expect(snap.reads.map(\.0) == [.sleep, .workout, .sleep])
    #expect(snap.uploads == [["sleep-1"], ["sleep-3"]])
}

@Test func appleHealthSyncRecoversFromTransientFailureAndStopsRetryingWhenLocked() async {
    let harness = SyncHarness(failSleepReads: 1)
    let protectedBox = Mutex(true)

    let coordinator = AppleHealthSync(
        isProtectedDataAvailable: { protectedBox.withLock { $0 } },
        hasAsked: { true },
        read: { kind, from in
            _ = harness.recordRead(kind, from: from)
            if harness.consumeReadFailure(for: kind) { throw SyncTestError.readFailed }
            return kind == .sleep ? [sampleSleep("sleep-ok")] : [sampleWorkout("walk-ok")]
        },
        syncedThrough: { harness.cursor(for: $0) },
        setSyncedThrough: { harness.setCursor($1, for: $0) },
        report: { _ in harness.recordError() },
        now: { harness.now() },
        wallClock: { start.addingTimeInterval(86_400) },
        sleep: { harness.recordSleep($0) },
        retryDelays: [.seconds(5), .seconds(15)],
        failureBackoff: .seconds(60)
    )

    let upload: AppleHealthSync.Upload = { chunk in
        _ = harness.recordUpload(chunk)
    }

    // Single transient read failure recovers on retry #1 without re-uploading workout.
    await coordinator.sync(upload: upload)
    let recovered = harness.snapshot()
    #expect(recovered.reads.filter { $0.0 == .sleep }.count == 2)
    #expect(recovered.reads.filter { $0.0 == .workout }.count == 1)
    #expect(recovered.sleeps == [.seconds(5)])
    #expect(recovered.uploads == [["walk-ok"], ["sleep-ok"]])

    // If the phone locks during retry backoff on a subsequent sleep refresh, retries stop immediately
    // without locking out the next unlock refresh behind failureBackoff.
    let lockedHarness = SyncHarness(failSleepReads: 1)
    let lockedCoordinator = AppleHealthSync(
        isProtectedDataAvailable: { protectedBox.withLock { $0 } },
        hasAsked: { true },
        read: { kind, from in
            _ = lockedHarness.recordRead(kind, from: from)
            if lockedHarness.consumeReadFailure(for: kind) {
                protectedBox.withLock { $0 = false }
                throw SyncTestError.readFailed
            }
            return kind == .sleep ? [sampleSleep("sleep-after-unlock")] : []
        },
        syncedThrough: { lockedHarness.cursor(for: $0) },
        setSyncedThrough: { lockedHarness.setCursor($1, for: $0) },
        report: { _ in lockedHarness.recordError() },
        now: { lockedHarness.now() },
        wallClock: { start.addingTimeInterval(86_400) },
        sleep: { lockedHarness.recordSleep($0) },
        retryDelays: [.seconds(5), .seconds(15)],
        failureBackoff: .seconds(60)
    )

    let lockedUpload: AppleHealthSync.Upload = { chunk in
        _ = lockedHarness.recordUpload(chunk)
    }

    await lockedCoordinator.sync(upload: lockedUpload)
    #expect(lockedHarness.snapshot().sleeps.isEmpty)
    #expect(lockedHarness.snapshot().reads.filter { $0.0 == .sleep }.count == 1)

    // Unlocking immediately runs without waiting failureBackoff.
    protectedBox.withLock { $0 = true }
    await lockedCoordinator.refreshSleep(upload: lockedUpload)
    #expect(lockedHarness.snapshot().uploads == [["sleep-after-unlock"]])
}

@Test func appleHealthSyncObserverBypassesSleepCooldownAndDefersThrottledBurstToUnlock() async {
    let harness = SyncHarness()
    let coordinator = AppleHealthSync(
        isProtectedDataAvailable: { true },
        hasAsked: { true },
        read: { kind, from in
            let count = harness.recordRead(kind, from: from)
            return kind == .sleep ? [sampleSleep("sleep-\(count)")] : [sampleWorkout("walk-\(count)")]
        },
        syncedThrough: { harness.cursor(for: $0) },
        setSyncedThrough: { harness.setCursor($1, for: $0) },
        report: { _ in harness.recordError() },
        now: { harness.now() },
        wallClock: { start.addingTimeInterval(86_400) },
        sleep: { harness.recordSleep($0) },
        observerCooldown: .seconds(15)
    )
    let upload: AppleHealthSync.Upload = { chunk in _ = harness.recordUpload(chunk) }

    // Initial full sync succeeds and stamps both lastFullSync and lastSleepCheck.
    await coordinator.sync(upload: upload)
    let afterInitial = harness.snapshot().reads.count
    #expect(afterInitial == 2)

    // 60s later (well under 300s sleepCooldown), HealthKit observer fires for new sleep samples:
    // reads ONLY sleep and uploads immediately instead of waiting for the 5m cooldown or 1h timer.
    harness.advance(by: .seconds(60))
    await coordinator.sleepObserved(upload: upload)
    let afterFirstObserver = harness.snapshot()
    #expect(afterFirstObserver.reads.dropFirst(afterInitial).map(\.0) == [.sleep])
    #expect(afterFirstObserver.uploads.last == ["sleep-3"])

    // 5s later (< 15s observerCooldown), a rapid second observer ping is throttled without reading,
    // and marks a deferred observation so the next unlock/foreground refresh catches up immediately.
    harness.advance(by: .seconds(5))
    await coordinator.sleepObserved(upload: upload)
    #expect(harness.snapshot().reads.count == afterFirstObserver.reads.count)

    // 5s after that (still well under 300s sleepCooldown), unlock/foreground refreshSleep bypasses
    // sleepCooldown once to catch the deferred observation.
    harness.advance(by: .seconds(5))
    await coordinator.refreshSleep(upload: upload)
    let afterDeferredRefresh = harness.snapshot()
    #expect(afterDeferredRefresh.reads.count == afterFirstObserver.reads.count + 1)
    #expect(afterDeferredRefresh.reads.last?.0 == .sleep)

    // Once caught up, a subsequent refreshSleep within 300s is again gated by sleepCooldown.
    harness.advance(by: .seconds(5))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.count == afterDeferredRefresh.reads.count)

    // Once observerCooldown (15s since the last observer sync at t=60s) has elapsed, observer fires again.
    harness.advance(by: .seconds(10))
    await coordinator.sleepObserved(upload: upload)
    #expect(harness.snapshot().reads.count == afterDeferredRefresh.reads.count + 1)
    #expect(harness.snapshot().reads.last?.0 == .sleep)
}

@Test func appleHealthSyncObserverWhileLockedOrUnpairedDefersToUnlockWithoutReading() async {
    let harness = SyncHarness()
    let protectedBox = Mutex(true)
    let coordinator = AppleHealthSync(
        isProtectedDataAvailable: { protectedBox.withLock { $0 } },
        hasAsked: { true },
        read: { kind, from in
            let count = harness.recordRead(kind, from: from)
            return kind == .sleep ? [sampleSleep("sleep-\(count)")] : [sampleWorkout("walk-\(count)")]
        },
        syncedThrough: { harness.cursor(for: $0) },
        setSyncedThrough: { harness.setCursor($1, for: $0) },
        report: { _ in harness.recordError() },
        now: { harness.now() },
        wallClock: { start.addingTimeInterval(86_400) },
        sleep: { harness.recordSleep($0) }
    )
    let upload: AppleHealthSync.Upload = { chunk in _ = harness.recordUpload(chunk) }

    await coordinator.sync(upload: upload)
    let baselineReads = harness.snapshot().reads.count

    // Phone locks; observer fires while protected data is unavailable.
    protectedBox.withLock { $0 = false }
    harness.advance(by: .seconds(30))
    await coordinator.sleepObserved(upload: upload)
    #expect(harness.snapshot().reads.count == baselineReads)

    // Phone unlocks 10s later (40s < 300s sleepCooldown); unlock refreshSleep catches the deferred sleep.
    protectedBox.withLock { $0 = true }
    harness.advance(by: .seconds(10))
    await coordinator.refreshSleep(upload: upload)
    let afterUnlock = harness.snapshot()
    #expect(afterUnlock.reads.dropFirst(baselineReads).map(\.0) == [.sleep])
    #expect(afterUnlock.uploads.last == ["sleep-3"])

    // Unpaired / missing client observer ping also reads nothing and defers cleanly.
    harness.advance(by: .seconds(20))
    await coordinator.sleepObserved(upload: nil)
    #expect(harness.snapshot().reads.count == afterUnlock.reads.count)

    harness.advance(by: .seconds(5))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.count == afterUnlock.reads.count + 1)
}

@Test func appleHealthSyncObserverWaitsForInFlightSyncAndCoalescedFollowUpBeforeCompleting() async {
    let harness = SyncHarness()
    let started = AsyncStream<Void>.makeStream()
    let release = AsyncStream<Void>.makeStream()

    let coordinator = AppleHealthSync(
        isProtectedDataAvailable: { true },
        hasAsked: { true },
        read: { kind, from in
            let count = harness.recordRead(kind, from: from)
            if count == 1 {
                started.continuation.yield()
                for await _ in release.stream { break }
            }
            return kind == .sleep ? [sampleSleep("sleep-\(count)")] : []
        },
        syncedThrough: { harness.cursor(for: $0) },
        setSyncedThrough: { harness.setCursor($1, for: $0) },
        report: { _ in harness.recordError() },
        now: { harness.now() },
        wallClock: { start.addingTimeInterval(86_400) },
        sleep: { harness.recordSleep($0) }
    )
    let upload: AppleHealthSync.Upload = { chunk in _ = harness.recordUpload(chunk) }

    let inFlight = Task { await coordinator.sync(upload: upload) }
    for await _ in started.stream { break }

    let completedFlag = Mutex(false)
    let observer1 = Task {
        await coordinator.sleepObserved(upload: upload)
        completedFlag.withLock { $0 = true }
    }
    let observer2 = Task {
        await coordinator.sleepObserved(upload: upload)
    }
    // Cancelling a waiting observer returns promptly without hanging or breaking the active sync.
    let cancelledObserver = Task {
        await coordinator.sleepObserved(upload: upload)
    }

    await Task.yield()
    await Task.yield()
    #expect(!completedFlag.withLock { $0 })
    cancelledObserver.cancel()
    await cancelledObserver.value
    #expect(!completedFlag.withLock { $0 })

    release.continuation.yield()
    release.continuation.finish()
    await inFlight.value
    await observer1.value
    await observer2.value

    #expect(completedFlag.withLock { $0 })
    let snap = harness.snapshot()
    #expect(snap.reads.map(\.0) == [.sleep, .workout, .sleep])
    #expect(snap.uploads == [["sleep-1"], ["sleep-3"]])
}

@Test func appleHealthSyncObserverRespectsAuthorizationAndFailureBackoff() async {
    let unauthHarness = SyncHarness()
    let unauthCoordinator = AppleHealthSync(
        isProtectedDataAvailable: { true },
        hasAsked: { false },
        read: { kind, from in
            _ = unauthHarness.recordRead(kind, from: from)
            return [sampleSleep("sleep-unauth")]
        },
        syncedThrough: { unauthHarness.cursor(for: $0) },
        setSyncedThrough: { unauthHarness.setCursor($1, for: $0) },
        report: { _ in unauthHarness.recordError() },
        now: { unauthHarness.now() },
        wallClock: { start.addingTimeInterval(86_400) },
        sleep: { unauthHarness.recordSleep($0) }
    )
    let unauthUpload: AppleHealthSync.Upload = { chunk in _ = unauthHarness.recordUpload(chunk) }
    await unauthCoordinator.sleepObserved(upload: unauthUpload)
    #expect(unauthHarness.snapshot().reads.isEmpty)
    #expect(unauthHarness.snapshot().uploads.isEmpty)

    let failHarness = SyncHarness(failSleepReads: 2)
    let failCoordinator = AppleHealthSync(
        isProtectedDataAvailable: { true },
        hasAsked: { true },
        read: { kind, from in
            let count = failHarness.recordRead(kind, from: from)
            if failHarness.consumeReadFailure(for: kind) { throw SyncTestError.readFailed }
            return kind == .sleep ? [sampleSleep("sleep-\(count)")] : [sampleWorkout("walk-\(count)")]
        },
        syncedThrough: { failHarness.cursor(for: $0) },
        setSyncedThrough: { failHarness.setCursor($1, for: $0) },
        report: { _ in failHarness.recordError() },
        now: { failHarness.now() },
        wallClock: { start.addingTimeInterval(86_400) },
        sleep: { failHarness.recordSleep($0) },
        retryDelays: [.seconds(5)],
        failureBackoff: .seconds(60)
    )
    let failUpload: AppleHealthSync.Upload = { chunk in _ = failHarness.recordUpload(chunk) }

    await failCoordinator.sleepObserved(upload: failUpload)
    let afterFail = failHarness.snapshot().reads.count
    #expect(afterFail == 2)

    // Within 60s failure backoff, another observer ping does not read.
    failHarness.advance(by: .seconds(20))
    await failCoordinator.sleepObserved(upload: failUpload)
    #expect(failHarness.snapshot().reads.count == afterFail)

    // After 60s failure backoff clears, refreshSleep succeeds and uploads sleep.
    failHarness.advance(by: .seconds(40))
    await failCoordinator.refreshSleep(upload: failUpload)
    #expect(failHarness.snapshot().uploads.contains(["sleep-3"]))
}

@Test func appleHealthSyncObserverBurstCapPreservesTrailingObservationForUnlock() async {
    let burstHarness = SyncHarness()
    let burstPass1 = AsyncStream<Void>.makeStream()
    let burstRelease1 = AsyncStream<Void>.makeStream()
    let burstPass2 = AsyncStream<Void>.makeStream()
    let burstRelease2 = AsyncStream<Void>.makeStream()

    let burstCoordinator = AppleHealthSync(
        isProtectedDataAvailable: { true },
        hasAsked: { true },
        read: { kind, from in
            let count = burstHarness.recordRead(kind, from: from)
            if count == 3 {
                burstPass1.continuation.yield()
                for await _ in burstRelease1.stream { break }
            } else if count == 4 {
                burstPass2.continuation.yield()
                for await _ in burstRelease2.stream { break }
            }
            return kind == .sleep ? [sampleSleep("burst-\(count)")] : [sampleWorkout("walk-\(count)")]
        },
        syncedThrough: { burstHarness.cursor(for: $0) },
        setSyncedThrough: { burstHarness.setCursor($1, for: $0) },
        report: { _ in burstHarness.recordError() },
        now: { burstHarness.now() },
        wallClock: { start.addingTimeInterval(86_400) },
        sleep: { burstHarness.recordSleep($0) },
        maxFollowUpPasses: 1
    )
    let burstUpload: AppleHealthSync.Upload = { chunk in _ = burstHarness.recordUpload(chunk) }

    // Seed lastFullSync + lastSleepCheck so the final refreshSleep proves deferred bypass of 300s sleepCooldown.
    await burstCoordinator.sync(upload: burstUpload)
    #expect(burstHarness.snapshot().reads.count == 2)
    burstHarness.advance(by: .seconds(60))

    let first = Task { await burstCoordinator.sleepObserved(upload: burstUpload) }
    for await _ in burstPass1.stream { break }

    let second = Task { await burstCoordinator.sleepObserved(upload: burstUpload) }
    await Task.yield()
    burstRelease1.continuation.yield()
    burstRelease1.continuation.finish()

    for await _ in burstPass2.stream { break }
    let third = Task { await burstCoordinator.sleepObserved(upload: burstUpload) }
    await Task.yield()
    burstRelease2.continuation.yield()
    burstRelease2.continuation.finish()

    await first.value
    await second.value
    await third.value
    #expect(burstHarness.snapshot().reads.count == 4)

    burstHarness.advance(by: .seconds(5))
    await burstCoordinator.refreshSleep(upload: burstUpload)
    #expect(burstHarness.snapshot().reads.count == 5)
    #expect(burstHarness.snapshot().reads.last?.0 == .sleep)
}
