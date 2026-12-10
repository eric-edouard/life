import LifeNavigation
import LifeTransport
import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

struct MediaTime: View {
    let time: String

    var body: some View {
        Text(time).font(.meta).monospacedDigit().foregroundStyle(.white)
            .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.optical)
            .pillFill(.black.opacity(Metrics.Opacity.faded))
            .padding(Metrics.Spacing.s)
    }
}
