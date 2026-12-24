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

private struct Signal: Sendable {
    private let stream: AsyncStream<Void>
    private let continuation: AsyncStream<Void>.Continuation

    init() {
        let (stream, continuation) = AsyncStream<Void>.makeStream()
        self.stream = stream
        self.continuation = continuation
    }

    func send() { continuation.yield() }
    func finish() { continuation.finish() }
    func wait() async {
        for await _ in stream { break }
    }
}

private func waitUntilCancelled() async throws {
    let state = Mutex<(cancelled: Bool, continuation: CheckedContinuation<Void, any Error>?)>((false, nil))
    try await withTaskCancellationHandler {
        try await withCheckedThrowingContinuation { continuation in
            let alreadyCancelled = state.withLock { box -> Bool in
                if box.cancelled { return true }
                box.continuation = continuation
                return false
            }
            if alreadyCancelled { continuation.resume(throwing: CancellationError()) }
        }
    } onCancel: {
        state.withLock { box -> CheckedContinuation<Void, any Error>? in
            box.cancelled = true
            let continuation = box.continuation
            box.continuation = nil
            return continuation
        }?.resume(throwing: CancellationError())
    }
}

private final class SyncHarness: Sendable {
    private struct State {
        let origin = ContinuousClock.Instant.now
        var elapsed: Duration = .zero
        var cursors: [AppleHealthMeasurement.Kind: Date] = [:]
        var failSleepReadsRemaining: Int
        var failWorkoutReadsRemaining: Int
        var failSleepUploadsRemaining: Int
        var readCalls: [(AppleHealthMeasurement.Kind, Date?)] = []
        var uploadedIDs: [[String]] = []
        var sleepDelays: [Duration] = []
        var reportedCount = 0
    }

    private let state: Mutex<State>

    init(failSleepReads: Int = 0, failWorkoutReads: Int = 0, failSleepUploads: Int = 0) {
        self.state = Mutex(
            State(
                failSleepReadsRemaining: failSleepReads,
                failWorkoutReadsRemaining: failWorkoutReads,
                failSleepUploadsRemaining: failSleepUploads))
    }

    func now() -> ContinuousClock.Instant { state.withLock { $0.origin.advanced(by: $0.elapsed) } }
    func advance(by duration: Duration) { state.withLock { $0.elapsed += duration } }

    func setReadFailures(sleep: Int = 0, workout: Int = 0) {
        state.withLock {
            $0.failSleepReadsRemaining = sleep
            $0.failWorkoutReadsRemaining = workout
        }
    }

    func recordRead(_ kind: AppleHealthMeasurement.Kind, from: Date?) -> Int {
        state.withLock {
            $0.readCalls.append((kind, from))
            return $0.readCalls.count
        }
    }

    func consumeReadFailure(for kind: AppleHealthMeasurement.Kind) -> Bool {
        state.withLock {
            switch kind {
            case .sleep where $0.failSleepReadsRemaining > 0:
                $0.failSleepReadsRemaining -= 1
                return true
            case .workout where $0.failWorkoutReadsRemaining > 0:
                $0.failWorkoutReadsRemaining -= 1
                return true
            default:
                return false
            }
        }
    }

    func consumeUploadFailure(for kind: AppleHealthMeasurement.Kind?) -> Bool {
        state.withLock {
            if kind == .sleep, $0.failSleepUploadsRemaining > 0 {
                $0.failSleepUploadsRemaining -= 1
                return true
            }
            return false
        }
    }

    func recordUpload(_ chunk: [AppleHealthMeasurement]) -> Int {
        state.withLock {
            $0.uploadedIDs.append(chunk.map(\.id))
            return $0.uploadedIDs.count
        }
    }

    func recordSleep(_ delay: Duration) { state.withLock { $0.sleepDelays.append(delay) } }
    func recordError() { state.withLock { $0.reportedCount += 1 } }
    func cursor(for kind: AppleHealthMeasurement.Kind) -> Date? { state.withLock { $0.cursors[kind] } }
    func setCursor(_ date: Date, for kind: AppleHealthMeasurement.Kind) { state.withLock { $0.cursors[kind] = date } }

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

private func makeCoordinator(
    harness: SyncHarness,
    isProtectedDataAvailable: @escaping @Sendable () async -> Bool = { true },
    hasAsked: @escaping @Sendable () async throws -> Bool = { true },
    sleep: (@Sendable (Duration) async throws -> Void)? = nil,
    observerDeadline: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
    observerCooldown: Duration = AppleHealthSync.observerCooldown,
    retryDelays: [Duration] = AppleHealthSync.defaultRetryDelays,
    failureBackoff: Duration = AppleHealthSync.defaultFailureBackoff,
    maxFollowUpPasses: Int = AppleHealthSync.maxFollowUpPasses,
    read: AppleHealthSync.Read? = nil
) -> AppleHealthSync {
    let defaultRead: AppleHealthSync.Read = { kind, from in
        let count = harness.recordRead(kind, from: from)
        if harness.consumeReadFailure(for: kind) { throw SyncTestError.readFailed }
        return kind == .sleep ? [sampleSleep("sleep-\(count)")] : [sampleWorkout("walk-\(count)")]
    }
    return AppleHealthSync(
        isProtectedDataAvailable: isProtectedDataAvailable,
        hasAsked: hasAsked,
        read: read ?? defaultRead,
        syncedThrough: { harness.cursor(for: $0) },
        setSyncedThrough: { harness.setCursor($1, for: $0) },
        report: { _ in harness.recordError() },
        now: { harness.now() },
        wallClock: { start.addingTimeInterval(86_400) },
        sleep: sleep ?? { harness.recordSleep($0) },
        observerDeadline: observerDeadline,
        observerCooldown: observerCooldown,
        retryDelays: retryDelays,
        failureBackoff: failureBackoff,
        maxFollowUpPasses: maxFollowUpPasses
    )
}

@Test func appleHealthSyncFailedReadAndUploadDoNotConsumeCooldownAndUseBoundedRetries() async {
    let harness = SyncHarness(failSleepReads: 3, failSleepUploads: 3)
    let coordinator = makeCoordinator(
        harness: harness, retryDelays: [.seconds(5), .seconds(15)], failureBackoff: .seconds(60),
        read: { kind, from in
            _ = harness.recordRead(kind, from: from)
            if harness.consumeReadFailure(for: kind) { throw SyncTestError.readFailed }
            return kind == .sleep ? [sampleSleep("sleep-1")] : [sampleWorkout("walk-1")]
        })
    let upload: AppleHealthSync.Upload = { chunk in
        if harness.consumeUploadFailure(for: chunk.first?.kind) { throw SyncTestError.uploadFailed }
        _ = harness.recordUpload(chunk)
    }

    await coordinator.sync(upload: upload)
    let afterReadFail = harness.snapshot()
    #expect(afterReadFail.reads.filter { $0.0 == .sleep }.count == 3)
    #expect(afterReadFail.reads.filter { $0.0 == .workout }.count == 1)
    #expect(afterReadFail.sleeps == [.seconds(5), .seconds(15)])
    #expect(afterReadFail.uploads == [["walk-1"]])
    #expect(harness.cursor(for: .sleep) == nil)
    #expect(harness.cursor(for: .workout) != nil)

    harness.advance(by: .seconds(30))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.filter { $0.0 == .sleep }.count == 3)

    harness.advance(by: .seconds(30))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.filter { $0.0 == .sleep }.count == 6)
    #expect(harness.cursor(for: .sleep) == nil)

    harness.advance(by: .seconds(60))
    await coordinator.refreshSleep(upload: upload)
    let afterSuccess = harness.snapshot()
    #expect(afterSuccess.uploads.contains(["sleep-1"]))
    #expect(harness.cursor(for: .sleep) != nil)

    let readsAfterSuccess = afterSuccess.reads.count
    harness.advance(by: .seconds(120))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.count == readsAfterSuccess)

    harness.advance(by: .seconds(180))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.dropFirst(readsAfterSuccess).map(\.0) == [.sleep])
}

@Test func appleHealthSyncCoalescesForegroundAndUnlockRefreshDuringInFlightSync() async {
    let harness = SyncHarness()
    let started = Signal()
    let release = Signal()
    let coordinator = makeCoordinator(
        harness: harness, retryDelays: [.seconds(5)],
        read: { kind, from in
            let count = harness.recordRead(kind, from: from)
            if count == 1 {
                started.send()
                await release.wait()
            }
            return kind == .sleep ? [sampleSleep("sleep-\(count)")] : []
        })
    let upload: AppleHealthSync.Upload = { _ = harness.recordUpload($0) }

    let inFlight = Task { await coordinator.sync(upload: upload) }
    await started.wait()

    await coordinator.refreshSleep(upload: upload)
    await coordinator.refreshSleep(upload: upload)

    release.send()
    release.finish()
    await inFlight.value

    let snap = harness.snapshot()
    #expect(snap.reads.map(\.0) == [.sleep, .workout, .sleep])
    #expect(snap.uploads == [["sleep-1"], ["sleep-3"]])
}

@Test func appleHealthSyncRecoversFromTransientFailureAndStopsRetryingWhenLocked() async {
    let harness = SyncHarness(failSleepReads: 1)
    let protectedBox = Mutex(true)
    let coordinator = makeCoordinator(
        harness: harness, isProtectedDataAvailable: { protectedBox.withLock { $0 } },
        read: { kind, from in
            _ = harness.recordRead(kind, from: from)
            if harness.consumeReadFailure(for: kind) { throw SyncTestError.readFailed }
            return kind == .sleep ? [sampleSleep("sleep-ok")] : [sampleWorkout("walk-ok")]
        })
    let upload: AppleHealthSync.Upload = { _ = harness.recordUpload($0) }

    await coordinator.sync(upload: upload)
    let recovered = harness.snapshot()
    #expect(recovered.reads.filter { $0.0 == .sleep }.count == 2)
    #expect(recovered.reads.filter { $0.0 == .workout }.count == 1)
    #expect(recovered.sleeps == [.seconds(5)])
    #expect(recovered.uploads == [["walk-ok"], ["sleep-ok"]])

    let lockedHarness = SyncHarness(failSleepReads: 1)
    let lockedCoordinator = makeCoordinator(
        harness: lockedHarness, isProtectedDataAvailable: { protectedBox.withLock { $0 } },
        read: { kind, from in
            _ = lockedHarness.recordRead(kind, from: from)
            if lockedHarness.consumeReadFailure(for: kind) {
                protectedBox.withLock { $0 = false }
                throw SyncTestError.readFailed
            }
            return kind == .sleep ? [sampleSleep("sleep-after-unlock")] : []
        })
    let lockedUpload: AppleHealthSync.Upload = { _ = lockedHarness.recordUpload($0) }

    await lockedCoordinator.sync(upload: lockedUpload)
    #expect(lockedHarness.snapshot().sleeps.isEmpty)
    #expect(lockedHarness.snapshot().reads.filter { $0.0 == .sleep }.count == 1)

    protectedBox.withLock { $0 = true }
    await lockedCoordinator.refreshSleep(upload: lockedUpload)
    #expect(lockedHarness.snapshot().uploads == [["sleep-after-unlock"]])
}

@Test func appleHealthSyncObserverBypassesSleepCooldownAndDefersThrottledBurstToUnlock() async {
    let harness = SyncHarness()
    let coordinator = makeCoordinator(harness: harness, observerCooldown: .seconds(15))
    let upload: AppleHealthSync.Upload = { _ = harness.recordUpload($0) }

    await coordinator.sync(upload: upload)
    let afterInitial = harness.snapshot().reads.count
    #expect(afterInitial == 2)

    harness.advance(by: .seconds(60))
    await coordinator.sleepObserved(upload: upload)
    let afterFirstObserver = harness.snapshot()
    #expect(afterFirstObserver.reads.dropFirst(afterInitial).map(\.0) == [.sleep])
    #expect(afterFirstObserver.uploads.last == ["sleep-3"])

    harness.advance(by: .seconds(5))
    await coordinator.sleepObserved(upload: upload)
    #expect(harness.snapshot().reads.count == afterFirstObserver.reads.count)

    harness.advance(by: .seconds(5))
    await coordinator.refreshSleep(upload: upload)
    let afterDeferredRefresh = harness.snapshot()
    #expect(afterDeferredRefresh.reads.count == afterFirstObserver.reads.count + 1)
    #expect(afterDeferredRefresh.reads.last?.0 == .sleep)

    harness.advance(by: .seconds(5))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.count == afterDeferredRefresh.reads.count)

    harness.advance(by: .seconds(10))
    await coordinator.sleepObserved(upload: upload)
    #expect(harness.snapshot().reads.count == afterDeferredRefresh.reads.count + 1)
    #expect(harness.snapshot().reads.last?.0 == .sleep)
}

@Test func appleHealthSyncObserverWhileLockedOrUnpairedDefersToUnlockWithoutReading() async {
    let harness = SyncHarness()
    let protectedBox = Mutex(true)
    let coordinator = makeCoordinator(harness: harness, isProtectedDataAvailable: { protectedBox.withLock { $0 } })
    let upload: AppleHealthSync.Upload = { _ = harness.recordUpload($0) }

    await coordinator.sync(upload: upload)
    let baselineReads = harness.snapshot().reads.count

    protectedBox.withLock { $0 = false }
    harness.advance(by: .seconds(30))
    await coordinator.sleepObserved(upload: upload)
    #expect(harness.snapshot().reads.count == baselineReads)

    protectedBox.withLock { $0 = true }
    harness.advance(by: .seconds(10))
    await coordinator.refreshSleep(upload: upload)
    let afterUnlock = harness.snapshot()
    #expect(afterUnlock.reads.dropFirst(baselineReads).map(\.0) == [.sleep])
    #expect(afterUnlock.uploads.last == ["sleep-3"])

    harness.advance(by: .seconds(20))
    await coordinator.sleepObserved(upload: nil)
    #expect(harness.snapshot().reads.count == afterUnlock.reads.count)

    harness.advance(by: .seconds(5))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.count == afterUnlock.reads.count + 1)
}

@Test func appleHealthSyncObserverDoesNotWaitForFullSyncAndPreservesBurstPending() async {
    let harness = SyncHarness()
    let pass1Started = Signal()
    let release1 = Signal()
    let pass2Started = Signal()
    let release2 = Signal()
    let obsStarted = Signal()
    let releaseObs = Signal()
    let coordinator = makeCoordinator(
        harness: harness, maxFollowUpPasses: 1,
        read: { kind, from in
            let count = harness.recordRead(kind, from: from)
            if count == 1 {
                pass1Started.send()
                await release1.wait()
            } else if count == 3 {
                pass2Started.send()
                await release2.wait()
            } else if count == 5 {
                obsStarted.send()
                await releaseObs.wait()
            }
            return kind == .sleep ? [sampleSleep("sleep-\(count)")] : [sampleWorkout("walk-\(count)")]
        })
    let upload: AppleHealthSync.Upload = { _ = harness.recordUpload($0) }

    // 1. Observer returns immediately without waiting for in-flight full sync, while coalescing follow-up #1.
    let inFlight = Task { await coordinator.sync(upload: upload) }
    await pass1Started.wait()
    await coordinator.sleepObserved(upload: upload)
    #expect(harness.snapshot().reads.count == 1)
    release1.send()

    // 2. Second observer during follow-up pass hits maxFollowUpPasses=1 cap and preserves pending for unlock.
    await pass2Started.wait()
    await coordinator.sleepObserved(upload: upload)
    release2.send()
    await inFlight.value
    #expect(harness.snapshot().reads.map(\.0) == [.sleep, .workout, .sleep])

    harness.advance(by: .seconds(5))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.count == 4)
    #expect(harness.snapshot().reads.last?.0 == .sleep)

    // 3. Burst during an active single-attempt observer pass returns immediately and preserves pending.
    harness.advance(by: .seconds(60))
    let firstObs = Task { await coordinator.sleepObserved(upload: upload) }
    await obsStarted.wait()
    await coordinator.sleepObserved(upload: upload)
    releaseObs.send()
    await firstObs.value
    #expect(harness.snapshot().reads.count == 5)

    harness.advance(by: .seconds(5))
    await coordinator.refreshSleep(upload: upload)
    #expect(harness.snapshot().reads.count == 6)
    #expect(harness.snapshot().reads.last?.0 == .sleep)
}

@Test func appleHealthSyncObserverSingleAttemptAndBoundedOfflineTimeout() async {
    let unauthHarness = SyncHarness()
    let unauthCoordinator = makeCoordinator(harness: unauthHarness, hasAsked: { false })
    await unauthCoordinator.sleepObserved(upload: { _ = unauthHarness.recordUpload($0) })
    #expect(unauthHarness.snapshot().reads.isEmpty)

    // Single-attempt failure: no retry sleeps, sets backoff, preserves pending for unlock/foreground.
    let failHarness = SyncHarness()
    let failCoordinator = makeCoordinator(
        harness: failHarness, retryDelays: [.seconds(5), .seconds(15)], failureBackoff: .seconds(60))
    let failUpload: AppleHealthSync.Upload = { _ = failHarness.recordUpload($0) }
    await failCoordinator.sync(upload: failUpload)
    failHarness.advance(by: .seconds(60))
    failHarness.setReadFailures(sleep: 2)

    await failCoordinator.sleepObserved(upload: failUpload)
    #expect(failHarness.snapshot().reads.count == 3)
    #expect(failHarness.snapshot().sleeps.isEmpty)

    failHarness.advance(by: .seconds(20))
    await failCoordinator.sleepObserved(upload: failUpload)
    #expect(failHarness.snapshot().reads.count == 3)

    failHarness.advance(by: .seconds(40))
    failHarness.setReadFailures(sleep: 0)
    await failCoordinator.refreshSleep(upload: failUpload)
    #expect(failHarness.snapshot().uploads.last == ["sleep-4"])

    // Offline hanging upload is bounded by observerDeadline, cancels upload, and preserves pending.
    let timeoutHarness = SyncHarness()
    let uploadStarted = Signal()
    let triggerTimeout = Signal()
    let uploadCancelled = Mutex(false)
    let timeoutCoordinator = makeCoordinator(
        harness: timeoutHarness,
        observerDeadline: { _ in await triggerTimeout.wait() },
        failureBackoff: .seconds(60))
    let normalUpload: AppleHealthSync.Upload = { _ = timeoutHarness.recordUpload($0) }
    await timeoutCoordinator.sync(upload: normalUpload)
    timeoutHarness.advance(by: .seconds(60))

    let hangingUpload: AppleHealthSync.Upload = { _ in
        uploadStarted.send()
        do {
            try await waitUntilCancelled()
        } catch is CancellationError {
            uploadCancelled.withLock { $0 = true }
            throw CancellationError()
        }
    }
    let timedOut = Task { await timeoutCoordinator.sleepObserved(upload: hangingUpload) }
    await uploadStarted.wait()
    triggerTimeout.send()
    await timedOut.value

    #expect(uploadCancelled.withLock { $0 })
    #expect(timeoutHarness.snapshot().errors == 0)
    #expect(timeoutHarness.snapshot().sleeps.isEmpty)

    timeoutHarness.advance(by: .seconds(60))
    await timeoutCoordinator.refreshSleep(upload: normalUpload)
    #expect(timeoutHarness.snapshot().uploads.last == ["sleep-4"])
}

@Test func appleHealthSyncObserverPreservesPendingOnWorkoutRetryAndCancellation() async {
    // 1. Workout retry after earlier sleep succeeded: observer fires during retry, retry fails -> pending preserved.
    let retryHarness = SyncHarness()
    let retryEntered = Signal()
    let releaseRetry = Signal()
    let retryCoordinator = makeCoordinator(
        harness: retryHarness,
        sleep: { delay in
            retryHarness.recordSleep(delay)
            retryEntered.send()
            await releaseRetry.wait()
        },
        retryDelays: [.seconds(5)],
        failureBackoff: .seconds(60))
    let retryUpload: AppleHealthSync.Upload = { _ = retryHarness.recordUpload($0) }
    await retryCoordinator.sync(upload: retryUpload)
    retryHarness.advance(by: .seconds(3600))
    retryHarness.setReadFailures(workout: 1)

    let retryingFull = Task { await retryCoordinator.sync(upload: retryUpload) }
    await retryEntered.wait()
    await retryCoordinator.sleepObserved(upload: retryUpload)
    retryHarness.setReadFailures(sleep: 1, workout: 1)
    releaseRetry.send()
    await retryingFull.value

    retryHarness.advance(by: .seconds(60))
    await retryCoordinator.refreshSleep(upload: retryUpload)
    #expect(retryHarness.snapshot().uploads.last == ["sleep-7"])

    // 2. Cancelled workout retry after earlier sleep succeeded preserves pending without backoff.
    let cancelRetryHarness = SyncHarness()
    let cancelRetryEntered = Signal()
    let cancelRetryCoordinator = makeCoordinator(
        harness: cancelRetryHarness,
        sleep: { delay in
            cancelRetryHarness.recordSleep(delay)
            cancelRetryEntered.send()
            try await waitUntilCancelled()
        },
        retryDelays: [.seconds(5)],
        failureBackoff: .seconds(60))
    let cancelRetryUpload: AppleHealthSync.Upload = { _ = cancelRetryHarness.recordUpload($0) }
    await cancelRetryCoordinator.sync(upload: cancelRetryUpload)
    cancelRetryHarness.advance(by: .seconds(3600))
    cancelRetryHarness.setReadFailures(workout: 1)

    let cancelledFull = Task { await cancelRetryCoordinator.sync(upload: cancelRetryUpload) }
    await cancelRetryEntered.wait()
    await cancelRetryCoordinator.sleepObserved(upload: cancelRetryUpload)
    cancelledFull.cancel()
    await cancelledFull.value

    cancelRetryHarness.advance(by: .seconds(5))
    await cancelRetryCoordinator.refreshSleep(upload: cancelRetryUpload)
    #expect(cancelRetryHarness.snapshot().uploads.last == ["sleep-5"])

    // 3. Cancelled active observer pass returns promptly, does not backoff/report, and preserves pending.
    let cancelObsHarness = SyncHarness()
    let obsReadStarted = Signal()
    let shouldBlockRead = Mutex(false)
    let cancelObsCoordinator = makeCoordinator(
        harness: cancelObsHarness,
        read: { kind, from in
            let count = cancelObsHarness.recordRead(kind, from: from)
            if shouldBlockRead.withLock({ $0 }) {
                obsReadStarted.send()
                try await waitUntilCancelled()
            }
            return kind == .sleep ? [sampleSleep("sleep-\(count)")] : [sampleWorkout("walk-\(count)")]
        })
    let cancelObsUpload: AppleHealthSync.Upload = { _ = cancelObsHarness.recordUpload($0) }
    await cancelObsCoordinator.sync(upload: cancelObsUpload)
    cancelObsHarness.advance(by: .seconds(60))
    shouldBlockRead.withLock { $0 = true }

    let cancelledObs = Task { await cancelObsCoordinator.sleepObserved(upload: cancelObsUpload) }
    await obsReadStarted.wait()
    cancelledObs.cancel()
    await cancelledObs.value

    #expect(cancelObsHarness.snapshot().errors == 0)
    shouldBlockRead.withLock { $0 = false }
    cancelObsHarness.advance(by: .seconds(5))
    await cancelObsCoordinator.refreshSleep(upload: cancelObsUpload)
    #expect(cancelObsHarness.snapshot().uploads.last == ["sleep-4"])
}
