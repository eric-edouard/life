import LifeUI
import SwiftUI

/// Tactile press feedback for pills and compact icon buttons: subtle spring compression under the thumb.
struct SpringPressStyle: ButtonStyle {
    var pressedScale: CGFloat = 0.94

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? pressedScale : 1)
            .opacity(configuration.isPressed ? 0.86 : 1)
            .motion(Motion.pillPress, value: configuration.isPressed)
    }
}
