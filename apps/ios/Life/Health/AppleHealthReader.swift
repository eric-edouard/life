import HealthKit
import Observation
import ServerAPI
import UIKit

/// Health is the durable store; only each kind's acknowledged end is kept on the phone.
@Observable
final class AppleHealthReader {
    private let store = HKHealthStore()
    private var task: Task<Void, Never>?
    @ObservationIgnored private lazy var coordinator = AppleHealthSync(
        isProtectedDataAvailable: { await MainActor.run { UIApplication.shared.isProtectedDataAvailable } },
        hasAsked: { try await Self.hasAsked() },
        read: { [weak self] kind, from in
            guard let self else { return [] }
            return try await self.readMeasurements(kind: kind, from: from)
        },
        syncedThrough: { kind in
            UserDefaults.standard.object(forKey: Self.cursorKey(for: kind)) as? Date
        },
        setSyncedThrough: { kind, date in
            UserDefaults.standard.set(date, forKey: Self.cursorKey(for: kind))
        },
        report: { _ = report($0) }
    )

    private static let types: [(AppleHealthMeasurement.Kind, HKSampleType)] = [
        (.sleep, HKCategoryType(.sleepAnalysis)), (.workout, HKWorkoutType.workoutType()),
    ]

    nonisolated private static func cursorKey(for kind: AppleHealthMeasurement.Kind) -> String {
        "apple-health.syncedThrough.\(kind.rawValue)"
    }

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
        guard task != nil, Self.isAvailable, let client else { return }
        await coordinator.refreshSleep { try await client.addAppleHealth($0) }
    }

    /// ponytail: deletions and arrivals over seven days late stay unsent; upgrade to anchored queries and tombstones.
    /// Sends what Health has past each kind's acknowledged end to `client`; nothing when not paired (nil).
    func sync(_ client: ServerClient?, recentSleepOnly: Bool = false) async {
        guard Self.isAvailable, let client else { return }
        await coordinator.sync(recentSleepOnly: recentSleepOnly) { try await client.addAppleHealth($0) }
    }

    private func readMeasurements(kind: AppleHealthMeasurement.Kind, from: Date?) async throws
        -> [AppleHealthMeasurement]
    {
        guard let type = Self.types.first(where: { $0.0 == kind })?.1 else { return [] }
        return try await withCheckedThrowingContinuation { continuation in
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
