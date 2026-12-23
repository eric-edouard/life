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
                Glyph(.arrowDown, size: Metrics.Chat.badge)
            }
            .foregroundStyle(Palette.fg)
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(minHeight: Metrics.disc)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        // The thread's own arrow-down glass (`RootView.scrollToBottomButton`; the owner, 23 Dec 2026).
        .glassEffect(.bar.interactive(), in: .capsule)
        .accessibilityLabel(label)
        .accessibilityHint(count == nil ? "Goes to the draft" : "Goes to the newest")
    }

    private var words: String { count.map { "\($0) new" } ?? GlanceCopy.draftReady }

    private var label: String {
        guard let count else { return words }
        return count == 1 ? "1 new message" : "\(count) new messages"
    }
}
