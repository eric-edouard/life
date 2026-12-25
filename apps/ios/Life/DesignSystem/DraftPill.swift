import LifeUI
import SwiftUI

/// One of a draft's answers: a small glass capsule inside its 44 pt target (the owner, 23 Dec 2026), the bars' own
/// glass, or Send's in the network's colour. The glass answers his touch itself. Off, its words dim and Send's colour
/// goes, never the glass's opacity (glass fades to a flat pane).
struct DraftPill: ButtonStyle {
    static let margin: CGFloat = (Metrics.tapTarget - Metrics.chip) / 2
    var filled: ChatLook?
    /// A mark alone, in a circle: all but Send (the owner, 23 Dec 2026).
    var isRound: Bool = false
    /// A whole screen's answer, its label as wide as its place (`TranslationReviewOverlay`).
    var isLarge: Bool = false
    @Environment(\.isEnabled) private var isEnabled: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(isLarge ? .bodyStrong : .lineStrong).accessibleLineLimit(1, accessibility: 1)
            .foregroundStyle(isEnabled ? filled?.text ?? Palette.fg : Palette.muted)
            .padding(.horizontal, isRound ? Metrics.Spacing.zero : Metrics.Spacing.content)
            .frame(minWidth: Metrics.chip, minHeight: isLarge ? Metrics.askDisc : Metrics.chip)
            .glassEffect(glass.interactive(isEnabled), in: .capsule)
            .glassEffectTransition(.materialize)
            .motion(Motion.standard, value: isEnabled)
            // The room a round mark's target keeps around it, so every gap in the row is the same.
            .padding(.leading, isRound || isLarge ? Metrics.Spacing.zero : Self.margin)
            .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget).contentShape(.rect)
    }

    private var glass: Glass {
        guard isEnabled, let filled else { return .bar }
        return .regular.tint(filled.sentTint)
    }
}
