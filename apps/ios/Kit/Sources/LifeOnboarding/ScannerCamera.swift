import Observation

/// Whether a code can be scanned here, as the device says it. Only `denied` is the owner's to change in Settings.
public enum CameraAccess: Sendable {
    case allowed, notAsked, denied, restricted, missing, unknown
}

/// The camera behind one Scan button. A tap asks at most once; refused, the next tap opens Settings, and coming back
/// from there to the same page scans once if he allowed it. It lives with its screen alone, so nothing resumes after the
/// screen goes or the app is closed (iOS closes it when he changes the camera).
@preconcurrency
@MainActor @Observable
public final class ScannerCamera {
    /// Why the last tap did not scan.
    public private(set) var problem: CameraAccess?
    @ObservationIgnored private var asking: Task<Void, Never>?
    /// The page in front as Settings opened; nil: nothing resumes.
    @ObservationIgnored private var leftFrom: AnyHashable?
    /// The page in front now. A link or a notification can change it while he is in Settings.
    @ObservationIgnored public var front: @MainActor () -> AnyHashable = { AnyHashable(0) }
    private let read: @MainActor () -> CameraAccess
    private let ask: @MainActor () async -> CameraAccess
    private let openSettings: @MainActor () -> Void

    /// `ask` shows the system's question when it was never asked, then reads again.
    @preconcurrency
    public init(
        read: @escaping @MainActor () -> CameraAccess, ask: @escaping @MainActor () async -> CameraAccess,
        openSettings: @escaping @MainActor () -> Void
    ) {
        (self.read, self.ask, self.openSettings) = (read, ask, openSettings)
    }

    @preconcurrency
    public func tap(start: @escaping @MainActor () -> Void) {
        if problem == .denied, read() == .denied {
            leftFrom = front()
            openSettings()
            return
        }
        guard asking == nil else { return }
        let from = front()
        asking = Task {
            let access = await ask()
            guard !Task.isCancelled else { return }
            asking = nil
            guard front() == from else { return }
            // Asked and still not answered: nothing is known, and it is no refusal.
            problem = access == .allowed ? nil : access == .notAsked ? .unknown : access
            if access == .allowed { start() }
        }
    }

    /// The app is in front again: reads, never asks.
    @preconcurrency
    public func returned(start: @MainActor () -> Void) {
        guard problem != nil else { return }
        let resumes = leftFrom == front()
        leftFrom = nil
        let access = read()
        problem = access == .allowed || access == .notAsked ? nil : access
        if resumes, access == .allowed { start() }
    }

    /// The screen or what it scans for changed: whatever was under way ends.
    public func leave() {
        asking?.cancel()
        asking = nil
        leftFrom = nil
        problem = nil
    }
}
