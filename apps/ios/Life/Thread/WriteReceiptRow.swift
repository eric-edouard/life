import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// A receipt for this reply's confirmed writes, above the answer, folding past `inlineChangesCap`: each its words with
/// a green tick, a link to the exact thing it changed when one opens, else plain. All text is literal.
struct WriteReceiptRow: View {
    static let inlineChangesCap = 3
    private static let iconWidth: CGFloat = 17
    private static let detailSize: CGFloat = 14
    private static let closedAngle = 90.0
    private static let openAngle = 180.0

    let receipt: MemoryReceipt
    @Environment(LifeReachability.self) private var reachability: LifeReachability?
    @Environment(LifeSettingsActions.self) private var settingsActions: LifeSettingsActions?
    @Environment(ReadStore<InstructionsView>.self) private var instructions: ReadStore<InstructionsView>?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(Toasts.self) private var toasts: Toasts?
    @Environment(\.openURL) private var openURL
    @State private var isExpanded = false
    /// The instruction being looked up, its row faded until it opens.
    @State private var opening: String?
    @ScaledMetric(relativeTo: .footnote) private var tickDrop: CGFloat = 1.5

    private var hiddenCount: Int { max(0, receipt.rows.count - Self.inlineChangesCap) }

    var body: some View {
        if !receipt.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                let shown = isExpanded ? receipt.rows[...] : receipt.rows.prefix(Self.inlineChangesCap)
                ForEach(Array(shown.enumerated()), id: \.offset) { _, row in
                    if let destination = row.destination {
                        ChatLinkRow(
                            title: row.title, marker: .confirmed, face: .mark(.tick),
                            isFaded: opening != nil && opening == row.ref, detail: row.detail
                        ) { open(destination) }
                    } else {
                        plainLine(row.title)
                    }
                }
                if hiddenCount > 0 { toggle }
            }
            .task {
                guard ProcessInfo.processInfo.arguments.contains("-e2eShoot"),
                    let saved = receipt.rows.first(where: { $0.savedWords != nil && $0.title.contains("window") }),
                    let destination = saved.destination
                else { return }
                try? await Task.sleep(for: .seconds(3))
                open(destination)
            }
        }
    }

    private func plainLine(_ line: String) -> some View {
        let drop = tickDrop
        return HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
            Glyph(.tick, size: Self.detailSize)
                .foregroundStyle(Palette.ok)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - drop }
                .frame(width: Self.iconWidth)
                .accessibilityHidden(true)
            Text(verbatim: line)
                .font(.lineStrong)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
    }

    private var toggle: some View {
        Button {
            Motion.animate { isExpanded.toggle() }
        } label: {
            HStack(spacing: Metrics.Spacing.s) {
                Text(isExpanded ? "Show less" : "Show \(hiddenCount) more").font(.lineStrong)
                Glyph(.fold, size: Self.detailSize)
                    .rotationEffect(.degrees(isExpanded ? Self.openAngle : Self.closedAngle))
                    .accessibilityHidden(true)
            }
            .foregroundStyle(Palette.muted)
            .padding(.leading, Self.iconWidth + Metrics.Spacing.s)
            .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityValue(isExpanded ? UICopy.expanded : UICopy.collapsed)
        .accessibilityHint(isExpanded ? "Hide extra changes" : "Show \(hiddenCount) more changes")
    }

    private func open(_ destination: MemoryReceipt.Row.Destination) {
        switch destination {
        case .instruction(let id): openInstruction(id)
        case .savedWords(let words, let ref): door?.open(.savedWords(words, ref: ref), zoom: .system)
        case .record(let ref): if let url = URL.lifeOpen(ref) { openURL(url) }
        }
    }

    /// Read first: the instruction may have changed since this reply, in another chat or in Settings.
    private func openInstruction(_ id: String) {
        guard let settingsActions, let door, opening == nil else { return }
        opening = id
        Task {
            let isFresh = await settingsActions.rereadInstructions()
            opening = nil
            // He opened something else meanwhile.
            guard door.isTopLayer(nil, in: .life) else { return }
            // An old copy would open the wrong words, or none.
            guard isFresh, let view = instructions?.value else {
                let why = reachability?.whyOutOfReach ?? "Your computer didn’t answer. Try again."
                toasts?.post(Toast(mark: .alert, title: why), about: .notice("receipt"), stay: .seconds(5))
                return
            }
            if let line = view.inForce(for: id) {
                door.open(.ownWords(OwnWords(line: line)), zoom: .system)
            } else {
                door.openSettings(.history, zoom: .system)
            }
        }
    }
}
