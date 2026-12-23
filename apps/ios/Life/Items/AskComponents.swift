import LifeWire
import LifeUI
import SwiftUI

// What Life puts to him, and what he sets: the ask card, a question's answers, a draft's quick edits, a settings
// block. Words go only on an ask's and a question's answers, a confirm's two choices and a draft's chips; every other
// control is a mark, or "Later".

extension View {
    /// One of several answers while one is taken: the tapped one spins, then turns done; the others dim and wait.
    func answerPill(
        _ kind: PillStyle.Kind, size: PillStyle.Size = .row, isBusy: Bool, isDone: Bool, isDimmed: Bool
    ) -> some View {
        buttonStyle(.pill(isDone ? .done : kind, size: size, isBusy: isBusy))
            .opacity(isDimmed ? Metrics.Opacity.dim : 1)
            .animation(Motion.standard, value: isDimmed)
    }
}

extension EnvironmentValues {
    /// Inside rows fading as one while disabled (`fadedAsBlock`): each piece keeps its full colour, so the whole fades
    /// evenly and a chosen value or an on switch still reads as chosen.
    @Entry var isFadedAsBlock = false
}

extension View {
    /// Fades these rows as one block, at `Metrics.Opacity.faded`, when `isFaded`; their pieces don't fade again.
    func fadedAsBlock(_ isFaded: Bool) -> some View {
        environment(\.isFadedAsBlock, isFaded).compositingGroup().opacity(isFaded ? Metrics.Opacity.faded : 1)
    }
}
