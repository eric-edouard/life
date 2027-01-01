import LifeUI
import SwiftUI
import UIKit

/// What waits below him at a chat's foot: "2 new messages", Life's draft ("Draft ready"), someone's reaction to a
/// message of his out of sight ("❤️ to your message"); with nothing new, the arrow down. In the Life thread, what Life
/// said since he last read it, and the arrow points to where it starts.
struct NewMessagesPill: View {
    enum Waiting: Equatable {
        case messages(Int)
        case unread(Int, isAbove: Bool)
        case reaction(String)
        case draft
        case nothing
    }

    let waiting: Waiting
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Metrics.Spacing.xs) {
                if let words {
                    Text(words).font(.lineStrong).monospacedDigit().contentTransition(.numericText())
                        .transition(.opacity)
                }
                // A reaction can be above him: no arrow says which way.
                if !isReaction { Glyph(isAbove ? .send : .arrowDown, size: words == nil ? 18 : Metrics.Chat.badge) }
            }
            .foregroundStyle(Palette.fg)
            .padding(.horizontal, words == nil ? Metrics.Spacing.zero : Metrics.Spacing.l)
            .frame(minWidth: Metrics.disc, minHeight: Metrics.disc)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassEffect(.bar.interactive(), in: .capsule)
        .accessibilityLabel(words ?? "Scroll to bottom")
        .accessibilityHint(hint)
    }

    private var isReaction: Bool { if case .reaction = waiting { true } else { false } }

    private var isAbove: Bool { if case .unread(_, isAbove: true) = waiting { true } else { false } }

    private var words: String? {
        switch waiting {
        case .messages(1), .unread(1, _): "1 new message"
        case .messages(let count), .unread(let count, _): "\(count) new messages"
        case .reaction(let key): "\(key) to your message"
        case .draft: GlanceCopy.draftReady
        case .nothing: nil
        }
    }

    private var hint: String {
        switch waiting {
        case .messages, .nothing: "Goes to the newest"
        case .unread: "Goes to where you left off"
        case .reaction: "Goes to the message"
        case .draft: "Goes to the draft"
        }
    }
}
