import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// How far his message went, at its foot: one tick sent, two delivered, two in `ai` once read.
struct DeliveryTicks: View {
    let delivery: ChatMessage.Delivery

    var body: some View {
        let isRead = delivery == .read
        HStack(spacing: -Metrics.Spacing.xs * 1.5) {
            Glyph(.tick, size: Metrics.Chat.badge * 0.75)
            if delivery == .delivered || isRead { Glyph(.tick, size: Metrics.Chat.badge * 0.75) }
        }
        .foregroundStyle(isRead ? AnyShapeStyle(Palette.ai) : AnyShapeStyle(.foreground))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isRead ? GlanceCopy.read : delivery == .delivered ? PhoneCopy.delivered : GlanceCopy.sent)
    }
}
