import HealthKit
import Observation
import ServerAPI
import UIKit

/// Health is the durable store; only each kind's acknowledged end is kept on the phone.
@Observable
final class AppleHealthReader {
    private enum BackgroundDeliveryState {
        case idle
        case enabled
        case unavailable
    }

    private let store = HKHealthStore()
    private var task: Task<Void, Never>?
    @ObservationIgnored private var clientProvider: (() -> ServerClient?)?
    @ObservationIgnored private var sleepObserver: HKObserverQuery?
    @ObservationIgnored private var sleepObserverToken = 0
    @ObservationIgnored private var backgroundDelivery = BackgroundDeliveryState.idle
    @ObservationIgnored private lazy var coordinator = AppleHealthSync(
        isProtectedDataAvailable: { await MainActor.run { UIApplication.shared.isProtectedDataAvailable } },
        hasAsked: { try await Self.hasAsked() },
        read: { [weak self] kind, from in
            guard let self else { return [] }
            return try await self.readMeasurements(kind: kind, from: from)
        },
        syncedThrough: { kind in
            UserDefaults.standard.object(forKey: "apple-health.syncedThrough.\(kind.rawValue)") as? Date
        },
        setSyncedThrough: { kind, date in
            UserDefaults.standard.set(date, forKey: "apple-health.syncedThrough.\(kind.rawValue)")
        },
        report: { _ = report($0) }
    )

    private static let sleepType = HKCategoryType(.sleepAnalysis)
    private static let types: [(AppleHealthMeasurement.Kind, HKSampleType)] = [
        (.sleep, sleepType), (.workout, HKWorkoutType.workoutType()),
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

    /// Starts hourly sync and registers the sleep observer synchronously at launch so HealthKit background wakes can
    /// deliver updates immediately.
    func start(client: @escaping () -> ServerClient?) {
        guard Self.isAvailable, task == nil else { return }
        clientProvider = client
        installSleepObserverIfNeeded()
        task = Task {
            await ensureSleepBackgroundDelivery()
            while !Task.isCancelled {
                await sync(client())
                do { try await Task.sleep(for: .seconds(3600)) } catch { return }
            }
        }
    }

    /// Recheck recent sleep after unlock or foreground without resending the full weekly overlap.
    func refreshSleep(_ client: ServerClient?) async {
        guard task != nil, Self.isAvailable else { return }
        await ensureSleepObservation()
        guard let client else { return }
        await coordinator.refreshSleep { try await client.addAppleHealth($0) }
    }

    /// ponytail: deletions and arrivals over seven days late stay unsent; upgrade to anchored queries and tombstones.
    /// Sends what Health has past each kind's acknowledged end to `client`; nothing when not paired (nil).
    func sync(_ client: ServerClient?, recentSleepOnly: Bool = false) async {
        guard Self.isAvailable else { return }
        if task != nil {
            await ensureSleepObservation()
        }
        guard let client else { return }
        await coordinator.sync(recentSleepOnly: recentSleepOnly) { try await client.addAppleHealth($0) }
    }

    private func ensureSleepObservation() async {
        installSleepObserverIfNeeded()
        await ensureSleepBackgroundDelivery()
    }

    private func installSleepObserverIfNeeded() {
        guard Self.isAvailable, sleepObserver == nil else { return }
        sleepObserverToken += 1
        let token = sleepObserverToken
        let query = HKObserverQuery(sampleType: Self.sleepType, predicate: nil) {
            [weak self] _, completionHandler, error in
            guard let self else {
                completionHandler()
                return
            }
            // HealthKit's Obj-C completion handler is safe to invoke once from any queue, just not annotated Sendable.
            nonisolated(unsafe) let complete = completionHandler
            Task { @MainActor in
                defer { complete() }
                await self.handleSleepObservation(token: token, error: error)
            }
        }
        sleepObserver = query
        store.execute(query)
    }

    private func handleSleepObservation(token: Int, error: (any Error)?) async {
        if let error {
            if sleepObserverToken == token, let observer = sleepObserver {
                store.stop(observer)
                sleepObserver = nil
            }
            if Self.hkErrorCode(of: error) == .errorDatabaseInaccessible {
                await coordinator.sleepObserved(upload: nil)
            }
            if !Self.isExpectedObserverError(error) {
                _ = report(error)
            }
            return
        }
        await ensureSleepBackgroundDelivery()
        if let client = clientProvider?() {
            await coordinator.sleepObserved { try await client.addAppleHealth($0) }
        } else {
            await coordinator.sleepObserved(upload: nil)
        }
    }

    private func ensureSleepBackgroundDelivery() async {
        guard Self.isAvailable, backgroundDelivery == .idle, UIApplication.shared.isProtectedDataAvailable else {
            return
        }
        do {
            guard try await Self.hasAsked() else { return }
            try await store.enableBackgroundDelivery(for: Self.sleepType, frequency: .immediate)
            backgroundDelivery = .enabled
        } catch {
            if let code = Self.hkErrorCode(of: error),
                code == .errorAuthorizationDenied || code == .errorHealthDataUnavailable
            {
                backgroundDelivery = .unavailable
            }
            if !Self.isExpectedObserverError(error) {
                _ = report(error)
            }
        }
    }

    private static func hkErrorCode(of error: any Error) -> HKError.Code? {
        (error as? HKError)?.code
    }

    private static func isExpectedObserverError(_ error: any Error) -> Bool {
        if error is CancellationError { return true }
        switch hkErrorCode(of: error) {
        case .errorAuthorizationNotDetermined, .errorAuthorizationDenied,
            .errorDatabaseInaccessible, .errorHealthDataUnavailable:
            return true
        default:
            return false
        }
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
