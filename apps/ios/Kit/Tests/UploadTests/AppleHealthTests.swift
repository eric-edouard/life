import Foundation
import HealthKit
import ServerAPI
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

private final class SyncHarness: @unchecked Sendable {
    private let lock = NSLock()
    private let origin = ContinuousClock.Instant.now
    private var elapsed: Duration = .zero
    private var cursors: [AppleHealthMeasurement.Kind: Date] = [:]
    private var failSleepReadsRemaining: Int
    private var failSleepUploadsRemaining: Int
    var readCalls: [(AppleHealthMeasurement.Kind, Date?)] = []
    var uploadedIDs: [[String]] = []
    var sleepDelays: [Duration] = []
    var reportedCount = 0

    init(failSleepReads: Int = 0, failSleepUploads: Int = 0) {
        self.failSleepReadsRemaining = failSleepReads
        self.failSleepUploadsRemaining = failSleepUploads
    }

    func now() -> ContinuousClock.Instant {
        lock.withLock { origin.advanced(by: elapsed) }
    }

    func advance(by duration: Duration) {
        lock.withLock { elapsed += duration }
    }

    func recordRead(_ kind: AppleHealthMeasurement.Kind, from: Date?) -> Int {
        lock.withLock {
            readCalls.append((kind, from))
            return readCalls.count
        }
    }

    func consumeReadFailure(for kind: AppleHealthMeasurement.Kind) -> Bool {
        lock.withLock {
            if kind == .sleep, failSleepReadsRemaining > 0 {
                failSleepReadsRemaining -= 1
                return true
            }
            return false
        }
    }

    func consumeUploadFailure(for kind: AppleHealthMeasurement.Kind?) -> Bool {
        lock.withLock {
            if kind == .sleep, failSleepUploadsRemaining > 0 {
                failSleepUploadsRemaining -= 1
                return true
            }
            return false
        }
    }

    func recordUpload(_ chunk: [AppleHealthMeasurement]) -> Int {
        lock.withLock {
            uploadedIDs.append(chunk.map(\.id))
            return uploadedIDs.count
        }
    }

    func recordSleep(_ delay: Duration) {
        lock.withLock { sleepDelays.append(delay) }
    }

    func recordError() {
        lock.withLock { reportedCount += 1 }
    }

    func cursor(for kind: AppleHealthMeasurement.Kind) -> Date? {
        lock.withLock { cursors[kind] }
    }

    func setCursor(_ date: Date, for kind: AppleHealthMeasurement.Kind) {
        lock.withLock { cursors[kind] = date }
    }

    func snapshot() -> (
        reads: [(AppleHealthMeasurement.Kind, Date?)], uploads: [[String]], sleeps: [Duration], errors: Int
    ) {
        lock.withLock { (readCalls, uploadedIDs, sleepDelays, reportedCount) }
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
    let protectedBox = LockedFlag(true)

    let coordinator = AppleHealthSync(
        isProtectedDataAvailable: { protectedBox.get() },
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
        isProtectedDataAvailable: { protectedBox.get() },
        hasAsked: { true },
        read: { kind, from in
            _ = lockedHarness.recordRead(kind, from: from)
            if lockedHarness.consumeReadFailure(for: kind) {
                protectedBox.set(false)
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
    protectedBox.set(true)
    await lockedCoordinator.refreshSleep(upload: lockedUpload)
    #expect(lockedHarness.snapshot().uploads == [["sleep-after-unlock"]])
}

private final class LockedFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Bool

    init(_ value: Bool) { self.value = value }
    func get() -> Bool { lock.withLock { value } }
    func set(_ next: Bool) { lock.withLock { value = next } }
}
