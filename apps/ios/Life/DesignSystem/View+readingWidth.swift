import LifeUI
import SwiftUI

private struct ReadingWidthModifier: ViewModifier {
    @Environment(\.readingWidth) private var readingWidth

    func body(content: Content) -> some View {
        content
            .frame(maxWidth: readingWidth)
            .frame(maxWidth: .infinity)
    }
}

extension View {
    /// Fills the available width inside the screen's own safe-area and gutter margins (folded phone, unfolded Duo
    /// portrait, and landscape), capped and centered within `readingWidth` on wide Mac Catalyst windows.
    func readingWidth() -> some View {
        modifier(ReadingWidthModifier())
    }
}
