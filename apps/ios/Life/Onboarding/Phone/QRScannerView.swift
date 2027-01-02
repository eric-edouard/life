import LifeUI
import SwiftUI
import UIKit
import VisionKit

/// Compact embedded live QR scanner preview for inline placement inside the onboarding Pair screen.
/// VisionKit's scanner runs while `isActive` and the view is on screen; a device without it shows a plain note.
struct InlineQRPreview: UIViewControllerRepresentable {
    static let isAvailable = true
    /// Whether this phone has what scanning needs, whatever he allowed.
    static var isSupported: Bool { DataScannerViewController.isSupported }
    let isActive: Bool
    let onCode: (String) -> Void
    var accepts: ((String) -> Bool)? = nil

    func makeUIViewController(context _: Context) -> CameraQRController {
        CameraQRController(onCode: onCode, accepts: accepts)
    }

    func updateUIViewController(_ uiViewController: CameraQRController, context _: Context) {
        uiViewController.setActive(isActive)
    }
}

final class CameraQRController: UIViewController, DataScannerViewControllerDelegate {
    private let onCode: (String) -> Void
    private let accepts: ((String) -> Bool)?
    private var scanner: DataScannerViewController?
    private var hasDeliveredValid = false
    private var lastRejectedAt: Date = .distantPast
    private var isActive = true
    private var isVisible = false

    init(onCode: @escaping (String) -> Void, accepts: ((String) -> Bool)?) {
        self.accepts = accepts
        self.onCode = onCode
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder _: NSCoder) { fatalError() }

    func setActive(_ active: Bool) {
        guard isActive != active else { return }
        isActive = active
        if active {
            hasDeliveredValid = false
            if isVisible { startScanning() }
        } else {
            scanner?.stopScanning()
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        guard DataScannerViewController.isSupported else {
            showNote()
            return
        }
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .accurate,
            recognizesMultipleItems: false, isHighlightingEnabled: true)
        scanner.delegate = self
        addChild(scanner)
        scanner.view.frame = view.bounds
        scanner.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(scanner.view)
        scanner.didMove(toParent: self)
        self.scanner = scanner
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        isVisible = true
        if isActive { startScanning() }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        isVisible = false
        scanner?.stopScanning()
    }

    /// Fails while the camera is denied or restricted: the pair screen's own camera pill handles that.
    private func startScanning() {
        guard DataScannerViewController.isAvailable, scanner?.isScanning == false else { return }
        try? scanner?.startScanning()
    }

    private func showNote() {
        let note = UILabel()
        note.text = "This device can’t scan a code."
        note.textColor = .white
        note.textAlignment = .center
        note.numberOfLines = 0
        note.frame = view.bounds
        note.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(note)
    }

    internal func dataScanner(
        _: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems _: [RecognizedItem]
    ) {
        receive(addedItems)
    }

    internal func dataScanner(
        _: DataScannerViewController, didUpdate updatedItems: [RecognizedItem], allItems _: [RecognizedItem]
    ) {
        receive(updatedItems)
    }

    private func receive(_ items: [RecognizedItem]) {
        for case .barcode(let code) in items {
            guard let raw = code.payloadStringValue else { continue }
            receive(raw)
        }
    }

    private func receive(_ raw: String) {
        guard isActive, !hasDeliveredValid else { return }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if accepts?(trimmed) ?? (URL(string: trimmed).flatMap { PairOffer(link: $0) } != nil) {
            hasDeliveredValid = true
            Haptics.play(.success)
            onCode(trimmed)
        } else if Date().timeIntervalSince(lastRejectedAt) > 1.5 {
            lastRejectedAt = Date()
            onCode(trimmed)
        }
    }
}
