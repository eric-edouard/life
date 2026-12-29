import LifeUI
import LifeWire
import SwiftUI

/// What he replied to, at the top of his bubble: a quote as a chat's, whose tap opens the page he wrote on.
struct ReplyHeader: View {
    let about: ThreadWireEntry.About
    let ink: Color
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button {
            if let url = URL.lifeOpen(about.ref, name: about.title) { openURL(url) }
        } label: {
            HStack(spacing: Metrics.Spacing.s) {
                Glyph(mark, size: 16).opacity(Metrics.Opacity.dim * 1.6)
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    Text(about.title).font(.heading).accessibleLineLimit(2)
                    Text(about.line).font(.line).opacity(Metrics.Opacity.dim * 1.6)
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                Glyph(.open, size: 16).opacity(Metrics.Opacity.dim * 1.6)
            }
            .foregroundStyle(ink)
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.tapTarget)
            .background(ink.opacity(Metrics.Opacity.wash / 2), in: .rect(cornerRadius: Metrics.Radius.control))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("About \(about.title), \(about.line)")
        .accessibilityHint("Opens it")
        .accessibilityIdentifier(AID.replyHeader)
    }

    private var mark: Glyph.Mark {
        switch about.kind {
        case .mail: .mail
        case .message: .chat
        case .matter: .doc
        case .person: .person
        case .request, .unknown: .bubble
        }
    }
}

/// A header over his words: as wide as his words and never narrower than the header needs, so its arrow stands at the
/// bubble's edge. No state: one layout, at its final height from the start.
struct ReplyBubbleLayout: Layout {
    /// The width a header takes over short words.
    private static let headerWidth: CGFloat = 290

    private func sizes(_ proposal: ProposedViewSize, _ subviews: Subviews) -> [CGSize] {
        let words = subviews.dropFirst().first?.sizeThatFits(proposal)
        let width = max(words?.width ?? 0, min(proposal.width ?? Self.headerWidth, Self.headerWidth))
        let header = subviews[0].sizeThatFits(.init(width: width, height: nil))
        return [CGSize(width: width, height: header.height)] + (words.map { [$0] } ?? [])
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
        let sizes = sizes(proposal, subviews)
        return CGSize(width: sizes[0].width, height: sizes.reduce(0) { $0 + $1.height })
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) {
        var y = bounds.minY
        for (view, size) in zip(subviews, sizes(proposal, subviews)) {
            view.place(at: CGPoint(x: bounds.minX, y: y), proposal: .init(size))
            y += size.height
        }
    }
}
