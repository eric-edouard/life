import SwiftUI

/// Tactile press feedback for pills and compact icon buttons: subtle spring compression under the thumb.
public struct SpringPressStyle: ButtonStyle {
    public var pressedScale: CGFloat

    public init(pressedScale: CGFloat = 0.94) { self.pressedScale = pressedScale }

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? pressedScale : 1)
            .opacity(configuration.isPressed ? 0.86 : 1)
            .motion(Motion.pillPress, value: configuration.isPressed)
    }
}
