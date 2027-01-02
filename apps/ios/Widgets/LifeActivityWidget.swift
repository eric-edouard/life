import ActivityKit
import Glance
import LifeUI
import SwiftUI
import WidgetKit

/// Life's Live Activity: the Lock Screen, and the Dynamic Island where the phone has one. Everything it says and draws is
/// `LifeActivityPresentation`'s; past its `staleDate` with nothing new it says so. A tap opens what it is about.
struct LifeActivityWidget: Widget {
    private static let ring: CGFloat = 18
    private static let symbol: CGFloat = 16
    /// Beyond the system's margins, which leave the lowest line's first letter under the expanded island's round corner.
    private static let inset = Metrics.Spacing.m

    var body: some WidgetConfiguration {
        ActivityConfiguration(for: LifeActivityAttributes.self) { context in
            let shown = LifeActivityPresentation(context.state.value, isStale: context.isStale)
            LifeActivityLockScreen(shown: shown)
                .activityBackgroundTint(Palette.bg)
                .activitySystemActionForegroundColor(Palette.fg)
                .widgetURL(shown.link)
        } dynamicIsland: { context in
            let shown = LifeActivityPresentation(context.state.value, isStale: context.isStale)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    LifeActivityMark(shown, size: 28).padding(.leading, Self.inset)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    LifeActivityTime(shown).font(.threadStrong).padding(.trailing, Self.inset)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    LifeActivityWords(shown: shown, isIsland: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, Self.inset)
                        .padding(.bottom, Metrics.Spacing.xs)
                }
            } compactLeading: {
                LifeActivityMark(shown, size: Self.ring, symbolSize: Self.symbol)
            } compactTrailing: {
                // Agents working beside Life show as themselves; alone, they lead and their count is the word.
                if shown.agentsLine != nil {
                    LifeActivityRings(agents: shown.agents, size: Self.ring)
                } else if shown.recordingSince != nil {
                    LifeActivityTime(shown).font(.caption.weight(.medium))
                } else {
                    Text(shown.word).font(.caption.weight(.medium)).foregroundStyle(Palette.fg)
                }
            } minimal: {
                LifeActivityMark(shown, size: Self.ring, symbolSize: Self.symbol, isSingle: true)
            }
            .widgetURL(shown.link)
        }
    }
}
