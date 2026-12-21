import ActivityKit
import Glance
import LifeUI
import SwiftUI
import WidgetKit

/// A "Hey Life" ask outside Life: the Lock Screen, and the Dynamic Island where the phone has one. Everything it says
/// is `HeyLifePresentation`'s, the same as the thread's bubble; past its `staleDate` with no news it says so
/// (`HeyLifeState.shown(isStale:)`). A tap opens the ask's entry, or its action's screen (`HeyLifePresentation.link`).
struct HeyLifeActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: HeyLifeActivityAttributes.self) { context in
            let shown = HeyLifePresentation(context.state.shown(isStale: context.isStale))
            HeyLifeLockScreen(shown: shown)
                .activityBackgroundTint(Palette.bg)
                .activitySystemActionForegroundColor(Palette.fg)
                .widgetURL(shown.link)
        } dynamicIsland: { context in
            let shown = HeyLifePresentation(context.state.shown(isStale: context.isStale))
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HeyLifeMark(shown, size: 28, isAnimated: false).padding(.leading, Metrics.Spacing.xs)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    HeyLifeWords(shown: shown).frame(maxWidth: .infinity, alignment: .leading)
                }
            } compactLeading: {
                HeyLifeMark(shown, size: 16, isAnimated: false)
            } compactTrailing: {
                Text(shown.word).font(.caption.weight(.medium)).foregroundStyle(Palette.fg)
            } minimal: {
                HeyLifeMark(shown, size: 16, isAnimated: false)
            }
            .widgetURL(shown.link)
        }
    }
}
