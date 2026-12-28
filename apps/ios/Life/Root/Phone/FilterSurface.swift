import LifeUI
import SwiftUI

extension View {
    func filterSurface(isOn: Bool, in shape: some Shape) -> some View {
        glassEffect(isOn ? .regular.tint(Palette.fg).interactive() : .regular.interactive(), in: shape)
    }

    @ViewBuilder func chipScrollFade(phoneMask: Bool = false) -> some View {
        if phoneMask {
            mask { Rectangle().padding(.vertical, -Metrics.Spacing.xl) }
        } else {
            self
        }
    }
}
