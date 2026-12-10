import LifeUI
import SwiftUI

extension View {
    /// One row of a list on the page (decision 98, rule 17; no card around a list since 22 Nov): at least
    /// `Metrics.listRow` high, a `line` hairline above every row but the group's first, inset by the gutter
    /// (`Metrics.gutter`, as the frames draw it); the open row lit with `pick`. Rows of one group stack with no gap; a
    /// label or a gap starts the next. The same in a `List` row (its swipe actions and letter index kept) as in a stack. A row he taps
    /// takes it as its button style (`.buttonStyle(.groupedRow(…))`), so the whole 60 is the tap.
    func groupedRow(isChosen: Bool = false, isPressed: Bool = false) -> some View {
        // The lit container: the card radius on every corner, a little wider than the row's text and 2 off the hairlines.
        let lit = RoundedRectangle(cornerRadius: Metrics.Radius.block)
        return frame(minHeight: Metrics.listRow).contentShape(.rect)
            .background {
                lit.fill(Palette.glass).padding(.horizontal, -Metrics.Spacing.xs * 2).padding(
                    .vertical, Metrics.Spacing.xs / 2
                )
                .opacity(isChosen || isPressed ? 1 : 0)
            }
            .padding(.horizontal, Metrics.gutter)
            .motion(Motion.standard, value: isChosen)
            .motion(Motion.standard, value: isPressed)
            .accessibilityAddTraits(isChosen ? .isSelected : [])
    }
}
