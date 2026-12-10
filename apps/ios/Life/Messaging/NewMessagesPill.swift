import LifeWire
import LifeUI
import SwiftUI
import UIKit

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
            .glassEffect(.regular.interactive(), in: .capsule)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(count == 1 ? "1 new message" : "\(count) new messages")
        .accessibilityHint("Goes to the newest")
    }
}
