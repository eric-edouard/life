import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

/// A video's play mark on its thumb: a white mark on clear glass, as Photos draws it. It sits on the picture, not the
/// page, so it is the same in both themes.
struct PlayDisc: View {
    var body: some View {
        Glyph(.play, size: Metrics.Chat.playDisc / 2).foregroundStyle(.white)
            .frame(width: Metrics.Chat.playDisc, height: Metrics.Chat.playDisc)
            .glassEffect(.clear, in: .circle)
            .environment(\.colorScheme, .dark)
            .accessibilityHidden(true)
    }
}
