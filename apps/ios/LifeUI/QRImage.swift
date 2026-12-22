import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct QRImage: View {
    public let text: String
    @State private var image: CGImage?
    public init(text: String) { self.text = text }

    public var body: some View {
        // A stack, not a `Group`: an empty `Group` has no view to run the task on, so the code never drew.
        ZStack {
            if let image {
                Image(decorative: image, scale: 1).interpolation(.none).resizable().scaledToFit()
                    .padding(Metrics.Spacing.s).background(
                        Palette.qrPaper, in: .rect(cornerRadius: Metrics.Radius.control))
            }
        }
        .task(id: text) { image = await ImageDecoding.qr(text) }
    }
}
