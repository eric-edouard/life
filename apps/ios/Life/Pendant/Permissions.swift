import LifeOnboarding
import LifeThreadState
import LifeWire
import AVFAudio
import CoreBluetooth
import CoreLocation
import Intents
import Observation
import SwiftUI
import UserNotifications

/// The permissions the phone asks for and shows, as `PhoneAccess` statuses: notifications, location, Apple Health, the
/// microphone and Bluetooth. The setup list asks each (`OnboardingFlowView`), Settings shows them; Bluetooth is asked by
/// `CaptureStore`, which builds the central. Read fresh whenever the screen comes forward.
@Observable
final class PermissionsStore {
    typealias Status = PhoneAccess.Status

    enum Kind: String { case notifications, location, appleHealth, microphone }

    private(set) var notifications = Status.allowed
    private(set) var location = Status.allowed
    private(set) var appleHealth = Status.notAsked
    private(set) var microphone = Status.notAsked
    private(set) var bluetooth = Status.notAsked
    /// iOS has answered once, Health on its own: before, the values above are guesses.
    private(set) var hasRead = false
    private(set) var hasReadHealth = false
    /// Each Allow's tap: asking iOS, then its answer for 2 s, or why iOS never asked (`RowState.tap`).
    private(set) var asks: [Kind: RowState] = [:]
    /// Always was asked this run and iOS put it off: its provisional Always, which it asks to upgrade later.
    /// ponytail: this run only (iOS doesn't say it); after a relaunch it reads "only while the app is open".
    @ObservationIgnored private var isAlwaysPending = false
    /// Kept alive so its authorization prompt stays up.
    @ObservationIgnored private lazy var locationManager = CLLocationManager()
    /// Notified when a permission's status is determined or changed (wired to developer analytics).
    @ObservationIgnored var onPermissionState: (@MainActor @Sendable (String, String) -> Void)?

    init(notifications: Status = .allowed, location: Status = .allowed) {
        self.notifications = notifications
        self.location = location
    }

    /// A row's status: the pendant's from its pairing (`PhoneAccess.pendant`), the rest as iOS answered.
    func status(_ access: PhoneAccess, hasPendant: Bool, hasNoPendant: Bool) -> Status {
        switch access {
        case .notifications: notifications
        case .pendant: PhoneAccess.pendant(hasPendant: hasPendant, bluetooth: bluetooth, hasNone: hasNoPendant)
        case .location: location
        case .microphone: microphone
        case .health: appleHealth
        }
    }

    /// What iOS is asked for a row; the pendant's Bluetooth is asked by `CaptureStore`.
    static func kind(_ access: PhoneAccess) -> Kind? {
        switch access {
        case .notifications: .notifications
        case .location: .location
        case .microphone: .microphone
        case .health: .appleHealth
        case .pendant: nil
        }
    }

    func refresh() async {
        await refreshAllButHealth()
        // Last: Health can take its time to answer, and the others don't wait for it.
        if AppleHealthReader.isAvailable {
            do { appleHealth = try await AppleHealthReader.hasAsked() ? .asked : .notAsked } catch { _ = report(error) }
        } else {
            appleHealth = .off
        }
        hasReadHealth = true
        reportPermissions(includeHealth: true)
    }

    private func refreshAllButHealth() async {
        notifications =
            switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
            case .authorized: .allowed
            case .provisional, .ephemeral: .limited(.quiet)
            case .denied: .off
            default: .notAsked
            }
        if PhoneServices.permissions.contains(.location) {
            location =
                switch locationManager.authorizationStatus {
                case .authorizedAlways where locationManager.accuracyAuthorization == .fullAccuracy: .allowed
                case .authorizedAlways: .limited(.approximate)
                case .authorizedWhenInUse: isAlwaysPending ? .half : .limited(.whileOpen)
                case .denied, .restricted: .off
                default: .notAsked
                }
        }
        microphone =
            switch AVAudioApplication.shared.recordPermission {
            case .granted: .allowed
            case .denied: .off
            default: .notAsked
            }
        if PhoneServices.permissions.contains(.bluetooth) {
            bluetooth =
                switch CBManager.authorization {
                case .allowedAlways: .allowed
                case .denied, .restricted: .off
                default: .notAsked
                }
        }
        hasRead = true
        reportPermissions(includeHealth: false)
    }

    @MainActor
    private func reportPermissions(includeHealth: Bool) {
        guard let onPermissionState else { return }
        var pairs: [(String, Status)] = [
            ("notifications", notifications),
            ("location", location),
            ("microphone", microphone),
            ("bluetooth", bluetooth),
        ]
        if includeHealth { pairs.append(("health", appleHealth)) }
        for (name, status) in pairs where PhoneServices.permissions.contains(where: { $0.rawValue == name }) {
            guard let state = Self.telemetryState(of: status) else { continue }
            onPermissionState(name, state)
        }
    }

    private static func telemetryState(of status: Status) -> String? {
        switch status {
        case .allowed, .limited, .half, .asked: "granted"
        case .off: "denied"
        case .notAsked, .skipped: nil
        }
    }

    /// Each permission read again, its state noted on the thread for his next words (`LifeThread.noteState`: only a
    /// change goes). `waitsForHealth` false: what comes next needs another answer, and Health's can take minutes.
    @MainActor func refresh(noting thread: LifeThread, waitsForHealth: Bool = true) async {
        if waitsForHealth { await refresh() } else { await refreshAllButHealth() }
        var states: [(PhoneChange.Key, Status)] = [
            (.notifications, notifications), (.location, location), (.microphone, microphone),
            (.bluetooth, bluetooth),
        ]
        if hasReadHealth { states.append((.appleHealth, appleHealth)) }
        for (key, status) in states {
            if key == .location, !PhoneServices.permissions.contains(.location) { continue }
            if key == .bluetooth, !PhoneServices.permissions.contains(.bluetooth) { continue }
            if key == .appleHealth, !PhoneServices.permissions.contains(.health) { continue }
            thread.noteState(key, PhoneAccess.phoneChangeOf(status))
        }
    }

    /// His Allow: iOS asks; the row then shows the answer, or why iOS never asked. `pick`: his choice under Why?, Life's
    /// (0) by default: notifications ask Focus too, location asks Always.
    func ask(_ kind: Kind, pick: Int = 0) async {
        if kind == .location, !PhoneServices.permissions.contains(.location) { return }
        if kind == .appleHealth, !PhoneServices.permissions.contains(.health) { return }
        await RowState.tap(
            Binding {
                self.asks[kind] ?? .known
            } set: {
                self.asks[kind] = $0
            }
        ) { await answer(kind, pick: pick) }
    }

    /// iPhone's prompt over the app, waited until it is gone; false when none came. A refusal changes nothing else.
    private func answersPrompt() async throws -> Bool {
        var isUp = false
        for look in 0..<200 {
            try await Task.sleep(for: .milliseconds(300))
            if UIApplication.shared.applicationState != .active { isUp = true } else if isUp { return true }
            if !isUp, look > 5 { return false }
        }
        return isUp
    }

    private func answer(_ kind: Kind, pick: Int) async -> RowState {
        do {
            switch kind {
            case .notifications:
                let isAllowed = try await UNUserNotificationCenter.current().requestAuthorization(options: [
                    .alert, .sound, .badge,
                ])
                // The Focus prompt follows his Allow when he chose quiet during a Focus.
                if PhoneServices.permissions.contains(.focus), isAllowed, pick == 0,
                    INFocusStatusCenter.default.authorizationStatus == .notDetermined
                {
                    _ = await INFocusStatusCenter.default.requestAuthorization()
                }
                // An alarm he asks for with the app closed can ring only if iOS already has his yes.
                if isAllowed { await askForAlarms() }
            case .location:
                let isFirst = locationManager.authorizationStatus == .notDetermined
                locationManager.requestWhenInUseAuthorization()
                // ponytail: polls iOS's answer for a minute; a delegate if the 0.3 s step ever shows.
                for _ in 0..<200 where locationManager.authorizationStatus == .notDetermined {
                    try await Task.sleep(for: .milliseconds(300))
                }
                // Then the one for Always, right after: iPhone asks it once, and only a phone just given While Using.
                if pick == 0, locationManager.authorizationStatus == .authorizedWhenInUse {
                    locationManager.requestAlwaysAuthorization()
                    let wasAsked = try await answersPrompt()
                    isAlwaysPending =
                        isFirst && !wasAsked && locationManager.authorizationStatus == .authorizedWhenInUse
                }
            case .appleHealth: try await AppleHealthReader.claim()
            case .microphone: _ = await AVAudioApplication.requestRecordPermission()
            }
        } catch is CancellationError {
            return .known
        } catch {
            _ = report(error)
            return .refused("iOS didn’t ask. Try again, or allow it in iOS Settings.")
        }
        if kind == .appleHealth { await refresh() } else { await refreshAllButHealth() }
        let status =
            switch kind {
            case .notifications: notifications
            case .location: location
            case .appleHealth: appleHealth
            case .microphone: microphone
            }
        return switch status {
        case .allowed, .limited, .half: .done(GlanceCopy.allowed)
        case .asked: .done("Asked")
        // His No shows as the row's own Off; no answer yet is not a failure of his.
        case .off, .notAsked, .skipped: .known
        }
    }
}
