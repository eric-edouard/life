import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

/// A document the Mac never got, or a captioned photo or video Life can't show (a bare one is `MediaFailed`): the alert
/// mark, what went wrong on one line after it, and the app that holds it (`ChatOpenLink`) when there is one.
struct CouldntShow: View {

    let text: String
    let open: ChatOpen?
    var mark = Glyph.Mark.alert

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(mark, size: Metrics.Chat.badge)
                Text(text).font(.lineStrong).accessibleLineLimit()
            }
            .fixedSize()
            if let open { ChatOpenLink(open: open) }
        }
    }
}
