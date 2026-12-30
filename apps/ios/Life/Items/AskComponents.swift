import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

// What Life puts to him, and what he sets: the ask card, a question's answers, a draft's quick edits, a settings
// block. Words go only on an ask's and a question's answers, a confirm's two choices and a draft's chips; every other
// control is a mark, or "Later".

extension View {
    /// One of several answers while one is taken: the tapped one spins, then turns done; the others fade out and keep
    /// their room so nothing around them moves.
    func answerPill(
        _ kind: PillStyle.Kind, size: PillStyle.Size = .row, isBusy: Bool, busyStatus: String? = nil, isDone: Bool,
        isDimmed: Bool
    ) -> some View {
        buttonStyle(.pill(isDone ? .done : kind, size: size, isBusy: isBusy, busyStatus: busyStatus))
            .opacity(isDimmed ? 0 : 1)
            .accessibilityHidden(isDimmed)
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
    /// Short-circuits when not faded to avoid an unnecessary offscreen `.compositingGroup()` GPU pass.
    @ViewBuilder func fadedAsBlock(_ isFaded: Bool) -> some View {
        if isFaded {
            environment(\.isFadedAsBlock, true).compositingGroup().opacity(Metrics.Opacity.faded)
        } else {
            self
        }
    }

    /// Reports card visibility to `ThreadRequests` only when rendered inside the main thread, avoiding wasted
    /// per-frame `.onScrollVisibilityChange` observers on Matter pages and overlays.
    @ViewBuilder func trackThreadCardVisibility(
        _ ref: String, row: UUID, isInThread: Bool, cards: ThreadRequests
    ) -> some View {
        if isInThread {
            onScrollVisibilityChange(threshold: 0.5) { cards.show(ref, row: row, isShown: $0) }
                .onDisappear { cards.show(ref, row: row, isShown: false) }
        } else {
            self
        }
    }
}
