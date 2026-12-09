import LifeConnector
import LifeUI
import SwiftUI

/// Compact one-line link row inside chat for an ask, matter, or voice item, a bullet's height but not a bullet:
/// - A small bare mark of what a tap opens (`ItemDisc`, bare: the app a draft goes through, a person, a voice, the matter's
///   icon), no tile behind it; settled, a muted tick and the title muted and struck through; later, a muted clock and the title
///   muted, not struck. Every mark takes the same width, so titles line up.
/// - Regular-weight title in the link accent (`Palette.ai`), at most two lines (the title leads with what matters), a ↗
///   after its last word that never wraps alone: it opens something (his picks of 9 Dec 2026).
/// - A tap pushes its page.
struct ChatLinkRow: View {
    let title: String
    /// The bullet before the title, from the ask's state (`AskMarker`).
    var marker: AskMarker = .bullet
    /// What it opens, drawn while it is open (`marker` is `.bullet`): every caller picks it, never a default.
    let face: ItemFace
    var isFaded: Bool = false
    var accessibilityID: String?
    let onOpen: () -> Void

    /// How far under the baseline the mark's bottom sits, so its middle meets the title's cap-height middle.
    @ScaledMetric(relativeTo: .body) private var faceDrop: CGFloat = 1.5

    private var isSettled: Bool { marker == .settled }

    @ScaledMetric(relativeTo: .body) private var faceSize: CGFloat = 15
    /// The ↗ as a word of the title, after a no-break space and a narrow one (about 7 pt of air), so it always wraps
    /// with the last word and never stands alone on a line.
    private var opens: Text { Text("\u{00A0}\u{202F}\(Text(Self.openImage).baselineOffset(-2.0 / 3))") }

    /// The ↗ drawn tight: its path spans the middle third of `Glyph`'s 24 grid, so a 10 pt crop of a 22 pt mark holds it
    /// whole and keeps the line its height (an image as tall as the full mark stretched every line).
    @MainActor private static let openImage: Image = { @MainActor () -> Image in
        let renderer = ImageRenderer(
            content: Glyph(.open, size: 22).frame(width: 10, height: 10).foregroundStyle(.black))
        renderer.scale = 3
        return renderer.uiImage.map { Image(uiImage: $0.withRenderingMode(.alwaysTemplate)) }
            ?? Image(uiImage: UIImage())
    }()

    var body: some View {
        Button {
            onOpen()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                leadingMarker.frame(width: faceSize + 2).accessibilityHidden(true)
                Text("\(Text(title).strikethrough(isSettled, color: Palette.muted))\(opens)")
                    .font(.threadBody)
                    .foregroundStyle(isSettled || marker == .later ? Palette.muted : Palette.ai)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, Metrics.Spacing.xs)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        // What its mark shows, said: the end-to-end flows read it too.
        .accessibilityValue(spokenMarker)
        .identified(accessibilityID)
        .opacity(isFaded ? Metrics.Opacity.faded : 1)
    }

    /// The mark, sat on the title's first line: its bottom a little under the baseline, like a capital's.
    private var faceView: some View {
        ItemDisc(face: face, bare: faceSize).alignmentGuide(.firstTextBaseline) { $0[.bottom] - faceDrop }
    }

    private var spokenMarker: String {
        switch marker {
        case .settled: UICopy.settled
        case .later: UICopy.later
        case .underWay: UICopy.underWay
        case .queued: UICopy.queued
        case .muted, .bullet: ""
        }
    }

    @ViewBuilder private var leadingMarker: some View {
        switch marker {
        case .settled:
            Glyph(.tick, size: faceSize)
                .foregroundStyle(Palette.muted)
        case .later:
            Glyph(.clock, size: faceSize)
                .foregroundStyle(Palette.muted)
        case .underWay:
            StillRing(progress: 0.2, size: Metrics.pieSmall)
        case .muted, .queued: faceView.opacity(Metrics.Opacity.faded)
        case .bullet: faceView
        }
    }
}
