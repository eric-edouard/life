import LifeNavigation
import LifeTransport
import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

struct CouldntShow: View {

    let text: String
    let open: ChatOpen?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.alert, size: Metrics.Chat.badge)
                Text(text).font(.lineStrong).accessibleLineLimit()
            }
            .fixedSize()
            if let open { ChatOpenLink(open: open) }
        }
    }
}
