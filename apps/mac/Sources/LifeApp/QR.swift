import AppKit
import CoreImage.CIFilterBuiltins
import LifeAppWire
import LifeAppCore
import SwiftUI

/// The pairing code (the design's `.qr`): its squares crisp on the cream card, the quiet zone a camera needs.
struct QRCode: View {
    let image: CGImage

    var body: some View {
        Image(nsImage: NSImage(cgImage: image, size: NSSize(width: image.width, height: image.height)))
            .interpolation(.none)
            .resizable()
            .scaledToFit()
            .frame(width: Brand.Size.s148, height: Brand.Size.s148)
            .padding(Brand.Spacing.s10)
            .background(Brand.fg, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}

/// The pairing link as a QR code: the system's generator, its squares dark, so the page's cream shows between them (and
/// stays the quiet zone a camera needs).
enum QR {
    static func image(_ text: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let code = filter.outputImage,
            // The generator draws black squares on white; the white becomes nothing, so the page's cream shows between them.
            let drawn = CIContext().createCGImage(
                code.applyingFilter(
                    "CIFalseColor",
                    parameters: ["inputColor0": Brand.qrInk, "inputColor1": CIColor.clear]),
                from: code.extent)
        else { return nil }
        return drawn
    }
}
