import LifeNavigation
import LifeTransport
import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

struct MediaFailed: View {
    let isVideo: Bool
    let text: String
    let open: ChatOpen?
    var time: String?
    let radius: CGFloat

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            Glyph(isVideo ? .playOff : .photo, size: Metrics.Chat.playDisc / 2)
            Text(text).font(.meta).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            if let open { ChatOpenLink(open: open) }
            if let time { Text(time).font(.meta).monospacedDigit().frame(maxWidth: .infinity, alignment: .trailing) }
        }
        .foregroundStyle(Palette.muted)
        .padding(Metrics.Spacing.m)
        .frame(width: Metrics.Chat.thumb * 0.75)
        .frame(minHeight: Metrics.Chat.thumb * 0.5)
        .background(Palette.tint, in: .rect(cornerRadius: max(radius, Metrics.Radius.control)))
        .accessibilityElement(children: .combine)
    }
}
