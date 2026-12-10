import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct ThreadItemRow<Detail: View>: View {
    let title: String
    let state: ItemState
    var icon = Glyph.Mark.doc
    /// A person's face, when someone asks; the `icon` mark otherwise.
    var face: ItemFace?
    /// What the row says under its title: "Jade · today", "Later · 9:00", why it went out of date.
    var line: String?
    var isOpen = false
    /// It has a card to unfold: the chevron. A row whose tap does something else (asks again) has none.
    var canFold = true
    var isInteractive = true
    /// Shown on its own (an ask Life brought, the one ask of an answer): open, it is one dark card.
    var isAlone = false
    let toggle: () -> Void
    @ViewBuilder var detail: Detail
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize
    private var isLargeText: Bool { typeSize > .large }
    private var isCard: Bool { isAlone && isOpen }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.s) {
                if isInteractive {
                    Button(action: toggle) { header }
                        .buttonStyle(.plain)
                        .accessibilityValue(
                            [
                                state == .stopped ? GlanceCopy.stopped : nil,
                                canFold && !isCard ? (isOpen ? "Expanded" : "Collapsed") : nil,
                            ].compactMap { $0 }.joined(separator: ", ")
                        )
                        .accessibilityHint(canFold && !isCard ? (isOpen ? "Folds" : "Unfolds") : "")
                } else {
                    header
                }
            }
            if isOpen {
                if isCard {
                    detail
                } else {
                    // The card unfolds under the row, on the wash (the prototype's `.a-unf .s-card`).
                    detail.padding(Metrics.Spacing.content).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Palette.wash, in: .rect(cornerRadius: Metrics.Radius.sheet))
                }
            }
        }
        .opacity(state == .outdated ? Metrics.Opacity.faded : 1)
        // 10 pt above and below a row, so a two-line title has room; alone and open, one dark card (v3's `.s-card`).
        .padding(isCard ? Metrics.Spacing.content : Metrics.Spacing.zero).padding(
            .vertical, isCard ? Metrics.Spacing.zero : Metrics.Spacing.row
        )
        .background(isCard ? Palette.card : .clear, in: .rect(cornerRadius: Metrics.Radius.sheet))
        .motion(Motion.standard, value: state.kind).motion(Motion.standard, value: line)
        .washes(on: state.kind)
    }

    private var header: some View {
        HStack(spacing: Metrics.Spacing.m) {
            ItemDisc(face: face, icon: icon, isExpanded: isOpen)
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                // Two lines at most on the row, ending "…" (the prototype's `rows2`); whole once open.
                // Past the default text sizes both wrap whole, so no words are cut.
                Text(title).font(isOpen ? .header : .rowTitle).multilineTextAlignment(.leading)
                    .lineLimit(isOpen || isLargeText ? nil : 2)
                // The line under it stays one line, ending "…".
                lineView.lineLimit(isLargeText ? nil : 1)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if canFold, !isCard {
                Glyph(.fold, size: 18).foregroundStyle(Palette.muted).rotationEffect(
                    .degrees(isOpen ? 0 : 180))
            }
        }
        .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
    }

    @ViewBuilder private var lineView: some View {
        switch state {
        case .underWay(let progress, let estimate):
            HStack(spacing: Metrics.Spacing.s) {
                StillRing(progress: progress, size: Metrics.pieSmall)
                Text(estimate ?? UICopy.underWay).font(.line).foregroundStyle(Palette.muted)
            }
        case .undone(let outcome):
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.tick, size: 13).foregroundStyle(Palette.ok)
                Text(outcome).font(.line).foregroundStyle(Palette.muted)
            }
        case .queued:
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.clock, size: 13).accessibilityHidden(true)
                Text(line ?? UICopy.queued)
            }.font(.line).foregroundStyle(Palette.muted)
        case .stopped: Text(GlanceCopy.stopped).font(.line).foregroundStyle(Palette.muted)
        case .looking:
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small).foregroundStyle(Palette.muted)
                Text(line ?? GlanceCopy.looking).font(.line).foregroundStyle(Palette.muted)
            }
        case .settled:
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.tick, size: 13).foregroundStyle(Palette.ok)
                    .accessibilityLabel(UICopy.settled)
                if let line { Text(line).font(.line).foregroundStyle(Palette.muted) }
            }
        default: if let line { Self.coral(line).font(.line).foregroundStyle(Palette.muted).contentTransition(.opacity) }
        }
    }

    /// "Jade · today": the day is coral when it is today or tonight (owner, 26 Nov 2026).
    private static func coral(_ line: String) -> Text {
        line.components(separatedBy: " · ").enumerated().reduce(Text(verbatim: "")) { all, part in
            let (i, word) = part
            let piece = ["today", "tonight"].contains(word) ? Text(word).foregroundStyle(Palette.flag) : Text(word)
            return Text("\(all)\(i > 0 ? Text(" · ") : Text(verbatim: ""))\(piece)")
        }
    }
}
