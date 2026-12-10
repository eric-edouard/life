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
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    let text: String
    let open: ChatOpen?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.alert, size: Metrics.Chat.badge)
                Text(text).font(.lineStrong).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
            }
            .fixedSize()
            if let open { ChatOpenLink(open: open) }
        }
    }
}
