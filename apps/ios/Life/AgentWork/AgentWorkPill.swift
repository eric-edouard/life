import LifeUI
import LifeWire
import SwiftUI

/// The agents' pill (glossary, "agent work overview"): above the Life tab's field while any worker runs a turn, one
/// ring per turn (three at most, each with its provider's mark) and its words: that one turn's step, else "N agents
/// working". It rises in and sinks away on the toasts' spring (`GlassTravel` from the bottom); a ring that comes or
/// goes pushes the others aside, the words roll to their new value. A tap zooms "Working on" out of it.
struct AgentWorkPill: View {
    let now: AgentWorkNow
    let open: (_ zoomFrom: String) -> Void

    static let zoomSource = "agent-work-pill"
    private static let ringsShown = 3

    var body: some View {
        Button {
            open(Self.zoomSource)
        } label: {
            HStack(spacing: Metrics.Spacing.s) {
                HStack(spacing: -Metrics.Spacing.compact) {
                    ForEach(now.running.prefix(Self.ringsShown)) { work in
                        WorkRing(work: work)
                            .padding(Metrics.Spacing.optical)
                            .background(Circle().fill(Palette.bg))
                            .appears(.scale(scale: 0.4).combined(with: .opacity))
                    }
                }
                Text(now.label ?? "")
                    .font(.lineStrong)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(1)
                    .contentTransition(.interpolate)
            }
            .padding(.leading, Metrics.Spacing.xs)
            .padding(.trailing, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.xs)
            .frame(minHeight: Metrics.tapTarget - Metrics.Spacing.s)
            .glassEffect(.bar.interactive(), in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .frame(minHeight: Metrics.tapTarget)
        .pageZoomSource(Self.zoomSource)
        .animation(Motion.toast, value: now.running.map(\.turn))
        .animation(Motion.toast, value: now.label)
        .sensoryFeedback(.impact(weight: .light), trigger: now.running.count)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(now.label ?? "")
        .accessibilityHint("Shows what your agents are working on")
        .accessibilityIdentifier(AID.agentWorkPill)
    }
}
