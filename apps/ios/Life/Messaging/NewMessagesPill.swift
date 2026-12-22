import LifeUI
import SwiftUI
import UIKit

/// What waits below him at a chat's foot: "3 new", or Life's draft ("Draft ready").
struct NewMessagesPill: View {
    /// How many messages came since he left the foot; nil: a draft waits there.
    let count: Int?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Metrics.Spacing.xs) {
                Text(words).font(.lineStrong).monospacedDigit().contentTransition(.numericText())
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
        .accessibilityLabel(label)
        .accessibilityHint(count == nil ? "Goes to the draft" : "Goes to the newest")
    }

    private var words: String { count.map { "\($0) new" } ?? "Draft ready" }

    private var label: String {
        guard let count else { return words }
        return count == 1 ? "1 new message" : "\(count) new messages"
    }
}
