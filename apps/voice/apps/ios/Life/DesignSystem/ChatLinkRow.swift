import SwiftUI

/// Text-first bulleted link row inside chat for an ask, matter, or voice item:
/// - Normal crisp white Markdown bullet (`•`, coral when urgent/today); settled, a muted tick and the title muted and
///   struck through. Every marker takes the same width, so titles line up whatever stands before them.
/// - Bold title with a clean breathing underline offset below the baseline (`OffsetUnderlineRenderer`), zero subtitle by default
/// - Compact vertically-centered chevron (`›` → `⌄`) that unfolds a quiet 2-line muted preview underneath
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
    var summary: String?
    var marker: Marker = .bullet
    var isFaded: Bool = false
    var accessibilityID: String?
    /// Receives this row's unique zoom `sourceID` so the full-screen cover zooms directly out of this row.
    let onOpen: (String) -> Void

    @State private var isExpanded = false
    @State private var zoomID = UUID().uuidString
    @Environment(\.dynamicTypeSize) private var typeSize

    private var isSettled: Bool { marker == .settled }

    private var hasSummary: Bool {
        guard let summary else { return false }
        return !summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(alignment: .center, spacing: Metrics.Spacing.xs) {
                Button {
                    onOpen(zoomID)
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                        leadingMarker.frame(width: Metrics.Spacing.l)
                        Text(title)
                            .font(.threadStrong)
                            .foregroundStyle(isSettled ? Palette.muted : Palette.fg)
                            .strikethrough(isSettled, color: Palette.muted)
                            .textRenderer(OffsetUnderlineRenderer(color: isSettled ? nil : Palette.fg.opacity(0.82)))
                            .lineSpacing(4)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.bottom, Metrics.Spacing.xs)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.vertical, Metrics.Spacing.xs)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .identified(accessibilityID)

                if hasSummary {
                    Button {
                        Motion.animate(Motion.standard) { isExpanded.toggle() }
                    } label: {
                        Glyph(.fold, size: 13)
                            .foregroundStyle(Palette.muted)
                            .rotationEffect(.degrees(isExpanded ? 180 : 90))
                            .frame(width: 22, height: 32)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isExpanded ? "Hide preview" : "Show preview")
                    .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")
                }
            }

            if isExpanded, let summary, !summary.isEmpty {
                Button {
                    onOpen(zoomID)
                } label: {
                    Text(summary)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .lineSpacing(2)
                        .multilineTextAlignment(.leading)
                        .lineLimit(typeSize > .large ? nil : 2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, Metrics.Spacing.l + Metrics.Spacing.s)
                        .padding(.bottom, Metrics.Spacing.xs)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .transition(Motion.appears)
            }
        }
        .opacity(isFaded ? Metrics.Opacity.faded : 1)
        .zoomSource(zoomID)
        .motion(Motion.standard, value: isExpanded)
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

/// Draws a clean per-line underline slightly lower below the baseline so it breathes beneath wrapped text instead of
/// hugging the glyphs tightly.
private struct OffsetUnderlineRenderer: TextRenderer {
    /// None: no underline (a settled row).
    let color: Color?
    var offsetFromBaseline: CGFloat = 4.2
    var thickness: CGFloat = 1.15

    func draw(layout: Text.Layout, in ctx: inout GraphicsContext) {
        for line in layout {
            ctx.draw(line)
            guard let color else { continue }
            let bounds = line.typographicBounds
            let rect = bounds.rect
            guard rect.width > 0 else { continue }
            let baseline = rect.minY + bounds.ascent
            let y = baseline + offsetFromBaseline
            var path = Path()
            path.move(to: CGPoint(x: rect.minX, y: y))
            path.addLine(to: CGPoint(x: rect.maxX, y: y))
            ctx.stroke(path, with: .color(color), lineWidth: thickness)
        }
    }
}
