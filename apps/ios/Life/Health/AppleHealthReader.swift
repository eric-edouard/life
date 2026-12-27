import LifeOnboarding
import HealthKit
import Observation
import ServerAPI
import UIKit

/// Health is the durable store; the phone tracks import cursors and whether to restore the sleep observer at launch.
@Observable
final class AppleHealthReader {
    private enum BackgroundDeliveryState {
        case idle
        case enabled
        case unavailable
    }

    private static let sleepWatchKey = "apple-health.restoreSleepObserver"
    @ObservationIgnored private lazy var store = HKHealthStore()
    private var task: Task<Void, Never>?
    @ObservationIgnored private var clientProvider: (() -> ServerClient?)?
    @ObservationIgnored private var sleepObserver: HKObserverQuery?
    @ObservationIgnored private var sleepObserverToken = 0
    @ObservationIgnored private var backgroundDelivery = BackgroundDeliveryState.idle
    @ObservationIgnored private var observationSetupTask: Task<Void, Never>?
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
        PhoneServices.permissions.contains(.health) && HKHealthStore.isHealthDataAvailable()
    }
    private static var readTypes: Set<HKObjectType> { Set(types.map { $0.1 }) }

    /// Called while the app is open (onboarding or Settings). Read authorization is never reported as "allowed".
    static func claim() async throws {
        guard isAvailable else { return }
        try await HKHealthStore().requestAuthorization(toShare: [], read: readTypes)
    }

    static func hasAsked() async throws -> Bool {
        guard isAvailable else { return false }
        return try await HKHealthStore().statusForAuthorizationRequest(toShare: [], read: readTypes) == .unnecessary
    }

    /// Starts hourly sync and enables HealthKit sleep observation once authorization has been requested.
    func start(client: @escaping () -> ServerClient?) {
        guard Self.isAvailable, task == nil else { return }
        clientProvider = client
        // Cold background launches must restore the query before launch returns, even when locked.
        // This marker never authorizes a read. The coordinator checks access again before syncing.
        if UserDefaults.standard.bool(forKey: Self.sleepWatchKey) {
            installSleepObserverIfNeeded()
        }
        // On a background launch the observer owns the wake until its bounded upload finishes.
        let syncOnLaunch = UIApplication.shared.applicationState != .background
        task = Task {
            if syncOnLaunch { await sync(client()) }
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(3600)) } catch { return }
                await sync(client())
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
        guard Self.isAvailable, UIApplication.shared.isProtectedDataAvailable else { return }
        if sleepObserver != nil, backgroundDelivery != .idle { return }
        if let existing = observationSetupTask {
            await existing.value
            return
        }
        let setup = Task {
            defer { observationSetupTask = nil }
            await performSleepObservationSetup()
        }
        observationSetupTask = setup
        await setup.value
    }

    private func performSleepObservationSetup() async {
        do {
            let asked = try await Self.hasAsked()
            UserDefaults.standard.set(asked, forKey: Self.sleepWatchKey)
            guard asked else { return }
        } catch {
            if !Self.isExpectedObserverError(error) {
                _ = report(error)
            }
            return
        }
        guard UIApplication.shared.isProtectedDataAvailable else { return }
        installSleepObserverIfNeeded()
        guard backgroundDelivery == .idle else { return }
        do {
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
            // Keep the Objective-C callback out of the task. Only the group crosses to the main actor.
            let delivery = DispatchGroup()
            delivery.enter()
            delivery.notify(queue: .main, work: DispatchWorkItem(block: completionHandler))
            Task { @MainActor in
                defer { delivery.leave() }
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
        await ensureSleepObservation()
        if let client = clientProvider?() {
            await coordinator.sleepObserved { try await client.addAppleHealth($0) }
        } else {
            await coordinator.sleepObserved(upload: nil)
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
