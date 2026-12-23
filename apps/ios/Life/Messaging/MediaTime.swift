import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

/// A message's time on its picture (a bare photo, a video, a sticker), as WhatsApp lays it: white on a dark capsule in
/// the corner. It sits on the picture, not the page, so it is the same in both themes.
struct MediaTime: View {
    let time: String

    var body: some View {
        Text(time).font(.meta).monospacedDigit().foregroundStyle(.white)
            .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.optical)
            .pillFill(.black.opacity(Metrics.Opacity.faded))
            .padding(Metrics.Spacing.s)
    }
}
