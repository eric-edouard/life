import LifeUI
import SwiftUI

extension View {
    /// Fills the available width inside the screen's own safe-area and gutter margins (folded phone, unfolded Duo
    /// portrait, and landscape).
    func readingWidth() -> some View {
        frame(maxWidth: .infinity)
    }
}
