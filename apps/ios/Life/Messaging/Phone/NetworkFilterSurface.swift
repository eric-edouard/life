import LifeUI
import SwiftUI

extension View {
    func networkFilterSurface(isOn: Bool) -> some View {
        glassEffect(isOn ? .regular.tint(Palette.fg).interactive() : .regular.interactive(), in: .circle)
    }
}
