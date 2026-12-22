import LifeUI
import SwiftUI
import UIKit

/// "3 new" on a chat page while he reads above its newest messages (23 Nov pick): a glass capsule over the page's foot,
/// its tap going down to the newest. The page's one overlay.
struct NewMessagesPill: View {
    let count: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Metrics.Spacing.xs) {
                Text("\(count) new").font(.lineStrong).monospacedDigit().contentTransition(.numericText())
                Glyph(.fold, size: Metrics.Chat.badge * 0.75).rotationEffect(.degrees(180))
            }
            .foregroundStyle(Palette.fg)
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(minHeight: Metrics.chip)
            .glassEffect(.overContent.interactive(), in: .capsule)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(count == 1 ? "1 new message" : "\(count) new messages")
        .accessibilityHint("Goes to the newest")
    }
}
