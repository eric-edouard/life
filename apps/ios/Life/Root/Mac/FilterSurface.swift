import LifeUI
import SwiftUI

extension View {
    // Catalyst drops the glass tint in an inactive window, leaving the inverse label unreadable.
    func filterSurface(isOn: Bool, in shape: some Shape) -> some View {
        background(isOn ? Palette.fg : Color.clear, in: shape)
            .glassEffect(isOn ? .regular.tint(Palette.fg).interactive() : .regular.interactive(), in: shape)
    }
}
