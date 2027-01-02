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

    /// The same button, in the same place: Settings once he refused.
    func title(_ scan: String) -> String { problem == .denied ? "Open iPhone Settings" : scan }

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

extension View {
    /// Checks `camera` again when the app comes back, and ends its scan with this view.
    func resumesScan(_ camera: ScannerCamera, start: @escaping () -> Void) -> some View {
        modifier(ResumesScan(camera: camera, start: start))
    }
}

private struct ResumesScan: ViewModifier {
    let camera: ScannerCamera
    let start: () -> Void
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .onChange(of: scenePhase) { if scenePhase == .active { camera.returned(start: start) } }
            .onDisappear { camera.leave() }
    }
}
