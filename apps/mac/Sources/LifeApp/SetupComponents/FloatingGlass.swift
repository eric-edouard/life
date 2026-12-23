import SwiftUI

extension View {
    /// Liquid Glass under a control that floats over what scrolls or moves; the plain tint before macOS 26.
    func floatingGlass(in shape: some Shape, isControl: Bool = true) -> some View {
        modifier(FloatingGlass(shape: shape, isControl: isControl))
    }

    /// Pins a bar on top, over the rows that scroll under it.
    @ViewBuilder func floatingTopBar(@ViewBuilder _ bar: () -> some View) -> some View {
        if #available(macOS 26, *) {
            safeAreaBar(edge: .top, spacing: 0, content: bar)
        } else {
            safeAreaInset(edge: .top, spacing: 0, content: bar)
        }
    }
}

private struct FloatingGlass<Outline: Shape>: ViewModifier {
    let shape: Outline
    let isControl: Bool

    func body(content: Content) -> some View {
        if #available(macOS 26, *) {
            content.contentShape(shape).glassEffect(isControl ? .regular.interactive() : .regular, in: shape)
        } else {
            content.background(Brand.tint, in: shape).contentShape(shape)
        }
    }
}
