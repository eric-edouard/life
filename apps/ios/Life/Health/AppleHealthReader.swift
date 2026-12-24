import HealthKit
import Observation
import ServerAPI
import UIKit

/// Health is the durable store; only each kind's acknowledged end is kept on the phone.
@Observable
final class AppleHealthReader {
    private let store = HKHealthStore()
    private var task: Task<Void, Never>?
    private var isSyncing = false
    private var lastStarted: ContinuousClock.Instant?
    private var lastSleepCheck: ContinuousClock.Instant?

    private static let types: [(AppleHealthMeasurement.Kind, HKSampleType)] = [
        (.sleep, HKCategoryType(.sleepAnalysis)), (.workout, HKWorkoutType.workoutType()),
    ]

    static var isAvailable: Bool {
        HKHealthStore.isHealthDataAvailable()
    }
    private static var readTypes: Set<HKObjectType> { Set(types.map { $0.1 }) }

    /// Called only from Settings while the app is open. Read authorization is never reported as "allowed".
    static func claim() async throws {
        guard isAvailable else { return }
        try await HKHealthStore().requestAuthorization(toShare: [], read: readTypes)
    }

    static func hasAsked() async throws -> Bool {
        guard isAvailable else { return false }
        return try await HKHealthStore().statusForAuthorizationRequest(toShare: [], read: readTypes) == .unnecessary
    }

    /// Sends every hour to the server `client` gives then (`SyncStore.client`).
    func start(client: @escaping () -> ServerClient?) {
        guard Self.isAvailable, task == nil else { return }
        task = Task {
            while !Task.isCancelled {
                await sync(client())
                do { try await Task.sleep(for: .seconds(3600)) } catch { return }
            }
        }
    }

    /// Recheck recent sleep after unlock or foreground without resending the full weekly overlap.
    func refreshSleep(_ client: ServerClient?) async {
        guard task != nil else { return }
        await sync(client, recentSleepOnly: lastStarted != nil)
    }

    /// ponytail: deletions and arrivals over seven days late stay unsent; upgrade to anchored queries and tombstones.
    /// Sends what Health has past each kind's acknowledged end to `client`; nothing when not paired (nil).
    func sync(_ client: ServerClient?, recentSleepOnly: Bool = false) async {
        let previous = recentSleepOnly ? lastSleepCheck : lastStarted
        guard Self.isAvailable, UIApplication.shared.isProtectedDataAvailable,
            let client, !isSyncing,
            previous.map({ $0.duration(to: .now) >= .seconds(recentSleepOnly ? 300 : 3600) }) ?? true
        else { return }
        isSyncing = true
        defer { isSyncing = false }
        do {
            guard try await Self.hasAsked() else { return }
            if !recentSleepOnly { lastStarted = .now }
            lastSleepCheck = .now
            for (kind, type) in Self.types where !recentSleepOnly || kind == .sleep {
                do {
                    try Task.checkCancellation()
                    let key = "apple-health.syncedThrough.\(kind.rawValue)"
                    let syncedThrough = UserDefaults.standard.object(forKey: key) as? Date
                    let from =
                        recentSleepOnly
                        ? Date().addingTimeInterval(-86_400)
                        : AppleHealthMeasurement.queryStartOf(syncedThrough: syncedThrough)
                    let measurements = try await readMeasurements(type: type, from: from)
                    for chunk in AppleHealthMeasurement.chunksOf(measurements) {
                        try Task.checkCancellation()
                        try await client.addAppleHealth(chunk)
                        if !recentSleepOnly, let end = chunk.last?.endAt {
                            UserDefaults.standard.set(max(syncedThrough ?? end, end), forKey: key)
                        }
                    }
                } catch {
                    if error is CancellationError { return }
                    _ = report(error)
                }
            }
        } catch { _ = report(error) }
    }

    private func readMeasurements(type: HKSampleType, from: Date?) async throws -> [AppleHealthMeasurement] {
        try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(
                sampleType: type,
                predicate: HKQuery.predicateForSamples(withStart: from, end: nil),
                limit: HKObjectQueryNoLimit,
                sortDescriptors: [NSSortDescriptor(key: HKSampleSortIdentifierEndDate, ascending: true)]
            ) { _, samples, error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: (samples ?? []).compactMap(AppleHealthMeasurement.init))
                }
            }
            store.execute(query)
        }
    }
}
