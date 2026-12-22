import LifeUI
import SwiftUI

/// A day's name as a section's header: in its place between days always; pinned at the top, only while the page moves,
/// fading once it rests, so it never sits on the message under it (as WhatsApp's floats).
struct DayPill: View {
    let day: String
    /// The visible top: a header held there is pinned.
    let visibleTop: VisibleTop
    let isScrolling: Bool
    /// Its top in the content's space (`content`, the chat's content).
    @State private var top: CGFloat = .infinity
    static let content = "chatContent"

    private var isPinned: Bool { top <= visibleTop.minY + 1 }

    var body: some View {
        DateSeparator(day: day)
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.frame(in: .named(Self.content)).minY
            } action: { minY in
                top = minY
            }
            .opacity(isPinned && !isScrolling ? 0 : 1)
            .animation(Motion.standard.delay(isScrolling ? 0 : 0.8), value: isPinned && !isScrolling)
    }
}

/// The chat's visible top in its content's space, new every scroll frame: only day pills read it, not the page.
@Observable final class VisibleTop { var minY: CGFloat = 0 }
