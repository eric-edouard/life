import LifeNavigation
import LifeTransport
import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

struct PlayDisc: View {
    var body: some View {
        Glyph(.play, size: Metrics.Chat.playDisc / 2).foregroundStyle(.white)
            .frame(width: Metrics.Chat.playDisc, height: Metrics.Chat.playDisc)
            .glassEffect(.clear, in: .circle)
            .environment(\.colorScheme, .dark)
            .accessibilityHidden(true)
    }
}
