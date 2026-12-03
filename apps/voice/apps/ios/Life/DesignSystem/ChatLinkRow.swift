import SwiftUI

/// Text-first inline link row inside chat for an ask, matter, or voice item:
/// - Leading bullet dot (coral when urgent/today, sage tick when settled, quiet dot otherwise)
/// - Bold underlined title that opens the full-screen zoom view on tap
/// - Optional trailing chevron that smoothly unfolds a muted two-line preview underneath
/// - Zero borders, zero card boxes; matches `ZoomPageShell` via `.matchedTransitionSource` when a `sourceID` is given.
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
    var statusLine: String?
    var marker: Marker = .bullet
    var isFaded: Bool = false
    var sourceID: String?
    var accessibilityID: String?
    let onOpen: () -> Void

    @State private var isExpanded = false
    @Environment(\.zoomNamespace) private var zoomNamespace
    @Environment(\.dynamicTypeSize) private var typeSize

    private var hasSummary: Bool {
        guard let summary else { return false }
        return !summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                Button(action: onOpen) {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                        leadingMarker
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            Text(title)
                                .font(.threadStrong)
                                .foregroundStyle(Palette.fg)
                                .underline(true, color: Palette.muted.opacity(0.6))
                                .multilineTextAlignment(.leading)
                                .lineLimit(typeSize > .large ? nil : 2)
                            if let statusLine, !statusLine.isEmpty, !isExpanded {
                                Text(statusLine)
                                    .font(.line)
                                    .foregroundStyle(Palette.muted)
                                    .lineLimit(typeSize > .large ? nil : 1)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: Metrics.tapTarget, alignment: .leading)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .identified(accessibilityID)

                if hasSummary {
                    Button {
                        Motion.animate(Motion.standard) { isExpanded.toggle() }
                    } label: {
                        Glyph(.fold, size: 15)
                            .foregroundStyle(Palette.muted)
                            .rotationEffect(.degrees(isExpanded ? 0 : 180))
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isExpanded ? "Hide preview" : "Show preview")
                    .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")
                }
            }

            if isExpanded, let summary, !summary.isEmpty {
                Button(action: onOpen) {
                    Text(summary)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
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
        .modifier(OptionalZoomSource(sourceID: sourceID, namespace: zoomNamespace))
        .motion(Motion.standard, value: isExpanded)
    }

    @ViewBuilder private var leadingMarker: some View {
        switch marker {
        case .settled:
            Glyph(.tick, size: 13)
                .foregroundStyle(Palette.ok)
                .frame(width: Metrics.Spacing.m)
        case .underWay(let progress):
            StillRing(progress: progress, size: Metrics.pieSmall)
                .frame(width: Metrics.Spacing.m)
        case .urgent:
            Circle()
                .fill(Palette.flag)
                .frame(width: Metrics.Spacing.xs + 2, height: Metrics.Spacing.xs + 2)
                .frame(width: Metrics.Spacing.m)
                .accessibilityHidden(true)
        case .muted:
            Circle()
                .fill(Palette.faint)
                .frame(width: Metrics.Spacing.xs + 1, height: Metrics.Spacing.xs + 1)
                .frame(width: Metrics.Spacing.m)
                .accessibilityHidden(true)
        case .bullet:
            Circle()
                .fill(Palette.muted)
                .frame(width: Metrics.Spacing.xs + 1, height: Metrics.Spacing.xs + 1)
                .frame(width: Metrics.Spacing.m)
                .accessibilityHidden(true)
        }
    }
}

private struct OptionalZoomSource: ViewModifier {
    let sourceID: String?
    let namespace: Namespace.ID?

    func body(content: Content) -> some View {
        if let sourceID, let namespace {
            content.matchedTransitionSource(id: sourceID, in: namespace)
        } else {
            content
        }
    }
}
