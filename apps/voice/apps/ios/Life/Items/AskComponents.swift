import LifeWire
import LifeUI
import SwiftUI

// What Life puts to him, and what he sets: the ask card, a question's answers, a draft's quick edits, a settings
// block. Words go only on an ask's and a question's answers, a confirm's two choices and a draft's chips; every other
// control is a mark, or "Later".

/// An ask's answers: the recommended one filled and full width, the rest two to a row, "Later" first and once.
/// Long labels wrap. While one is busy,
/// it keeps its fill and its spinner and the others dim.

extension View {
    /// One of several answers while one is taken: the tapped one spins, then turns done; the others dim and wait.
    func answerPill(_ kind: PillStyle.Kind, isBusy: Bool, isDone: Bool, isDimmed: Bool) -> some View {
        buttonStyle(.pill(isDone ? .done : kind, size: .row, isBusy: isBusy))
            .opacity(isDimmed ? Metrics.Opacity.dim : 1)
            .animation(Motion.standard, value: isDimmed)
    }
}

/// A draft's quick edits (the card's `edits`): up to three chips under the draft, at its trailing edge, muted, then
/// `more` (the draft's own Change and Edit chips) in the same flow. A tapped edit's chip goes (`ItemRow`); the round
/// back arrow that would undo it needs the server (the lab's #1429). Its frame is the capsules', not their tap areas,
/// so the space around it is the space he sees.

extension EditChips where More == EmptyView {
    init(edits: [String], busy: String? = nil, pick: @escaping (String) -> Void = { _ in }) {
        self.init(edits: edits, busy: busy, pick: pick) { EmptyView() }
    }
}

/// Views in lines that wrap whole, each line flush right.
struct RightFlow: Layout {
    var spacing: CGFloat
    /// Between lines.
    var lineSpacing: CGFloat

    private func lines(_ subviews: Subviews, width: CGFloat) -> [[Int]] {
        var lines: [[Int]] = [[]]
        var x: CGFloat = 0
        for (i, view) in subviews.enumerated() {
            let w = view.sizeThatFits(.unspecified).width
            if x > 0, x + w > width { lines.append([]); x = 0 }
            lines[lines.count - 1].append(i)
            x += w + spacing
        }
        return lines
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        let rows = lines(subviews, width: width)
        var heights: [CGFloat] = []
        var widest: CGFloat = 0
        for row in rows {
            let sizes = row.map { subviews[$0].sizeThatFits(.unspecified) }
            heights.append(sizes.map(\.height).max() ?? 0)
            let total: CGFloat = sizes.map(\.width).reduce(0, +)
            widest = max(widest, total + spacing * CGFloat(max(row.count - 1, 0)))
        }
        let gaps: CGFloat = lineSpacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(
            width: proposal.width ?? widest, height: heights.reduce(0, +) + gaps)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in lines(subviews, width: bounds.width) {
            let sizes = row.map { subviews[$0].sizeThatFits(.unspecified) }
            var x = bounds.maxX - sizes.map(\.width).reduce(0, +) - spacing * CGFloat(max(row.count - 1, 0))
            for (i, size) in zip(row, sizes) {
                subviews[i].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += (sizes.map(\.height).max() ?? 0) + lineSpacing
        }
    }
}

/// Life's settings, no page: a block in its answer. Its rows act in place (a switch, a value pill), a green tick for a
/// second after one went through. Disabled (out of reach) its rows fade as one, notes included (`isFadedAsBlock`).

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

/// A setting's title, its green tick right after the words for 1.5 s once the change shows saved: `confirmed` when the
/// row's write says so (Life recorded the value on screen, never a value going back), else any change of `value`.
/// Out of reach (disabled) its block fades it with its control (`SettingsBlock`). The tick is "Saved" to VoiceOver,
/// announced as it shows, since it goes again.

/// A switch row: the title and its switch, and why Life refused his newest change of it, under them.

/// A value pill row outside `read_settings` (a network's draft notifications, a chat mark): the title and its choices
/// as Settings' pills (`ChoicePills`), what the choice does in one muted line under them when it isn't plain from its
/// name, and why Life refused his newest pick, under that.
