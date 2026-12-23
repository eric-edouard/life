import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

/// A photo or video Life can't show, as its own tile (the loading tile's shape and fill, in both themes): its mark
/// struck through, a short line that wraps, its time, and the app that holds it (`ChatOpenLink`) when there is one.
struct MediaFailed: View {
    let isVideo: Bool
    let text: String
    let open: ChatOpen?
    var time: String?
    let radius: CGFloat
    /// Drawn inside a picture's tile (`ChatTile`), which sets its size and fill; alone, its own box.
    var isInTile = false

    var body: some View {
        if isInTile {
            content.padding(Metrics.Spacing.s).minimumScaleFactor(0.8)
        } else {
            content
                .padding(Metrics.Spacing.m)
                .frame(width: Metrics.Chat.thumb * 0.75)
                .frame(minHeight: Metrics.Chat.thumb * 0.5)
                .background(Palette.tint, in: .rect(cornerRadius: max(radius, Metrics.Radius.control)))
        }
    }

    private var content: some View {
        VStack(spacing: Metrics.Spacing.s) {
            Glyph(isVideo ? .playOff : .photo, size: Metrics.Chat.playDisc / 2)
            Text(text).font(.meta).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            if let open { ChatOpenLink(open: open) }
            if let time { Text(time).font(.meta).monospacedDigit().frame(maxWidth: .infinity, alignment: .trailing) }
        }
        .foregroundStyle(Palette.muted)
        .accessibilityElement(children: .combine)
    }
}
