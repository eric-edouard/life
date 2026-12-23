import CoreTransferable
import LifeUI
import UIKit
import WebKit

/// Takes a visual's picture (PNG) as he sees it at his tap, a part he opened included.
@MainActor @Observable
final class VisualCamera {
    enum Phase { case drawing, ready, failed }
    var phase: Phase = .drawing
    @ObservationIgnored weak var webView: WKWebView?

    /// On the page's own colour with room around it: the visual itself is see-through, and its words would vanish on
    /// another app's background.
    /// ponytail: a visual wider than the screen or past `RichVisualWebKit.maxHeight` gives the part in view.
    func picture() async throws -> UIImage {
        guard phase == .ready, let webView else { throw CocoaError(.fileReadUnknown) }
        let drawn = try await webView.takeSnapshot(configuration: nil)
        let traits = webView.traitCollection
        let format = UIGraphicsImageRendererFormat(for: traits)
        format.opaque = true
        let room = Metrics.Spacing.l
        let page = CGRect(x: 0, y: 0, width: drawn.size.width + 2 * room, height: drawn.size.height + 2 * room)
        return UIGraphicsImageRenderer(bounds: page, format: format).image { context in
            UIColor(Palette.bg).resolvedColor(with: traits).setFill()
            context.fill(page)
            drawn.draw(at: CGPoint(x: room, y: room))
        }
    }
}

extension VisualCamera {
    func png() async throws -> Data {
        guard let png = try await picture().pngData() else { throw CocoaError(.fileReadUnknown) }
        return png
    }
}

/// What the share sheet takes of a visual: its picture, made only once he picks where it goes.
struct VisualPicture: Transferable {
    let camera: VisualCamera
    let name: String

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .png) { visual in
            try await visual.camera.png()
        }
        .suggestedFileName { "\($0.name).png" }
    }
}
