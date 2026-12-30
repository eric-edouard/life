import SwiftUI

/// Native Liquid Glass only. System bars keep the system's glass; these cover the glass the app draws itself, Close
/// included (`clearClose`). Group neighbouring glass in a `GlassEffectContainer` so the pieces sample each other, and use
/// `.buttonStyle(.glass)` with `.buttonBorderShape(.circle)` for round secondary controls.
extension Glass {
    /// The bars and the composer (the field, the top bar and what sits on them): one light glass, a
    /// touch lighter than the page with a thin edge, what passes under it blurred out of reading, as Claude's composer
    /// (owner, 18 Dec 2026: "clear but slight glass composer").
    public static var bar: Glass { .regular.tint(Palette.bg.opacity(Metrics.Opacity.barTint)) }
    /// `bar` where its own words are read over the chat's (a live conversation, the unread pill): what passes under it is a
    /// colour, never letters.
    public static var overWords: Glass { .regular.tint(Palette.bg.opacity(Metrics.Opacity.overWordsTint)) }
    /// A control that sits on a flat page with nothing passing under it (Settings' selector and its ask pill): a little
    /// ink in the glass, or it would vanish.
    public static var control: Glass { .regular.tint(Palette.tint) }
}

extension View {
    /// `Glass.bar` in the given shape.
    public func barGlass(in shape: some Shape) -> some View {
        glassEffect(.bar, in: shape)
    }

    /// A card on an ask's page (the amount, the bank details, a link): clear Liquid Glass, the page showing through
    /// (owner, 6 Dec 2026), never a solid tile.
    public func cardGlass() -> some View {
        glassEffect(.clear, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}
