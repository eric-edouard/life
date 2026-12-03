import SwiftUI

/// Text-first bulleted link row inside chat for an ask, matter, or voice item:
/// - Normal crisp white Markdown bullet (`•`, coral when urgent/today, sage tick when settled)
/// - Bold underlined title in matching foreground color, with ZERO subtitle shown by default
/// - Compact vertically-centered chevron (`›` → `⌄`) that unfolds a quiet 2-line muted preview underneath
/// - Tight natural line spacing like real Markdown prose, with a unique per-instance `.matchedTransitionSource`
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
    @Environment(\.zoomNamespace) private var zoomNamespace
    @Environment(\.dynamicTypeSize) private var typeSize

    private var hasSummary: Bool {
        guard let summary else { return false }
        return !summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                Button {
                    onOpen(zoomID)
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                        leadingMarker
                        Text(title)
                            .font(.threadStrong)
                            .foregroundStyle(Palette.fg)
                            .underline(true, color: Palette.fg)
                            .lineSpacing(2)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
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
                            .frame(width: 28, height: 32)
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
                        .padding(.leading, Metrics.Spacing.l)
                        .padding(.bottom, Metrics.Spacing.xs)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .transition(Motion.appears)
            }
        }
        .opacity(isFaded ? Metrics.Opacity.faded : 1)
        .modifier(OptionalZoomSource(sourceID: zoomID, namespace: zoomNamespace))
        .motion(Motion.standard, value: isExpanded)
    }

    @ViewBuilder private var leadingMarker: some View {
        switch marker {
        case .settled:
            Glyph(.tick, size: 13)
                .foregroundStyle(Palette.ok)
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

private struct OptionalZoomSource: ViewModifier {
    let sourceID: String
    let namespace: Namespace.ID?

    func body(content: Content) -> some View {
        if let namespace {
            content.matchedTransitionSource(id: sourceID, in: namespace)
        } else {
            content
        }
    }
}
