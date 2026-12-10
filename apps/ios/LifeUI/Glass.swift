import SwiftUI

/// Native Liquid Glass only. Bars and toolbar buttons get glass from the system; these cover the floating controls
/// the app draws itself. Group neighbouring glass in a `GlassEffectContainer` so the pieces sample each other, and
/// use `.buttonStyle(.glass)` with `.buttonBorderShape(.circle)` for round secondary controls.
extension View {
    /// A floating bar or control (the selection bar, the mini player).
    public func floatingGlass(in shape: some Shape = Capsule()) -> some View {
        glassEffect(.regular, in: shape)
    }

    /// A card on an ask's page (the amount, the bank details, a link): clear Liquid Glass, the page showing through
    /// (owner, 6 Dec 2026), never a solid tile.
    public func cardGlass() -> some View {
        glassEffect(.clear, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}
