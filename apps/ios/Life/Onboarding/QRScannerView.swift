import AVFoundation
import SwiftUI
import UIKit
import Synchronization

/// Compact embedded live QR scanner preview for inline placement inside the onboarding Pair screen.
/// Runs `AVCaptureSession` on a dedicated serial queue and automatically stops when `isActive` is false or view disappears.
struct InlineQRPreview: UIViewControllerRepresentable {
    let isActive: Bool
    let onCode: (String) -> Void

    func makeUIViewController(context: Context) -> CameraQRController {
        CameraQRController(onCode: onCode)
    }

    func updateUIViewController(_ uiViewController: CameraQRController, context: Context) {
        uiViewController.setActive(isActive)
    }
}

/// Serial-queue worker owning `AVCaptureSession` off the main actor so Swift 6 strict concurrency stays warning-free.
nonisolated private final class QRSessionWorker: NSObject, AVCaptureMetadataOutputObjectsDelegate, Sendable {
    private let session = Mutex(AVCaptureSession())
    private let queue = DispatchQueue(label: "com.ericedouard.life.qr-session")
    private let onRawCode: @MainActor @Sendable (String) -> Void

    init(onRawCode: @escaping @MainActor @Sendable (String) -> Void) {
        self.onRawCode = onRawCode
        super.init()
    }

    func makePreviewLayer() -> AVCaptureVideoPreviewLayer {
        session.withLock { AVCaptureVideoPreviewLayer(session: $0) }
    }

    func configure() {
        queue.async { [weak self] in
            guard let self else { return }
            self.session.withLock { session in
                configure(session)
            }
        }
    }

    private func configure(_ session: AVCaptureSession) {
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        if session.canSetSessionPreset(.hd1920x1080) {
            session.sessionPreset = .hd1920x1080
        }
        guard
            let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
                ?? AVCaptureDevice.default(for: .video),
            let input = try? AVCaptureDeviceInput(device: device),
            session.canAddInput(input)
        else { return }
        session.addInput(input)

        // Tune focus and gentle zoom so desktop-screen QR codes lock on smoothly from comfortable arm's length.
        do {
            try device.lockForConfiguration()
            if device.isFocusModeSupported(.continuousAutoFocus) {
                device.focusMode = .continuousAutoFocus
            }
            if device.isAutoFocusRangeRestrictionSupported {
                device.autoFocusRangeRestriction = .near
            }
            if device.isSmoothAutoFocusSupported {
                device.isSmoothAutoFocusEnabled = true
            }
            let gentleZoom = min(CGFloat(1.6), device.activeFormat.videoMaxZoomFactor)
            if gentleZoom > 1.0 {
                device.videoZoomFactor = gentleZoom
            }
            device.unlockForConfiguration()
        } catch {}

        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: self.queue)
        if output.availableMetadataObjectTypes.contains(.qr) {
            output.metadataObjectTypes = [.qr]
        }
    }

    func start() {
        queue.async { [weak self] in
            guard let self else { return }
            self.session.withLock { session in
                if !session.isRunning { session.startRunning() }
            }
        }
    }

    func stop() {
        queue.async { [weak self] in
            guard let self else { return }
            self.session.withLock { session in
                if session.isRunning { session.stopRunning() }
            }
        }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard
            let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
            let value = object.stringValue
        else { return }
        let deliver = onRawCode
        Task { @MainActor in
            deliver(value)
        }
    }
}

final class CameraQRController: UIViewController {
    private let onCode: (String) -> Void
    private var worker: QRSessionWorker?
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var hasDeliveredValid = false
    private var lastRejectedAt: Date = .distantPast
    private var isActive = true
    private var isVisible = false

    init(onCode: @escaping (String) -> Void) {
        self.onCode = onCode
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func setActive(_ active: Bool) {
        guard isActive != active else { return }
        isActive = active
        if active {
            hasDeliveredValid = false
            if isVisible { worker?.start() }
        } else {
            worker?.stop()
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        let worker = QRSessionWorker { [weak self] raw in
            self?.receive(raw)
        }
        self.worker = worker

        let layer = worker.makePreviewLayer()
        layer.videoGravity = .resizeAspectFill
        layer.frame = view.bounds
        view.layer.addSublayer(layer)
        previewLayer = layer

        worker.configure()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        isVisible = true
        if isActive { worker?.start() }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        isVisible = false
        worker?.stop()
    }

    private func receive(_ raw: String) {
        guard isActive, !hasDeliveredValid else { return }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = URL(string: trimmed), PairOffer(link: url) != nil {
            hasDeliveredValid = true
            let generator = UINotificationFeedbackGenerator()
            generator.notificationOccurred(.success)
            onCode(trimmed)
        } else if Date().timeIntervalSince(lastRejectedAt) > 1.5 {
            lastRejectedAt = Date()
            onCode(trimmed)
        }
    }
}
