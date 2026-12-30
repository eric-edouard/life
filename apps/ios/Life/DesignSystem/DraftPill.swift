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
    /// What it does is open in the field: filled, off or not.
    var isOn: Bool = false
    /// A whole screen's answer, its label as wide as its place (`TranslationReviewOverlay`).
    var isLarge: Bool = false
    /// Running in place: keeps its exact size, place and colour with a centred spinner.
    var isBusy: Bool = false
    /// Confirmed in place: turns calm sage with a centred tick and no word.
    var isDone: Bool = false
    @Environment(\.isEnabled) private var isEnabled: Bool

    func makeBody(configuration: Configuration) -> some View {
        let isActive = isBusy || isDone || isEnabled
        configuration.label
            .font(isLarge ? .bodyStrong : .lineStrong).accessibleLineLimit(1, accessibility: 1)
            .opacity(isBusy || isDone ? 0.001 : 1)
            .overlay {
                if isDone {
                    Glyph(.tick, size: 14).accessibilityHidden(true).transition(.opacity)
                } else if isBusy {
                    Spinner(size: .small).transition(.opacity)
                }
            }
            .foregroundStyle(
                isDone ? Palette.on : isOn ? Palette.bg : isActive ? filled?.text ?? Palette.fg : Palette.muted
            )
            .padding(.horizontal, isRound ? Metrics.Spacing.zero : Metrics.Spacing.content)
            .frame(minWidth: Metrics.chip, minHeight: isLarge ? Metrics.askDisc : Metrics.chip)
            .glassEffect(glass.interactive(isEnabled), in: .capsule)
            .glassEffectTransition(.materialize)
            .motion(Motion.standard, value: isEnabled)
            .motion(Motion.standard, value: isOn)
            .motion(Motion.standard, value: isBusy)
            .motion(Motion.standard, value: isDone)
            // The room a round mark's target keeps around it, so every gap in the row is the same.
            .padding(.leading, isRound || isLarge ? Metrics.Spacing.zero : Self.margin)
            .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget).contentShape(.rect)
            .allowsHitTesting(!isBusy && !isDone)
    }

    private var glass: Glass {
        if isDone { return .regular.tint(Palette.ok) }
        if isOn { return .regular.tint(Palette.fg) }
        guard isBusy || isEnabled, let filled else { return .bar }
        return .regular.tint(filled.sentTint)
    }
}
