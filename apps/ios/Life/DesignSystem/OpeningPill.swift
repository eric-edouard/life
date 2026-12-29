import LifeUI
import SwiftUI

enum OpeningPillMetrics {
    /// Collapsed, as drawn: less than the room it is laid out in.
    static let height = Metrics.tapTarget - Metrics.Spacing.s
}

/// The one header pill that opens in place: a single Liquid Glass shape that grows downward from its top centre, its
/// row on top and its details below. Lay it over the page, never in a bar, so opening it moves nothing.
struct OpeningPill<Header: View, Details: View>: View {
    @Binding var isExpanded: Bool
    /// The page's whole width.
    let roomWidth: CGFloat
    let voiceOverLabel: String
    let hint: String
    let identifier: String
    @ViewBuilder let header: Header
    @ViewBuilder let details: Details

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// Room for a round button and its gap on each side.
    private var collapsedMaxWidth: CGFloat { max(140, roomWidth - 136) }

    private var expandedWidth: CGFloat {
        let available = roomWidth > 0 ? roomWidth - Metrics.Spacing.l * 2 : 320
        return min(max(available, 220), 340)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: isExpanded ? 24 : 20, style: .continuous)
        VStack(spacing: isExpanded ? Metrics.Spacing.m : Metrics.Spacing.zero) {
            Button {
                Haptics.play(.selection)
                Motion.animate(Motion.toast) { isExpanded.toggle() }
            } label: {
                header
                    .frame(maxWidth: isExpanded ? .infinity : nil)
                    .frame(minHeight: OpeningPillMetrics.height)
                    .padding(.horizontal, isExpanded ? Metrics.Spacing.l : Metrics.Spacing.m)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(voiceOverLabel)
            .accessibilityHint(hint)
            .accessibilityIdentifier(identifier)

            if isExpanded {
                details
                    .padding(.horizontal, Metrics.Spacing.l)
                    .padding(.bottom, Metrics.Spacing.l)
                    .appears(
                        reduceMotion ? Motion.fade : .opacity.combined(with: .scale(scale: 0.96, anchor: .top)))
            }
        }
        .padding(.top, isExpanded ? Metrics.Spacing.s : Metrics.Spacing.zero)
        .frame(width: isExpanded ? expandedWidth : nil)
        .glassEffect(.bar.interactive(), in: shape)
        .frame(maxWidth: isExpanded ? expandedWidth : collapsedMaxWidth)
        .motion(Motion.toast, value: isExpanded)
    }
}

/// Behind an open `OpeningPill`: a tap anywhere else on the page closes it.
struct OpeningPillDismissal: View {
    @Binding var isExpanded: Bool
    let label: String

    var body: some View {
        if isExpanded {
            Color.clear
                .contentShape(.rect)
                .ignoresSafeArea()
                .onTapGesture {
                    Motion.animate(Motion.toast) { isExpanded = false }
                }
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel(label)
        }
    }
}

/// A name, what it stands at and its bar. With no `fraction` the bar keeps its room, unseen.
struct PillMeterRow: View {
    let label: String
    let value: String
    let fraction: Double?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.s) {
                Text(label)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                Spacer(minLength: Metrics.Spacing.s)
                Text(value)
                    .font(.lineStrong)
                    .monospacedDigit()
                    .foregroundStyle(Palette.fg)
                    .multilineTextAlignment(.trailing)
            }
            ProgressBar(value: fraction ?? 0)
                .opacity(fraction == nil ? 0 : 1)
                .accessibilityHidden(fraction == nil)
        }
        .accessibilityElement(children: .combine)
    }
}

/// "Change model" as an open pill draws it, for a button or a menu.
struct ChangeModelLabel: View {
    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(.switchModel, size: 15)
                .foregroundStyle(Palette.fg)
            Text("Change model")
                .font(.lineStrong)
                .foregroundStyle(Palette.fg)
        }
        .frame(maxWidth: .infinity)
        .frame(minHeight: Metrics.tapTarget)
        .pillFill(Palette.tint)
        .contentShape(.capsule)
    }
}
