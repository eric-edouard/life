import LifeWire
import LifeUI
import SwiftUI

/// Compact link row inside chat for an ask, matter, or voice item, a bullet's height but not a bullet:
/// - A small bare mark of what a tap opens (`ItemDisc`, bare: the app a draft goes through, a person, a voice, the matter's
///   icon), no tile behind it; settled, a muted tick and the title muted and struck through; later, a muted clock and the title
///   muted, not struck; confirmed (a write receipt), a green tick. Every mark takes the same width, so titles line up.
/// - Regular-weight title in the link accent (`Palette.ai`), at most two lines (the title leads with what matters), a ↗
///   after its last word that never wraps alone: it opens something (his picks of 9 Dec 2026).
/// - A tap pushes its page.
struct ChatLinkRow: View {
    let title: String
    /// The bullet before the title, from the ask's state (`RequestMarker`).
    var marker: RequestMarker = .bullet
    /// What it opens, drawn while it is open (`marker` is `.bullet`); nil when `lead` replaces the icon.
    var face: ItemFace?
    var isFaded: Bool = false
    /// One muted line under the title (a voice's why, or where and when it was heard); nil: none.
    var detail: String?
    /// Optional muted lead before the title (e.g. `"Part of"`): replaces the leading icon and uses `.body15`.
    var lead: String?
    var accessibilityID: String?
    let onOpen: () -> Void

    /// How far under the baseline the mark's bottom sits, so its middle meets the title's cap-height middle.
    @ScaledMetric(relativeTo: .body) private var faceDrop: CGFloat = 1.5

    private var isSettled: Bool { marker == .settled }

    @ScaledMetric(relativeTo: .body) private var faceSize: CGFloat = 15
    /// The ↗ drawn tight (its path spans the middle third of `Glyph`'s grid): a crop of the mark keeps the line its
    /// height, and grows with the text size.
    @ScaledMetric(relativeTo: .body) private var openCrop: CGFloat = 10

    /// The ↗ as a word of the title, after a no-break space and a narrow one (about 7 pt of air), so it always wraps
    /// with the last word and never stands alone on a line.
    private var opens: Text {
        let arrow = Glyph.image(.open, size: openCrop * 2.2, crop: openCrop)
        return Text("\u{00A0}\u{202F}\(Text(arrow).baselineOffset(-2.0 / 3))")
    }

    var body: some View {
        let linkLabel: Text =
            if let lead {
                Text(
                    "\(Text("\(lead) ").foregroundStyle(Palette.muted))\(Text(title).strikethrough(isSettled, color: Palette.muted))\(opens)"
                )
            } else {
                Text("\(Text(title).strikethrough(isSettled, color: Palette.muted))\(opens)")
            }
        Button {
            onOpen()
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                if lead == nil {
                    leadingMarker.frame(width: faceSize + 2).accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    linkLabel
                        .font(lead != nil ? .body15 : .threadBody)
                        .foregroundStyle(isSettled || marker == .later ? Palette.muted : Palette.ai)
                        .accessibleLineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    if let detail {
                        Text(detail).font(.line).foregroundStyle(Palette.muted).accessibleLineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, Metrics.Spacing.xs)
            .frame(minHeight: marker == .confirmed ? Metrics.tapTarget : nil)
            .contentShape(.rect)
            .hoverEffect(lead != nil ? .highlight : .automatic)
            .overlay {
                if lead != nil {
                    Color.clear.frame(minHeight: Metrics.tapTarget).contentShape(.rect)
                }
            }
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .accessibilityLabel(lead.map { "\($0) \(title)" } ?? title)
        // What its mark shows, said: the end-to-end flows read it too.
        .accessibilityValue(spokenMarker)
        .identified(accessibilityID)
        .opacity(isFaded ? Metrics.Opacity.faded : 1)
    }

    /// The mark, sat on the title's first line: its bottom a little under the baseline, like a capital's.
    @ViewBuilder private var faceView: some View {
        if let face {
            let drop = faceDrop
            ItemDisc(face: face, bare: faceSize).alignmentGuide(.firstTextBaseline) { $0[.bottom] - drop }
        }
    }

    private var spokenMarker: String {
        switch marker {
        case .settled: UICopy.settled
        case .later: UICopy.later
        case .underWay: UICopy.underWay
        case .queued: UICopy.queued
        case .muted, .bullet, .confirmed: ""
        }
    }

    @ViewBuilder private var leadingMarker: some View {
        switch marker {
        case .settled:
            Glyph(.tick, size: faceSize)
                .foregroundStyle(Palette.muted)
        case .confirmed:
            let drop = faceDrop
            Glyph(.tick, size: faceSize).foregroundStyle(Palette.ok)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - drop }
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
