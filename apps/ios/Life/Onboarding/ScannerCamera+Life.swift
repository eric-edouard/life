import AVFoundation
import LifeOnboarding
import SwiftUI

extension ScannerCamera {
    convenience init() {
        self.init(
            read: { .now },
            ask: {
                if CameraAccess.now == .notAsked { _ = await AVCaptureDevice.requestAccess(for: .video) }
                return .now
            },
            openSettings: openAppSettings)
    }

    private static let settings = "Open iPhone Settings"

    /// The same button, in the same place: Settings once he refused.
    func title(_ scan: String) -> String { problem == .denied ? Self.settings : scan }

    /// `title`, as high as the higher of its two: in large text one wraps, and the button under it would move.
    func label(_ scan: String) -> some View { SteadyLabel(words: title(scan), others: titles(scan)) }
    func titles(_ scan: String) -> [String] { [scan, Self.settings] }

    var refusal: String? {
        switch problem {
        case .denied: "Life can’t use the camera. Allow it in iPhone Settings."
        case .restricted: "The camera is restricted on this \(DestinationCopy.device)."
        case .missing: "This \(DestinationCopy.device) can’t scan a code."
        case .unknown: "Life couldn’t check the camera. Try again."
        case .allowed, .notAsked, nil: nil
        }
    }
}

extension CameraAccess {
    fileprivate static var now: Self {
        guard InlineQRPreview.isSupported else { return .missing }
        return switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: .allowed
        case .notDetermined: .notAsked
        case .denied: .denied
        case .restricted: .restricted
        @unknown default: .unknown
        }
    }
}

/// A button's words that change, as high as the highest of them.
struct SteadyLabel: View {
    let words: String
    let others: [String]

    var body: some View {
        ZStack {
            ForEach(others, id: \.self) { Text($0).hidden() }
            Text(words)
        }
    }
}

extension View {
    /// Checks `camera` again when the app comes back, and ends its scan with this view. It resumes only on the
    /// page he left from.
    func resumesScan(_ camera: ScannerCamera, start: @escaping @MainActor () -> Void) -> some View {
        modifier(ResumesScan(camera: camera, start: start))
    }
}

private struct ResumesScan: ViewModifier {
    let camera: ScannerCamera
    let start: @MainActor () -> Void
    /// None in a preview.
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .onAppear { camera.front = { [door] in AnyHashable(door?.front) } }
            // A task, so after `RootView` has taken the link or notification that brought him back, and picked the tab.
            .task(id: scenePhase) {
                if scenePhase == .active, !Task.isCancelled { camera.returned(start: start) }
            }
            .onDisappear { camera.leave() }
    }
}
