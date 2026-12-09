import LifeConnector
import LifeUI
import SwiftUI

/// Compact one-line link row inside chat for an ask, matter, or voice item, a bullet's height but not a bullet:
/// - A small bare mark of what a tap opens (`ItemDisc`, bare: the app a draft goes through, a person, a voice, the matter's
///   icon), no tile behind it; settled, a muted tick and the title muted and struck through; later, a muted clock and the title
///   muted, not struck. Every mark takes the same width, so titles line up.
/// - Regular-weight title in the link accent (`Palette.ai`) on one line, cut with "…" when long (the title leads with
///   what matters), a ↗ always right after it: it opens something (his picks of 9 Dec 2026).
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
    @ScaledMetric(relativeTo: .body) private var openSize: CGFloat = 22
    /// How far under the baseline the ↗'s box reaches: its arrow sits on the baseline like a letter.
    @ScaledMetric(relativeTo: .body) private var openDrop: CGFloat = 6.5

    var body: some View {
        Button {
            onOpen()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                leadingMarker.frame(width: faceSize + 2).accessibilityHidden(true)
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    Text(title).strikethrough(isSettled, color: Palette.muted)
                        .lineLimit(1).truncationMode(.tail)
                    // The arrow fills the middle third of its box: laid out at a little over half its size, a gap of
                    // about a word and a half (7 pt) after the last letter lets it breathe (his ask of 9 Dec 2026).
                    Glyph(.open, size: openSize).frame(width: openSize * 0.6)
                        .padding(.leading, Metrics.Spacing.xs)
                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - openDrop }
                    Spacer(minLength: 0)
                }
                .font(.threadBody)
                .foregroundStyle(isSettled || marker == .later ? Palette.muted : Palette.ai)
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
