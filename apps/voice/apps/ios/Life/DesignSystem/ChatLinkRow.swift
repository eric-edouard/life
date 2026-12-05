import SwiftUI

/// Text-first bulleted link row inside chat for an ask, matter, or voice item:
/// - Normal crisp white Markdown bullet (`•`, coral when urgent/today); settled, a muted tick and the title muted and
///   struck through. Every marker takes the same width, so titles line up whatever stands before them.
/// - Bold title, no underline, its chevron inline after the last word in the same font (his pick of 5 Dec 2026)
/// - Tight natural Markdown spacing and maximum horizontal width, with a unique per-instance `.zoomSource`
///   so tapping scales smoothly into `ZoomPageShell`.
struct ChatLinkRow: View {
    enum Marker: Equatable {
        case bullet
        case urgent
        case settled
        case underWay(Double)
        case muted
    }

    let title: String
    var marker: Marker = .bullet
    var isFaded: Bool = false
    var accessibilityID: String?
    /// Receives this row's unique zoom `sourceID` so the full-screen cover zooms directly out of this row.
    let onOpen: (String) -> Void

    @State private var zoomID = UUID().uuidString

    private var isSettled: Bool { marker == .settled }

    var body: some View {
        Button {
            onOpen(zoomID)
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                leadingMarker.frame(width: Metrics.Spacing.l)
                // The chevron is a word of the title: it follows its last word, a size smaller.
                Text(
                    "\(Text(title).strikethrough(isSettled, color: Palette.muted)) \(Text.inlineChevron)"
                )
                .font(.threadStrong)
                .foregroundStyle(isSettled ? Palette.muted : Palette.fg)
                .lineSpacing(4)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, Metrics.Spacing.xs)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .identified(accessibilityID)
        .opacity(isFaded ? Metrics.Opacity.faded : 1)
        .zoomSource(zoomID)
    }

    @ViewBuilder private var leadingMarker: some View {
        switch marker {
        case .settled:
            Glyph(.tick, size: 13)
                .foregroundStyle(Palette.muted)
        case .underWay(let progress):
            StillRing(progress: progress, size: Metrics.pieSmall)
        case .urgent:
            Text("•")
                .font(.threadStrong)
                .foregroundStyle(Palette.flag)
                .accessibilityHidden(true)
        case .muted:
            Text("•")
                .font(.threadStrong)
                .foregroundStyle(Palette.muted)
                .accessibilityHidden(true)
        case .bullet:
            Text("•")
                .font(.threadStrong)
                .foregroundStyle(Palette.fg)
                .accessibilityHidden(true)
        }
    }
}

extension Text {
    /// The chevron that ends a link's words: smaller than the words, on their line (a row's title, "Show N more").
    static var inlineChevron: Text { Text(Image(systemName: "chevron.forward")).font(.footnote.weight(.semibold)) }
}
