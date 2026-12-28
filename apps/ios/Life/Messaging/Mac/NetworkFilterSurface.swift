import LifeUI
import SwiftUI

extension View {
    // Catalyst drops the glass tint in an inactive window, leaving the inverse label unreadable.
    @ViewBuilder func networkFilterSurface(isOn: Bool) -> some View {
        if isOn { background(Palette.fg, in: .circle) } else { glassEffect(.regular.interactive(), in: .circle) }
    }
}
